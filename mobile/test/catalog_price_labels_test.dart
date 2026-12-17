import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/catalog_price_labels.dart';

void main() {
  test('does not invent a measure when data is missing or invalid', () {
    for (final (amount, unit) in [
      (null, null),
      (500, null),
      (null, 'g'),
      (0, 'g'),
      (-1, 'g'),
      ('bad', 'g'),
      ('NaN', 'g'),
      ('Infinity', 'g'),
      (1, 'unknown'),
    ]) {
      expect(
        ProductMeasure.fromFields(amount, unit),
        isNull,
        reason: '$amount $unit',
      );
    }
  });

  test('converts explicit volumes and weights to price per litre or kilo', () {
    final weight = ProductMeasure.fromFields('500.000', 'g')!;
    expect(weight.label, '500 g');
    expect(weight.priceLabel('1.29'), '2.580 €/kg');
    expect(
      ProductMeasure.fromFields(0.5, 'kg')!.priceLabel('1.29'),
      '2.580 €/kg',
    );
    final volume = ProductMeasure.fromFields(750, 'ml')!;
    expect(volume.label, '750 ml');
    expect(volume.priceLabel(1.50), '2.000 €/L');
    expect(ProductMeasure.fromFields('1.5', 'L')!.priceLabel(3), '2.000 €/L');
  });

  test('shows unit price only when package price is valid', () {
    final measure = ProductMeasure.fromFields(12, 'ud')!;
    expect(measure.priceLabel(3), '0.250 €/ud');
    for (final bad in [null, '', 'desconocido', 'Infinity', -1]) {
      expect(measure.priceLabel(bad), isNull);
    }
  });
}
