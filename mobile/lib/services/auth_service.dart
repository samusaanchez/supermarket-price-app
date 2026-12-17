import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';

class AuthService {
  final ApiClient _api;
  final FlutterSecureStorage _storage;
  int _session = 0;
  void Function()? onSessionExpired;
  Future<void> _writes = Future.value();

  static const _kAccessToken = 'access_token';
  static const _kRefreshToken = 'refresh_token';
  static const _invalidSession = {
    'TOKEN_INVALIDO',
    'TOKEN_TIPO_INVALIDO',
    'TOKEN_FALTA',
    'USUARIO_NO_EXISTE',
    'SESION_CAMBIADA',
  };

  AuthService(this._api, {FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage() {
    _api.refreshAccessToken = _refresh;
  }

  Future<void> _writeInOrder(Future<void> Function() write) {
    final job = _writes.then((_) => write());
    _writes = job.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return job;
  }

  Future<Map<String, dynamic>> register({
    required String email,
    required String password,
    String? nombre,
  }) async {
    final res = await _api.post(
      '/auth/register',
      body: {
        'email': email,
        'password': password,
        if (nombre != null && nombre.isNotEmpty) 'nombre': nombre,
      },
    );
    return res['user'] as Map<String, dynamic>;
  }

  Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async {
    final session = _session;
    final res = await _api.post(
      '/auth/login',
      body: {'email': email, 'password': password},
      writesData: false,
    );

    final accessToken = res['accessToken'] as String;
    final refreshToken = res['refreshToken'] as String;

    _checkSession(session);
    final newSession = ++_session;
    _api.startSession();
    await _writeInOrder(() async {
      if (_session != newSession) return;
      await _storage.write(key: _kAccessToken, value: accessToken);
      await _storage.write(key: _kRefreshToken, value: refreshToken);
    });
    _checkSession(newSession);
    _api.setAccessToken(accessToken);

    return res['user'] as Map<String, dynamic>;
  }

  Future<Map<String, dynamic>?> tryRestoreSession() async {
    final session = _session;
    final accessToken = await _storage.read(key: _kAccessToken);
    final refreshToken = await _storage.read(key: _kRefreshToken);
    if (session != _session || (accessToken == null && refreshToken == null)) {
      return null;
    }
    _api.setAccessToken(accessToken);

    try {
      if (accessToken == null && await _api.renewAccessToken() == null) {
        return null;
      }
      if (session != _session) return null;
      final res = await _api.get('/auth/me', auth: true);
      return res['user'] as Map<String, dynamic>;
    } on ApiException catch (e) {
      if (e.statusCode == 401 && _invalidSession.contains(e.code)) return null;
      rethrow;
    }
  }

  // Datos frescos del usuario (incluye contadores: tickets, fotos…).
  Future<Map<String, dynamic>> me() async {
    final res = await _api.get('/auth/me', auth: true);
    return res['user'] as Map<String, dynamic>;
  }

  Future<String?> _refresh() async {
    final session = _session;
    final refreshToken = await _storage.read(key: _kRefreshToken);
    if (refreshToken == null || session != _session) return null;

    try {
      final res = await _api.post(
        '/auth/refresh',
        body: {'refreshToken': refreshToken},
        timeout: ApiClient.refreshTimeout,
        writesData: false,
      );
      final accessToken = res['accessToken'] as String;
      await _writeInOrder(() async {
        if (_session == session) {
          await _storage.write(key: _kAccessToken, value: accessToken);
        }
      });
      return _session == session ? accessToken : null;
    } on ApiException catch (e) {
      if (e.statusCode == 401 && _invalidSession.contains(e.code)) {
        if (_session == session) {
          final clearing = logout();
          onSessionExpired?.call();
          await clearing;
        }
        return null;
      }
      rethrow;
    }
  }

  void _checkSession(int session) {
    if (_session != session) {
      throw ApiException(401, 'SESION_CAMBIADA', 'La sesión ha cambiado');
    }
  }

  Future<void> logout() {
    _session++;
    _api.startSession();
    return _writeInOrder(() async {
      await _storage.delete(key: _kAccessToken);
      await _storage.delete(key: _kRefreshToken);
    });
  }
}
