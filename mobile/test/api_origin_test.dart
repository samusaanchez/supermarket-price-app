import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';

void main() {
  String origin(String raw, {bool release = true}) => ApiClient.resolveOrigin(
    raw,
    release: release,
    localFallback: 'http://localhost:3000',
  );
  final invalid = throwsA(
    isA<ApiException>().having((e) => e.code, 'code', 'API_CONFIG_INVALIDA'),
  );

  test('release requires an explicit HTTPS origin', () {
    for (final input in [
      '',
      ' ',
      'http://localhost:3000',
      'http://api.example.invalid',
    ]) {
      expect(() => origin(input), invalid, reason: input);
    }
    expect(
      origin('https://api.example.invalid/'),
      'https://api.example.invalid',
    );
    expect(
      origin('https://api.example.invalid:8443'),
      'https://api.example.invalid:8443',
    );
  });

  test('development keeps HTTP on explicit loopback only', () {
    expect(origin('', release: false), 'http://localhost:3000');
    expect(
      origin('http://127.0.0.1:3000', release: false),
      'http://127.0.0.1:3000',
    );
    expect(origin('http://[::1]:3000', release: false), 'http://[::1]:3000');
    expect(() => origin('http://api.example.invalid', release: false), invalid);
  });

  test(
    'credentials, path, query, fragment and invalid ports are not an origin',
    () {
      for (final input in [
        'https://user@api.example.invalid',
        'https://@api.example.invalid',
        'https://api.example.invalid/api/v1',
        'https://api.example.invalid?',
        'https://api.example.invalid#',
        'https://api.example.invalid:0',
        'https://api.example.invalid:99999',
        'https://',
      ]) {
        expect(() => origin(input), invalid, reason: input);
      }
    },
  );
}
