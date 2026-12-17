import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/testing.dart';
import 'package:mobile/providers/auth_provider.dart';
import 'package:mobile/screens/upload/ticket_photo.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/auth_service.dart';
import 'package:mobile/services/tickets_service.dart';
import 'package:provider/provider.dart';

class _FixtureAuth extends AuthService {
  _FixtureAuth(super.api);

  @override
  Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async => {'id': email};

  @override
  Future<void> logout() async {}
}

class _FixturePhotos extends TicketsService {
  _FixturePhotos(super.api);

  final requests = <(String, Completer<Uint8List>)>[];

  @override
  Future<Uint8List> photo(String id) {
    final response = Completer<Uint8List>();
    requests.add((id, response));
    return response.future;
  }
}

void main() {
  for (final renderSignedOut in [true, false]) {
    testWidgets(
      'a delayed ticket photo stays private (signed-out frame: $renderSignedOut)',
      (tester) async {
        final client = MockClient((request) async {
          throw StateError('No HTTP expected for this widget test');
        });
        addTearDown(client.close);
        final api = ApiClient(client: client);
        final auth = AuthProvider(_FixtureAuth(api));
        addTearDown(auth.dispose);
        final photos = _FixturePhotos(api);
        const fallback = 'Sin foto';
        const ticketId = 'fixture-ticket';
        final pixel = base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX2QAAAAASUVORK5CYII=',
        );
        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<AuthProvider>.value(value: auth),
              Provider<TicketsService>.value(value: photos),
            ],
            child: const MaterialApp(
              home: Scaffold(
                body: TicketPhoto(
                  ticketId: ticketId,
                  placeholder: Text(fallback),
                ),
              ),
            ),
          ),
        );
        expect(find.text(fallback), findsOneWidget);
        expect(photos.requests, isEmpty);
        expect(
          await auth.login(email: 'first@example.test', password: 'fixture'),
          isTrue,
        );
        await tester.pump();
        expect(photos.requests.single.$1, ticketId);

        await auth.logout();
        if (renderSignedOut) {
          await tester.pump();
          expect(find.text(fallback), findsOneWidget);
        }
        expect(photos.requests, hasLength(1));
        expect(
          await auth.login(email: 'second@example.test', password: 'fixture'),
          isTrue,
        );
        await tester.pump();
        expect(photos.requests, hasLength(2));
        expect(photos.requests.last.$1, ticketId);

        // Keep the widget in place and resolve the obsolete response first.
        photos.requests.first.$2.complete(pixel);
        await tester.pumpAndSettle();
        expect(find.text(fallback), findsOneWidget);
        expect(find.byType(Image), findsNothing);

        photos.requests.last.$2.completeError(
          ApiException(404, 'NO_ENCONTRADO', 'synthetic ticket not visible'),
        );
        await tester.pumpAndSettle();
        expect(find.text(fallback), findsOneWidget);
        expect(find.byType(Image), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );
  }
}
