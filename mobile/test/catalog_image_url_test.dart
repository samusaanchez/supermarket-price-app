import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';

void main() {
  const origin = 'https://api.example.invalid';
  String? url(String value) => ApiClient.resolveCatalogImageUrl(value, origin);

  test('allows only the catalog directory on the configured API', () {
    expect(url('/uploads/abc-123.jpg'), '$origin/uploads/abc-123.jpg');
    expect(url('$origin/uploads/abc-123.jpg'), '$origin/uploads/abc-123.jpg');
    const local = 'http://localhost:3000';
    expect(
      ApiClient.resolveCatalogImageUrl('/uploads/a.png', local),
      '$local/uploads/a.png',
    );
    for (final value in [
      '',
      '/assets/a.jpg',
      'https://',
      'https://images.openfoodfacts.org:99999/images/products/316/1.jpg',
      '/uploads/folder/a.jpg',
      '/uploads/a.jpg?x=1',
      'https://elsewhere.example.invalid/uploads/a.jpg',
      'http://api.example.invalid/uploads/a.jpg',
    ]) {
      expect(url(value), isNull, reason: value);
    }
  });

  test('allows HTTPS images from the documented Open Food Facts CDN only', () {
    const approved =
        'https://images.openfoodfacts.org/images/products/316/893/001/0883/front_fr.4.400.jpg';
    expect(url(approved), approved);
    for (final value in [
      approved.replaceFirst('https', 'http'),
      approved.replaceFirst(
        'images.openfoodfacts.org',
        'images.openfoodfacts.org.invalid',
      ),
      approved.replaceFirst(
        'images.openfoodfacts.org',
        'images.openfoodfacts.org:8443',
      ),
      approved.replaceFirst(
        'images.openfoodfacts.org',
        'user@images.openfoodfacts.org',
      ),
      approved.replaceFirst('/images/products/', '/different/'),
      '//images.openfoodfacts.org/images/products/316/1.jpg',
    ]) {
      expect(url(value), isNull, reason: value);
    }
  });
}
