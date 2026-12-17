import 'package:flutter/foundation.dart';
import '../services/auth_service.dart';
import '../services/api_client.dart';

enum AuthStatus { unknown, authenticated, unauthenticated }

class AuthProvider extends ChangeNotifier {
  final AuthService _authService;

  AuthStatus _status = AuthStatus.unknown;
  Map<String, dynamic>? _user;
  String? _lastError;

  AuthProvider(this._authService) {
    _authService.onSessionExpired = _clearSessionState;
  }

  @override
  void dispose() {
    _authService.onSessionExpired = null;
    super.dispose();
  }

  void _clearSessionState() {
    _user = null;
    _status = AuthStatus.unauthenticated;
    notifyListeners();
  }

  AuthStatus get status => _status;
  Map<String, dynamic>? get user => _user;
  String? get lastError => _lastError;

  Future<void> bootstrap() async {
    try {
      final user = await _authService.tryRestoreSession();
      if (_status != AuthStatus.unknown) return;
      _user = user;
      _status = user == null
          ? AuthStatus.unauthenticated
          : AuthStatus.authenticated;
    } catch (e) {
      if (_status != AuthStatus.unknown) return;
      // The API may be offline. Keep stored credentials and leave the splash screen.
      _lastError = _humanError(e);
      _status = AuthStatus.unauthenticated;
    }
    notifyListeners();
  }

  Future<bool> login({required String email, required String password}) async {
    _lastError = null;
    try {
      final user = await _authService.login(email: email, password: password);
      _user = user;
      _status = AuthStatus.authenticated;
      notifyListeners();
      return true;
    } catch (e) {
      _lastError = _humanError(e);
      notifyListeners();
      return false;
    }
  }

  Future<bool> register({
    required String email,
    required String password,
    String? nombre,
  }) async {
    _lastError = null;
    try {
      await _authService.register(
        email: email,
        password: password,
        nombre: nombre,
      );
      // Después de registrar, hacemos login automático
      return await login(email: email, password: password);
    } catch (e) {
      _lastError = _humanError(e);
      notifyListeners();
      return false;
    }
  }

  // Recarga los datos del usuario desde el backend (contadores actualizados).
  Future<void> refreshUser() async {
    try {
      _user = await _authService.me();
      notifyListeners();
    } catch (_) {
      // Si falla, dejamos los datos que ya teníamos.
    }
  }

  Future<void> logout() async {
    final clearing = _authService.logout();
    _clearSessionState();
    await clearing;
  }

  String _humanError(Object e) {
    if (e is ApiException && e.code == 'API_CONFIG_INVALIDA') {
      return ApiClient.apiConfigErrorMessage;
    }
    final msg = e.toString();
    if (msg.contains('EMAIL_YA_REGISTRADO')) {
      return 'Ese email ya está registrado';
    }
    if (msg.contains('CREDENCIALES_INVALIDAS')) {
      return 'Email o contraseña incorrectos';
    }
    if (msg.contains('PASSWORD_CORTA')) {
      return 'La contraseña debe tener al menos 8 caracteres';
    }
    if (msg.contains('DATOS_INVALIDOS')) return 'Faltan datos';
    return 'Ha ocurrido un error. Inténtalo de nuevo.';
  }
}
