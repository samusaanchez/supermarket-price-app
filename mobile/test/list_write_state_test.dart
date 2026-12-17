import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobile/screens/list/list_detail_screen.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/listas_service.dart';
import 'package:provider/provider.dart';

http.Response listResponse({int? quantity = 1}) => http.Response(
  jsonEncode({
    'lista': {'id': 'synthetic', 'nombre': 'Cesta ficticia'},
    'items': [
      if (quantity != null)
        {
          'id': 'item-synthetic',
          'producto_id': 'product-synthetic',
          'nombre': 'Leche',
          'marca': 'Marca ficticia',
          'tamano': 'Envase',
          'cantidad': quantity,
        },
    ],
  }),
  200,
);

Future<void> showList(WidgetTester tester, MockClient client) async {
  await tester.pumpWidget(
    Provider.value(
      value: ListasService(ApiClient(client: client)),
      child: const MaterialApp(home: ListDetailScreen(listaId: 'synthetic')),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('confirmed edits finish before comparison can read the basket', (
    tester,
  ) async {
    final pending = Completer<http.Response>();
    int writes = 0;
    await showList(
      tester,
      MockClient((request) async {
        if (request.method == 'GET') return listResponse();
        expect(request.method, 'PATCH');
        expect(jsonDecode(request.body)['cantidad'], 2);
        writes++;
        return pending.future;
      }),
    );
    await tester.tap(find.byTooltip('Más'));
    await tester.pump();
    final compare = find.byType(FloatingActionButton);
    expect(tester.widget<FloatingActionButton>(compare).onPressed, isNull);
    expect(
      tester
          .widget<IconButton>(
            find.widgetWithIcon(IconButton, Icons.add_circle_outline),
          )
          .onPressed,
      isNull,
    );
    expect(find.text('1'), findsOneWidget);
    pending.complete(
      http.Response('{"item":{"id":"item-synthetic","cantidad":2}}', 200),
    );
    await tester.pumpAndSettle();
    expect(writes, 1);
    expect(find.text('2'), findsOneWidget);
    expect(tester.widget<FloatingActionButton>(compare).onPressed, isNotNull);
  });

  testWidgets(
    'lost write response reads server state and does not replay the write',
    (tester) async {
      var reads = 0;
      var writes = 0;
      await showList(
        tester,
        MockClient((request) async {
          if (request.method == 'GET')
            return listResponse(quantity: ++reads == 1 ? 1 : 2);
          expect(request.method, 'PATCH');
          writes++;
          return http.Response('<html>respuesta perdida</html>', 502);
        }),
      );
      await tester.tap(find.byTooltip('Más'));
      await tester.pumpAndSettle();
      expect(writes, 1);
      expect(reads, 2);
      expect(find.text('2'), findsOneWidget);
      expect(
        find.textContaining('Revisa el cambio antes de repetir'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'failed read after an uncertain deletion does not offer stale comparison',
    (tester) async {
      var reads = 0;
      var writes = 0;
      await showList(
        tester,
        MockClient((request) async {
          if (request.method == 'GET') {
            return ++reads == 1
                ? listResponse()
                : http.Response('offline', 503);
          }
          expect(request.method, 'DELETE');
          writes++;
          return http.Response('offline', 503);
        }),
      );
      await tester.tap(find.byTooltip('Quitar'));
      await tester.pumpAndSettle();
      expect(writes, 1);
      expect(reads, 2);
      expect(find.text('Comparar precios'), findsNothing);
      expect(find.text('Reintentar'), findsOneWidget);
      expect(
        find.textContaining('No se pudo comprobar el cambio'),
        findsOneWidget,
      );
    },
  );
}
