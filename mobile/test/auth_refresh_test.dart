import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobile/providers/auth_provider.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/auth_service.dart';

http.Response jsonResponse(int status, Map<String, Object> body) =>
    http.Response(
      jsonEncode(body),
      status,
      headers: {'content-type': 'application/json'},
    );

http.Response rejected(int status) => jsonResponse(status, {
  'error': {'code': 'TOKEN_INVALIDO', 'message': 'synthetic'},
});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const storage = FlutterSecureStorage();

  setUp(
    () => FlutterSecureStorage.setMockInitialValues({
      'access_token': 'expired',
      'refresh_token': 'refresh',
    }),
  );

  test(
    'concurrent private GET, PATCH and DELETE use one refresh and retry once',
    () async {
      final firstAttempts = Completer<void>();
      final refreshStarted = Completer<void>();
      final releaseRefresh = Completer<void>();
      var refreshes = 0;
      var expiredRequests = 0;
      final retried = <String>[];
      final api = ApiClient(
        client: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            refreshes++;
            expect(request.headers['authorization'], isNull);
            expect(jsonDecode(request.body), {'refreshToken': 'refresh'});
            refreshStarted.complete();
            await releaseRefresh.future;
            return jsonResponse(200, {'accessToken': 'fresh'});
          }
          if (request.headers['authorization'] == 'Bearer expired') {
            if (++expiredRequests == 3) firstAttempts.complete();
            return rejected(401);
          }
          expect(request.headers['authorization'], 'Bearer fresh');
          retried.add(request.method);
          return request.method == 'DELETE'
              ? http.Response('', 204)
              : jsonResponse(200, {});
        }),
      );
      AuthService(api, storage: storage);
      api.setAccessToken('expired');
      final requests = Future.wait([
        api.get('/listas/1', auth: true),
        api.patch('/listas/1', auth: true, body: {'nombre': 'test'}),
        api.delete('/listas/1', auth: true),
      ]);
      await Future.wait([firstAttempts.future, refreshStarted.future]);
      releaseRefresh.complete();
      await requests;
      expect(refreshes, 1);
      expect(retried, unorderedEquals(['GET', 'PATCH', 'DELETE']));
      expect(await storage.read(key: 'access_token'), 'fresh');
    },
  );

  test('public auth and non-401 failures never renew', () async {
    var refreshes = 0;
    final api = ApiClient(
      client: MockClient((request) async {
        if (request.url.path.endsWith('/auth/refresh')) refreshes++;
        return rejected(request.url.path.endsWith('/auth/login') ? 401 : 503);
      }),
    );
    AuthService(api, storage: storage);
    await expectLater(
      api.post('/auth/login'),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 401)),
    );
    await expectLater(
      api.get('/listas', auth: true),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 503)),
    );
    expect(refreshes, 0);
    expect(await storage.read(key: 'refresh_token'), 'refresh');
  });

  test(
    'logout prevents an in-flight refresh from restoring credentials',
    () async {
      final refreshStarted = Completer<void>();
      final createResponse = Completer<void>();
      var privateAttempts = 0;
      final api = ApiClient(
        client: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            refreshStarted.complete();
            await createResponse.future;
            return jsonResponse(200, {'accessToken': 'late'});
          }
          privateAttempts++;
          return rejected(401);
        }),
      );
      final auth = AuthService(api, storage: storage);
      api.setAccessToken('expired');
      final checked = expectLater(
        api.get('/listas', auth: true),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'SESION_CAMBIADA'),
        ),
      );
      await refreshStarted.future;
      await auth.logout();
      createResponse.complete();
      await checked;
      expect(privateAttempts, 1);
      expect(await storage.read(key: 'access_token'), isNull);
      expect(await storage.read(key: 'refresh_token'), isNull);
    },
  );

  test('an unavailable refresh endpoint keeps the stored login', () async {
    final api = ApiClient(
      client: MockClient(
        (request) async =>
            rejected(request.url.path.endsWith('/auth/refresh') ? 503 : 401),
      ),
    );
    AuthService(api, storage: storage);
    api.setAccessToken('expired');
    await expectLater(
      api.get('/listas', auth: true),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 503)),
    );
    expect(await storage.read(key: 'access_token'), 'expired');
    expect(await storage.read(key: 'refresh_token'), 'refresh');
  });

  test('invalid refresh ends the session and clears stored tokens', () async {
    final api = ApiClient(client: MockClient((request) async => rejected(401)));
    final provider = AuthProvider(AuthService(api, storage: storage));
    addTearDown(provider.dispose);
    await provider.bootstrap();
    expect(provider.status, AuthStatus.unauthenticated);
    expect(provider.canRetrySavedSession, isFalse);
    expect(await storage.read(key: 'access_token'), isNull);
    expect(await storage.read(key: 'refresh_token'), isNull);
  });

  test(
    'offline bootstrap leaves the waiting screen without deleting credentials',
    () async {
      final api = ApiClient(
        client: MockClient((request) async => rejected(503)),
      );
      final provider = AuthProvider(AuthService(api, storage: storage));
      addTearDown(provider.dispose);
      await provider.bootstrap();
      expect(provider.status, AuthStatus.unauthenticated);
      expect(provider.lastError, isNotNull);
      expect(await storage.read(key: 'refresh_token'), 'refresh');
      expect(provider.canRetrySavedSession, isTrue);
    },
  );

  test(
    'an unavailable connection leaves a saved session eligible for retry',
    () async {
      final api = ApiClient(
        client: MockClient((request) async {
          throw TimeoutException('synthetic timeout');
        }),
      );
      final provider = AuthProvider(AuthService(api, storage: storage));
      addTearDown(provider.dispose);
      await provider.bootstrap();
      expect(provider.canRetrySavedSession, isTrue);
      expect(await storage.read(key: 'refresh_token'), 'refresh');
    },
  );

  test(
    'explicit retry restores a saved session once without a password',
    () async {
      final ready = Completer<http.Response>();
      final retryStarted = Completer<void>();
      var reads = 0;
      final api = ApiClient(
        client: MockClient((request) async {
          expect(request.method, 'GET');
          expect(request.url.path, '/api/v1/auth/me');
          if (++reads == 1) return rejected(503);
          retryStarted.complete();
          return ready.future;
        }),
      );
      final provider = AuthProvider(AuthService(api, storage: storage));
      addTearDown(provider.dispose);
      await provider.bootstrap();
      expect(provider.canRetrySavedSession, isTrue);
      expect(reads, 1);
      final retry = provider.retrySavedSession();
      await retryStarted.future;
      expect(provider.restoringSavedSession, isTrue);
      await provider.retrySavedSession();
      expect(
        await provider.login(
          email: 'other@example.invalid',
          password: 'not-used',
        ),
        isFalse,
      );
      expect(reads, 2);
      ready.complete(
        jsonResponse(200, {
          'user': {'id': 'synthetic'},
        }),
      );
      await retry;
      expect(provider.status, AuthStatus.authenticated);
      expect(provider.user?['id'], 'synthetic');
      expect(provider.restoringSavedSession, isFalse);
      expect(provider.canRetrySavedSession, isFalse);
      expect(await storage.read(key: 'refresh_token'), 'refresh');
    },
  );

  test('refresh-only startup can recover after a temporary failure', () async {
    FlutterSecureStorage.setMockInitialValues({'refresh_token': 'refresh'});
    final calls = <String>[];
    final api = ApiClient(
      client: MockClient((request) async {
        calls.add('${request.method} ${request.url.path}');
        if (request.url.path == '/api/v1/auth/refresh') {
          expect(request.headers['authorization'], isNull);
          expect(jsonDecode(request.body), {'refreshToken': 'refresh'});
          if (calls.length == 1) return rejected(503);
          return jsonResponse(200, {'accessToken': 'fresh'});
        }
        expect(request.url.path, '/api/v1/auth/me');
        expect(request.headers['authorization'], 'Bearer fresh');
        return jsonResponse(200, {
          'user': {'id': 'synthetic'},
        });
      }),
    );
    final provider = AuthProvider(AuthService(api, storage: storage));
    addTearDown(provider.dispose);

    await provider.bootstrap();
    expect(provider.status, AuthStatus.unauthenticated);
    expect(provider.user, isNull);
    expect(provider.canRetrySavedSession, isTrue);
    expect(calls, ['POST /api/v1/auth/refresh']);
    expect(await storage.read(key: 'access_token'), isNull);
    expect(await storage.read(key: 'refresh_token'), 'refresh');

    await provider.retrySavedSession();
    expect(calls, [
      'POST /api/v1/auth/refresh',
      'POST /api/v1/auth/refresh',
      'GET /api/v1/auth/me',
    ]);
    expect(provider.status, AuthStatus.authenticated);
    expect(provider.user?['id'], 'synthetic');
    expect(provider.canRetrySavedSession, isFalse);
    expect(await storage.read(key: 'access_token'), 'fresh');
    expect(await storage.read(key: 'refresh_token'), 'refresh');
  });

  test(
    'logging out during a retry prevents the old session from returning',
    () async {
      final pending = Completer<http.Response>();
      final started = Completer<void>();
      var reads = 0;
      final api = ApiClient(
        client: MockClient((request) async {
          if (++reads == 1) return rejected(503);
          started.complete();
          return pending.future;
        }),
      );
      final provider = AuthProvider(AuthService(api, storage: storage));
      addTearDown(provider.dispose);
      await provider.bootstrap();
      final restore = provider.retrySavedSession();
      await started.future;
      await provider.logout();
      pending.complete(
        jsonResponse(200, {
          'user': {'id': 'old'},
        }),
      );
      await restore;
      expect(provider.status, AuthStatus.unauthenticated);
      expect(provider.user, isNull);
      expect(provider.canRetrySavedSession, isFalse);
      await provider.retrySavedSession();
      expect(reads, 2);
      expect(await storage.read(key: 'refresh_token'), isNull);
    },
  );

  test(
    'multipart is rebuilt for its only retry, even if still unauthorized',
    () async {
      var uploads = 0;
      var refreshes = 0;
      final api = ApiClient(
        client: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            refreshes++;
            return jsonResponse(200, {'accessToken': 'fresh'});
          }
          uploads++;
          expect(
            request.headers['authorization'],
            uploads == 1 ? 'Bearer expired' : 'Bearer fresh',
          );
          expect(
            request.headers['content-type'],
            startsWith('multipart/form-data; boundary='),
          );
          expect(request.body, contains('ticket-ficticio.png'));
          return rejected(401);
        }),
      );
      AuthService(api, storage: storage);
      api.setAccessToken('expired');
      await expectLater(
        api.postMultipart(
          '/tickets',
          bytes: [65, 66],
          filename: 'ticket-ficticio.png',
          field: 'foto',
          auth: true,
        ),
        throwsA(isA<ApiException>()),
      );
      expect(uploads, 2);
      expect(refreshes, 1);
    },
  );
}
