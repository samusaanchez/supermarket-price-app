import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/tickets_service.dart';

void main() {
  final a = {'id': 1, 'cadena': 'Dia', 'direccion': 'Calle Prueba 8'};
  final b = {'id': 2, 'cadena': 'Dia', 'direccion': 'Calle Prueba 12'};
  final c = {'id': 3, 'cadena': 'Alcampo', 'direccion': 'Calle Prueba 8'};
  final duplicate = {...a, 'id': 4};

  test('OCR suggests a single store only for a chain and address match', () {
    expect(
      TicketsService.suggestStore(
        [a, b, c],
        ' DIA ',
        'Calle Prueba 8, 28000 Madrid',
      ),
      1,
    );
    expect(TicketsService.suggestStore([a], 'Dia', null), isNull);
    expect(TicketsService.suggestStore([a], 'Dia', 'Calle Prueba 12'), isNull);
    expect(
      TicketsService.suggestStore([a, duplicate], 'Dia', 'Calle Prueba 8'),
      isNull,
    );
    expect(TicketsService.suggestStore([c], 'Dia', 'Calle Prueba 8'), isNull);
  });

  test(
    'OCR compares simple street abbreviations but never guesses a number',
    () {
      expect(
        TicketsService.suggestStore([a, b], 'Dia', 'C/ Prueba 8, 28000 Madrid'),
        1,
      );
      expect(TicketsService.suggestStore([a, b], 'Dia', 'C/ Prueba'), isNull);
      expect(
        TicketsService.suggestStore([a, duplicate], 'Dia', 'C/ Prueba 8'),
        isNull,
      );
    },
  );

  test('OCR preserves civic suffixes and does not guess a missing suffix', () {
    final plain = {'id': 10, 'cadena': 'Dia', 'direccion': 'Calle Ficticia 28'};
    final portalA = {
      'id': 11,
      'cadena': 'Dia',
      'direccion': 'Calle Ficticia 28 A',
    };
    final portalB = {
      'id': 12,
      'cadena': 'Dia',
      'direccion': 'Calle Ficticia 28 B',
    };
    expect(
      TicketsService.suggestStore(
        [plain, portalA, portalB],
        'Dia',
        'C/ Ficticia 28 A, 28000 Madrid',
      ),
      11,
    );
    expect(
      TicketsService.suggestStore(
        [portalA, portalB],
        'Dia',
        'C/ Ficticia 28 b',
      ),
      12,
    );
    expect(
      TicketsService.suggestStore(
        [plain, portalA, portalB],
        'Dia',
        'C/ Ficticia 28',
      ),
      10,
    );
    expect(
      TicketsService.suggestStore([portalA, portalB], 'Dia', 'C/ Ficticia 28'),
      isNull,
    );
    expect(
      TicketsService.suggestStore([plain, portalA], 'Dia', 'C/ Ficticia 28 B'),
      isNull,
    );
    expect(
      TicketsService.suggestStore([plain, portalA], 'Dia', 'C/ Ficticia 28A'),
      isNull,
    );
    expect(
      TicketsService.suggestStore(
        [
          portalA,
          {...portalA, 'id': 13},
        ],
        'Dia',
        'C/ Ficticia 28 A',
      ),
      isNull,
    );
  });
}
