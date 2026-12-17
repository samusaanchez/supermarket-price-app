import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/foundation.dart'
    show
        defaultTargetPlatform,
        kIsWeb,
        kReleaseMode,
        TargetPlatform,
        visibleForTesting;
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
  ApiClient({http.Client? client, Duration? requestTimeout})
    : _client = client ?? http.Client(),
      _requestTimeout = requestTimeout ?? const Duration(seconds: 25);

  static const refreshTimeout = Duration(seconds: 15);
  static const uploadTimeout = Duration(seconds: 60);
  static const ocrTimeout = Duration(seconds: 75);
  static const _renewableAuthErrors = {
    'TOKEN_FALTA',
    'TOKEN_INVALIDO',
    'TOKEN_TIPO_INVALIDO',
  };
  static final _errorCode = RegExp(r'^[A-Z0-9_]{1,64}$');

  final http.Client _client;
  final Duration _requestTimeout;
  static const _originOverride = String.fromEnvironment('API_ORIGIN');
  static const apiConfigErrorMessage =
      'La app no tiene un origen HTTPS válido para la API.';

  @visibleForTesting
  static String resolveOrigin(
    String raw, {
    required bool release,
    required String localFallback,
  }) {
    final input = raw.trim();
    if (input.isEmpty && !release) return localFallback;
    final uri = Uri.tryParse(input);
    final localHttp =
        !release &&
        uri?.scheme == 'http' &&
        const {'localhost', '127.0.0.1', '::1'}.contains(uri?.host);
    if (uri == null ||
        (uri.scheme != 'https' && !localHttp) ||
        uri.host.isEmpty ||
        input.contains('@') ||
        uri.port <= 0 ||
        uri.port > 65535 ||
        (uri.path.isNotEmpty && uri.path != '/') ||
        uri.hasQuery ||
        uri.hasFragment) {
      throw ApiException(
        0,
        'API_CONFIG_INVALIDA',
        apiConfigErrorMessage,
      );
    }
    return uri.origin;
  }

  static String get origin => resolveOrigin(
    _originOverride,
    release: kReleaseMode,
    localFallback: !kIsWeb && defaultTargetPlatform == TargetPlatform.android
        ? 'http://10.0.2.2:3000'
        : 'http://localhost:3000',
  );

  static String get _baseUrl => '$origin/api/v1';

  static final _localCatalogImage = RegExp(
    r'^/uploads/[a-zA-Z0-9][a-zA-Z0-9_-]*\.(?:jpe?g|png|webp|gif|bmp|tiff?|heic|heif|avif)$',
    caseSensitive: false,
  );
  static final _offImage = RegExp(
    r'^/images/products/(?:[0-9]+/)+[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$',
    caseSensitive: false,
  );

  static String? imageUrl(String? value) =>
      value == null || value.isEmpty ? null : resolveCatalogImageUrl(value, origin);

  @visibleForTesting
  static String? resolveCatalogImageUrl(String value, String apiOrigin) {
    if (value.length > 1024 || RegExp(r'[\x00-\x20\x7F\\%@]').hasMatch(value)) return null;
    if (_localCatalogImage.hasMatch(value)) return '$apiOrigin$value';
    final uri = Uri.tryParse(value);
    if (uri == null ||
        !uri.hasAuthority ||
        uri.host.isEmpty ||
        uri.port <= 0 ||
        uri.port > 65535 ||
        uri.hasQuery ||
        uri.hasFragment ||
        (uri.scheme != 'https' && uri.scheme != 'http')) {
      return null;
    }
    if (uri.origin == apiOrigin && _localCatalogImage.hasMatch(uri.path)) {
      return '$apiOrigin${uri.path}';
    }
    if (uri.scheme == 'https' && uri.host == 'images.openfoodfacts.org' &&
        uri.port == 443 && _offImage.hasMatch(uri.path)) {
      return uri.toString();
    }
    return null;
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

  Map<String, dynamic>? _jsonResponse(http.Response res) {
    try {
      final value = jsonDecode(res.body);
      return value is Map<String, dynamic> ? value : null;
    } on FormatException {
      return null;
    }
  }

  ({String code, String message})? _serverError(Map<String, dynamic>? body) {
    final error = body?['error'];
    if (error is! Map<String, dynamic>) return null;
    final code = error['code'];
    final message = error['message'];
    if (code is! String ||
        !_errorCode.hasMatch(code) ||
        message is! String ||
        message.trim().isEmpty ||
        message.length > 300) {
      return null;
    }
    return (code: code, message: message);
  }

  Map<String, dynamic> _handleResponse(
    http.Response res, {
    required bool writesData,
  }) {
    final body = _jsonResponse(res);
    if (res.statusCode >= 200 && res.statusCode < 300 && body != null) {
      return body;
    }
    final error = _serverError(body);
    if (writesData &&
        error == null &&
        (res.statusCode < 300 || res.statusCode >= 500)) {
      throw _unknownWriteResult(res.statusCode);
    }
    throw ApiException(
      res.statusCode,
      error?.code ?? 'RESPUESTA_NO_VALIDA',
      error?.message ?? 'No se recibió una respuesta válida de la API.',
    );
  }

  ApiException _unknownWriteResult([int status = 0]) => ApiException(
    status,
    'RESULTADO_DESCONOCIDO',
    'No se pudo comprobar si se guardó. Revisa el estado antes de repetir.',
  );

  Future<http.Response> _attempt(
    Future<http.Response> Function() request,
    Duration? timeout,
    bool writesData,
  ) async {
    try {
      return await request().timeout(timeout ?? _requestTimeout);
    } on TimeoutException {
      if (writesData) throw _unknownWriteResult();
      throw ApiException(
        0,
        'TIEMPO_AGOTADO',
        'No llegó respuesta a tiempo. Comprueba el estado antes de repetir.',
      );
    } on http.ClientException {
      if (writesData) throw _unknownWriteResult();
      throw ApiException(0, 'ERROR_RED', 'No se pudo conectar con la API.');
    }
  }

  Future<http.Response> _sendWithRetry(
    Future<http.Response> Function() request, {
    required bool auth,
    Duration? timeout,
    bool writesData = false,
  }) async {
    final session = _session;
    final sentToken = _accessToken;
    final res = await _attempt(request, timeout, writesData);
    if (!auth) return res;
    _checkSession(session);

    if (res.statusCode == 401 &&
        _renewableAuthErrors.contains(_serverError(_jsonResponse(res))?.code)) {
      final newToken = _accessToken != null && _accessToken != sentToken
          ? _accessToken
          : await renewAccessToken();
      _checkSession(session);
      if (newToken != null) {
        final retry = await _attempt(request, timeout, writesData);
        _checkSession(session);
        return retry;
      }
    }
    return res;
  }

  Future<Map<String, dynamic>> _requestWithRetry(
    Future<http.Response> Function() request, {
    bool auth = false,
    Duration? timeout,
    bool writesData = false,
  }) async => _handleResponse(
    await _sendWithRetry(
      request,
      auth: auth,
      timeout: timeout,
      writesData: writesData,
    ),
    writesData: writesData,
  );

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
    Duration? timeout,
    bool writesData = true,
  }) async {
    return _requestWithRetry(
      () => _client.post(
        Uri.parse('$_baseUrl$path'),
        headers: _headers(auth: auth),
        body: body == null ? null : jsonEncode(body),
      ),
      auth: auth,
      timeout: timeout,
      writesData: writesData,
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

    return _requestWithRetry(
      doRequest,
      auth: auth,
      timeout: uploadTimeout,
      writesData: true,
    );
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
      writesData: true,
    );
  }

  Future<void> delete(String path, {bool auth = false}) async {
    final res = await _sendWithRetry(
      () => _client.delete(
        Uri.parse('$_baseUrl$path'),
        headers: _headers(auth: auth),
      ),
      auth: auth,
      writesData: true,
    );
    if (res.statusCode == 204) return;
    _handleResponse(res, writesData: true);
  }
}
