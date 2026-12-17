import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/screens/catalog/search_screen.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/productos_service.dart';
import 'package:provider/provider.dart';

class _SearchService extends ProductosService {
  _SearchService() : super(ApiClient());
  final queries = <String>[];
  final scopes = <int?>[];
  final pending = <Completer<List<Map<String, dynamic>>>>[];

  @override
  Future<List<Map<String, dynamic>>> buscar(
    String query, {
    int? supermercadoId,
  }) {
    queries.add(query);
    scopes.add(supermercadoId);
    final request = Completer<List<Map<String, dynamic>>>();
    pending.add(request);
    return request.future;
  }
}

Map<String, dynamic> product(String name) => {
  'id': 'synthetic',
  'nombre': name,
  'marca': 'Marca ficticia',
  'tamano': 'Envase',
};

Future<void> openSearch(WidgetTester tester, _SearchService service) async {
  await tester.pumpWidget(
    Provider<ProductosService>.value(
      value: service,
      child: const MaterialApp(home: SearchScreen(supermercadoId: 13)),
    ),
  );
  await tester.pump();
}

Future<void> query(WidgetTester tester, String value) async {
  await tester.enterText(find.byType(TextField), value);
  await tester.pump();
}

void main() {
  testWidgets('an old result cannot appear during the new debounce', (
    tester,
  ) async {
    final service = _SearchService();
    await openSearch(tester, service);
    await query(tester, 'pan');
    await tester.pump(const Duration(milliseconds: 350));
    await query(tester, 'leche');
    service.pending.first.complete([product('Pan pasado')]);
    await tester.pump();
    expect(find.text('Pan pasado'), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(service.queries, ['pan']);
    await tester.pump(const Duration(milliseconds: 350));
    service.pending.last.complete([product('Leche actual')]);
    await tester.pump();
    expect(find.text('Leche actual'), findsOneWidget);
    expect(service.queries, ['pan', 'leche']);
    expect(service.scopes, [13, 13]);
  });

  testWidgets('an earlier request with the same text stays stale', (
    tester,
  ) async {
    final service = _SearchService();
    await openSearch(tester, service);
    for (final text in ['pan', 'leche', 'pan']) {
      await query(tester, text);
      await tester.pump(const Duration(milliseconds: 350));
    }
    service.pending.last.complete([product('Pan actual')]);
    await tester.pump();
    service.pending.first.complete([product('Pan pasado')]);
    service.pending[1].completeError(StateError('old response failed'));
    await tester.pump();
    expect(find.text('Pan actual'), findsOneWidget);
    expect(find.text('Pan pasado'), findsNothing);
    expect(find.text('Error al buscar'), findsNothing);
  });

  testWidgets('clear hides an in-flight result without another request', (
    tester,
  ) async {
    final service = _SearchService();
    await openSearch(tester, service);
    await query(tester, 'pan');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.tap(find.byTooltip('Borrar búsqueda'));
    await tester.pump();
    expect(
      find.text('Escribe al menos 2 caracteres para buscar'),
      findsOneWidget,
    );
    service.pending.first.complete([product('Pan descartado')]);
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text('Pan descartado'), findsNothing);
    expect(service.queries, ['pan']);
  });
}
