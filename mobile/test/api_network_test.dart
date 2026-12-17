import 'dart:async';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/auth_service.dart';

Matcher apiError(String code) =>
    isA<ApiException>().having((e) => e.code, 'code', code);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a timed out write is not silently sent again', () async {
    var attempts = 0;
    final response = Completer<http.Response>();
    final api = ApiClient(
      requestTimeout: const Duration(milliseconds: 20),
      client: MockClient((_) {
        attempts++;
        return response.future;
      }),
    );
    await expectLater(
      api.post('/tickets/1/confirmar', auth: true),
      throwsA(apiError('RESULTADO_DESCONOCIDO')),
    );
    response.complete(http.Response('{}', 200));
    await Future<void>.delayed(Duration.zero);
    expect(attempts, 1);
  });

  test(
    'HTML and network failures become typed errors without remote content',
    () async {
      final api = ApiClient(
        client: MockClient((request) async {
          if (request.url.path.endsWith('/off')) {
            throw http.ClientException('raw detail');
          }
          return http.Response('<html>raw detail</html>', 502);
        }),
      );
      await expectLater(
        api.get('/bad'),
        throwsA(
          allOf(
            apiError('RESPUESTA_NO_VALIDA'),
            isA<ApiException>().having(
              (e) => e.message,
              'message',
              isNot(contains('raw detail')),
            ),
          ),
        ),
      );
      await expectLater(api.get('/off'), throwsA(apiError('ERROR_RED')));
    },
  );

  test(
    '404 JSON errors still show the API code and 204 works as before',
    () async {
      final api = ApiClient(
        client: MockClient(
          (request) async => request.method == 'DELETE'
              ? http.Response('', 204)
              : http.Response(
                  '{"error":{"code":"NO_ENCONTRADO","message":"No existe"}}',
                  404,
                ),
        ),
      );
      await expectLater(
        api.get('/missing'),
        throwsA(apiError('NO_ENCONTRADO')),
      );
      await expectLater(api.delete('/missing'), completes);
    },
  );

  test(
    'a proxy 401 during refresh does not erase the stored session',
    () async {
      const storage = FlutterSecureStorage();
      FlutterSecureStorage.setMockInitialValues({
        'access_token': 'expired',
        'refresh_token': 'saved',
      });
      final api = ApiClient(
        client: MockClient(
          (request) async => request.url.path.endsWith('/auth/refresh')
              ? http.Response('<html>proxy</html>', 401)
              : http.Response(
                  '{"error":{"code":"TOKEN_INVALIDO","message":"Caducado"}}',
                  401,
                ),
        ),
      );
      AuthService(api, storage: storage);
      api.setAccessToken('expired');
      await expectLater(
        api.get('/tickets', auth: true),
        throwsA(apiError('RESPUESTA_NO_VALIDA')),
      );
      expect(await storage.read(key: 'refresh_token'), 'saved');
    },
  );

  test(
    'a write with no usable response cannot claim the data was saved',
    () async {
      final api = ApiClient(
        client: MockClient(
          (_) async => http.Response('<html>ignored</html>', 200),
        ),
      );
      await expectLater(
        api.post('/tickets/1/confirmar'),
        throwsA(apiError('RESULTADO_DESCONOCIDO')),
      );
      await expectLater(
        api.post('/tickets/1/ocr', writesData: false),
        throwsA(apiError('RESPUESTA_NO_VALIDA')),
      );
    },
  );

  test('a failed upload reports that the write could have happened', () async {
    final api = ApiClient(
      client: MockClient((_) async {
        throw http.ClientException('internal');
      }),
    );
    await expectLater(
      api.postMultipart(
        '/tickets',
        bytes: [65],
        filename: 'fake.png',
        field: 'foto',
      ),
      throwsA(apiError('RESULTADO_DESCONOCIDO')),
    );
  });
}
