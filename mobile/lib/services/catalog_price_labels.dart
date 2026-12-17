/// Reads the explicit product measurement. Never guesses from its name or size.
class ProductMeasure {
  const ProductMeasure._(this.value, this.unit);

  final double value;
  final String unit;

  static ProductMeasure? fromFields(Object? amount, Object? unit) {
    final value = _decimal(amount);
    if (value == null ||
        value <= 0 ||
        unit is! String ||
        !const {'kg', 'g', 'L', 'ml', 'ud'}.contains(unit)) {
      return null;
    }
    return ProductMeasure._(value, unit);
  }

  String get label {
    final number = value % 1 == 0 ? value.toStringAsFixed(0) : value.toString();
    return '$number $unit';
  }

  String? priceLabel(Object? packagePrice) {
    final price = _decimal(packagePrice);
    if (price == null || price < 0) return null;
    final (reference, factor) = switch (unit) {
      'g' => ('kg', 1000),
      'ml' => ('L', 1000),
      _ => (unit, 1),
    };
    final perUnit = price / value * factor;
    if (!perUnit.isFinite) return null;
    return '${perUnit.toStringAsFixed(3)} €/$reference';
  }
}

double? _decimal(Object? input) {
  final value = switch (input) {
    num number => number.toDouble(),
    String text => double.tryParse(text),
    _ => null,
  };
  return value != null && value.isFinite ? value : null;
}
