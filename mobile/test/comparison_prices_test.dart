import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobile/screens/list/comparison_screen.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/listas_service.dart';
import 'package:provider/provider.dart';

Map<String, dynamic> fixtureStore(String name, int covered, String amount) => {
  'supermercado_nombre': name,
  'supermercado_cadena': 'Cadena ficticia',
  'productos_disponibles': covered,
  'total': amount,
  'items': [
    {
      'nombre': 'Leche',
      'marca': 'Marca de prueba',
      'tamano': 'Envase',
      'cantidad': 3,
      'precio': covered > 0 ? '1.25' : null,
      'subtotal': covered > 0 ? '3.75' : null,
    },
    {
      'nombre': 'Arroz',
      'marca': 'Marca de prueba',
      'tamano': 'Envase',
      'cantidad': 2,
      'precio': covered == 2 ? '0.80' : null,
      'subtotal': covered == 2 ? '1.60' : null,
    },
  ],
};

Future<void> showComparison(
  WidgetTester tester,
  List<Map<String, dynamic>> stores, {
  int itemsCount = 2,
}) => showComparisonWithClient(
  tester,
  MockClient((request) async {
    expect(request.url.path, '/api/v1/listas/ficticia/comparar');
    return http.Response(
      jsonEncode({'items_count': itemsCount, 'supermercados': stores}),
      200,
    );
  }),
);

Future<void> showComparisonWithClient(
  WidgetTester tester,
  MockClient client,
) async {
  final api = ApiClient(client: client);
  await tester.pumpWidget(
    Provider.value(
      value: ListasService(api),
      child: const MaterialApp(
        home: ComparisonScreen(
          listaId: 'ficticia',
          listaNombre: 'Compra ficticia',
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('distinguishes a complete total from partial or absent prices', (
    tester,
  ) async {
    await showComparison(tester, [
      fixtureStore('Sucursal completa', 2, '5.35'),
      fixtureStore('Sucursal parcial', 1, '3.75'),
      fixtureStore('Sucursal sin precios', 0, '0.00'),
    ]);
    expect(
      find.text('Menor total con precios para toda la lista'),
      findsOneWidget,
    );
    expect(find.text('Mejor'), findsOneWidget);
    expect(find.text('Subtotal'), findsOneWidget);
    expect(find.text('3.75 €'), findsOneWidget);
    expect(find.text('0.00 €'), findsNothing);
    expect(find.text('Sin precios'), findsOneWidget);
    expect(find.text('1 / 2 con precio'), findsOneWidget);
    await tester.tap(find.text('Sucursal parcial'));
    await tester.pumpAndSettle();
    expect(find.text('Sin precio registrado'), findsOneWidget);
    expect(find.text('Marca de prueba · Envase × 3'), findsOneWidget);
  });

  testWidgets('makes no complete basket claim when every branch lacks prices', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 660);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await showComparison(tester, [fixtureStore('Sucursal parcial', 1, '3.75')]);
    expect(
      find.text(
        'Ningún supermercado tiene precios para los 2 productos de tu lista.',
      ),
      findsOneWidget,
    );
    expect(find.text('Mejor'), findsNothing);
    expect(find.text('Subtotal'), findsOneWidget);
  });

  testWidgets('an empty comparison describes the empty shopping list', (
    tester,
  ) async {
    await showComparison(tester, [], itemsCount: 0);
    expect(find.textContaining('La lista no tiene productos.'), findsOneWidget);
    expect(find.text('Sin precios'), findsNothing);
    expect(find.text('Mejor'), findsNothing);
  });

  testWidgets(
    'an unpriced basket still shows the items, without a zero total',
    (tester) async {
      await showComparison(tester, [
        fixtureStore('Sucursal sin registros', 0, '0.00'),
      ]);
      expect(find.textContaining('La lista no tiene productos.'), findsNothing);
      expect(find.text('Sin precios'), findsOneWidget);
      expect(find.text('0.00 €'), findsNothing);
      expect(find.text('Mejor'), findsNothing);
      await tester.tap(find.text('Sucursal sin registros'));
      await tester.pumpAndSettle();
      expect(find.text('Leche'), findsOneWidget);
      expect(find.text('Arroz'), findsOneWidget);
      expect(find.text('Sin precio registrado'), findsNWidgets(2));
    },
  );

  testWidgets('retry reads the updated comparison without writing the list', (
    tester,
  ) async {
    final calls = <String>[];
    await showComparisonWithClient(
      tester,
      MockClient((request) async {
        calls.add(request.method);
        expect(request.url.path, '/api/v1/listas/ficticia/comparar');
        if (calls.length == 1) return http.Response('{}', 503);
        final branch = fixtureStore('Sucursal actualizada', 1, '5.00');
        final items = (branch['items'] as List).cast<Map<String, dynamic>>();
        items[0]['cantidad'] = 4;
        items[0]['subtotal'] = '5.00';
        return http.Response(
          jsonEncode({
            'items_count': 2,
            'supermercados': [branch],
          }),
          200,
        );
      }),
    );
    expect(find.text('No se pudo cargar la comparativa'), findsOneWidget);
    await tester.tap(find.text('Reintentar'));
    await tester.pumpAndSettle();
    expect(find.text('5.00 €'), findsOneWidget);
    expect(find.text('Mejor'), findsNothing);
    await tester.tap(find.text('Sucursal actualizada'));
    await tester.pumpAndSettle();
    expect(find.text('Marca de prueba · Envase × 4'), findsOneWidget);
    expect(find.text('Sin precio registrado'), findsOneWidget);
    expect(calls, ['GET', 'GET']);
  });
}
