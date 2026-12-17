import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, kIsWeb, kReleaseMode, TargetPlatform;
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart' show MediaType;

class ApiException implements Exception {
  final int statusCode;
  final String code;
  final String message;

  ApiException(this.statusCode, this.code, this.message);

  @override
  String toString() => 'ApiException($statusCode, $code): $message';
}

class ApiClient {
  ApiClient({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;
  // Host del backend según dónde corra la app:
  //  - Web (Chrome): localhost.
  //  - Emulador Android: 10.0.2.2 apunta al PC anfitrión.
  //  - Resto (iOS sim, escritorio): localhost.
  static const _originOverride = String.fromEnvironment('API_ORIGIN');
  static String? get _configuredOrigin {
    if (_originOverride.isEmpty) return null;
    final uri = Uri.tryParse(_originOverride.trim());
    if (uri == null ||
        (uri.scheme != 'https' && (kReleaseMode || uri.scheme != 'http')) ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        (uri.path.isNotEmpty && uri.path != '/') ||
        uri.hasQuery ||
        uri.hasFragment) {
      throw FormatException(
        'API_ORIGIN debe ser el origen de la API, sin ruta ni credenciales',
      );
    }
    return uri.origin;
  }

  static String get origin {
    final configured = _configuredOrigin;
    if (configured != null) return configured;
    if (kIsWeb) return 'http://localhost:3000';
    if (defaultTargetPlatform == TargetPlatform.android) {
      return 'http://10.0.2.2:3000';
    }
    return 'http://localhost:3000';
  }

  static String get _baseUrl => '$origin/api/v1';

  // Construye la URL de una imagen: si es absoluta (http...) la deja,
  // si es relativa (/uploads/...) le antepone el host del backend.
  static String imageUrl(String? path) {
    if (path == null || path.isEmpty) return '';
    if (path.startsWith('http')) return path;
    return '$origin$path';
  }

  String? _accessToken;
  int _session = 0;
  Future<String?>? _pendingRefresh;
  Future<String?> Function()? refreshAccessToken;

  void setAccessToken(String? token) {
    _accessToken = token;
  }

  // Advance when the user signs in or out, not when the same session refreshes.
  void startSession() {
    _session++;
    _accessToken = null;
    _pendingRefresh = null;
  }

  Future<String?> renewAccessToken() async {
    final refresh = refreshAccessToken;
    if (refresh == null) return null;
    final pending = _pendingRefresh;
    if (pending != null) return pending;
    final session = _session;
    final job = Future<String?>.sync(refresh).then((token) {
      if (_session != session) return null;
      if (token != null) setAccessToken(token);
      return token;
    });
    _pendingRefresh = job;
    try {
      return await job;
    } finally {
      if (identical(_pendingRefresh, job)) _pendingRefresh = null;
    }
  }

  void _checkSession(int session) {
    if (_session != session) {
      throw ApiException(401, 'SESION_CAMBIADA', 'La sesión ha cambiado');
    }
  }

  Map<String, String> _headers({bool auth = false}) {
    final headers = {'Content-Type': 'application/json'};
    if (auth && _accessToken != null) {
      headers['Authorization'] = 'Bearer $_accessToken';
    }
    return headers;
  }

  Future<Map<String, dynamic>> _handleResponse(http.Response res) async {
    final body = jsonDecode(res.body) as Map<String, dynamic>;

    if (res.statusCode >= 200 && res.statusCode < 300) {
      return body;
    }

    final err = body['error'] as Map<String, dynamic>?;
    throw ApiException(
      res.statusCode,
      err?['code'] as String? ?? 'ERROR_DESCONOCIDO',
      err?['message'] as String? ?? 'Error sin mensaje',
    );
  }

  Future<http.Response> _sendWithRetry(
    Future<http.Response> Function() request, {
    required bool auth,
  }) async {
    final session = _session;
    final sentToken = _accessToken;
    final res = await request();
    if (!auth) return res;
    _checkSession(session);

    if (res.statusCode == 401) {
      final newToken = _accessToken != null && _accessToken != sentToken
          ? _accessToken
          : await renewAccessToken();
      _checkSession(session);
      if (newToken != null) {
        final retry = await request();
        _checkSession(session);
        return retry;
      }
    }
    return res;
  }

  Future<Map<String, dynamic>> _requestWithRetry(
    Future<http.Response> Function() request, {
    bool auth = false,
  }) async => _handleResponse(await _sendWithRetry(request, auth: auth));

  // Build the URL from the ID instead of forwarding the token to a stored URL.
  Future<Uint8List> getTicketPhoto(String id) async {
    final uri = Uri.parse('$_baseUrl/tickets/${Uri.encodeComponent(id)}/foto');
    final response = await _sendWithRetry(
      () => _client.get(uri, headers: _headers(auth: true)),
      auth: true,
    );
    final type = response.headers['content-type'] ?? '';
    if (response.statusCode != 200 || !type.startsWith('image/')) {
      throw ApiException(
        response.statusCode,
        'FOTO_NO_DISPONIBLE',
        'No se pudo cargar la foto del ticket',
      );
    }
    return response.bodyBytes;
  }

  Future<Map<String, dynamic>> post(
    String path, {
    Map<String, dynamic>? body,
    bool auth = false,
  }) async {
    return _requestWithRetry(
      () => _client.post(
        Uri.parse('$_baseUrl$path'),
        headers: _headers(auth: auth),
        body: body == null ? null : jsonEncode(body),
      ),
      auth: auth,
    );
  }

  // Subida de archivos (multipart). No lleva Content-Type manual:
  // MultipartRequest pone el suyo con el 'boundary' correcto.
  Future<Map<String, dynamic>> postMultipart(
    String path, {
    required List<int> bytes,
    required String filename,
    required String field,
    String? contentType,
    Map<String, String>? fields,
    bool auth = false,
  }) async {
    final uri = Uri.parse('$_baseUrl$path');

    Future<http.Response> doRequest() async {
      final req = http.MultipartRequest('POST', uri);
      if (auth && _accessToken != null) {
        req.headers['Authorization'] = 'Bearer $_accessToken';
      }
      fields?.forEach((k, v) => req.fields[k] = v);
      req.files.add(
        http.MultipartFile.fromBytes(
          field,
          bytes,
          filename: filename,
          // Etiqueta el tipo (p.ej. image/jpeg) para que el backend no lo rechace.
          contentType: contentType != null
              ? MediaType.parse(contentType)
              : null,
        ),
      );
      final streamed = await _client.send(req);
      return http.Response.fromStream(streamed);
    }

    return _requestWithRetry(doRequest, auth: auth);
  }

  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
    bool auth = false,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl$path',
    ).replace(queryParameters: query?.map((k, v) => MapEntry(k, v.toString())));
    return _requestWithRetry(
      () => _client.get(uri, headers: _headers(auth: auth)),
      auth: auth,
    );
  }

  Future<Map<String, dynamic>> patch(
    String path, {
    Map<String, dynamic>? body,
    bool auth = false,
  }) async {
    return _requestWithRetry(
      () => _client.patch(
        Uri.parse('$_baseUrl$path'),
        headers: _headers(auth: auth),
        body: body == null ? null : jsonEncode(body),
      ),
      auth: auth,
    );
  }

  Future<void> delete(String path, {bool auth = false}) async {
    final res = await _sendWithRetry(
      () => _client.delete(
        Uri.parse('$_baseUrl$path'),
        headers: _headers(auth: auth),
      ),
      auth: auth,
    );
    if (res.statusCode == 204) return;
    await _handleResponse(res);
  }
}
