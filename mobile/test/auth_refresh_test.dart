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
