import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';
import 'package:mobile/screens/upload/upload_ticket_screen.dart';

class _Picker extends ImagePicker {
  final sources = <ImageSource>[];
  final pending = <Completer<XFile?>>[];

  @override
  Future<XFile?> pickImage({
    required ImageSource source,
    double? maxWidth,
    double? maxHeight,
    int? imageQuality,
    CameraDevice preferredCameraDevice = CameraDevice.rear,
    bool requestFullMetadata = true,
  }) {
    expect(requestFullMetadata, isFalse);
    sources.add(source);
    final completion = Completer<XFile?>();
    pending.add(completion);
    return completion.future;
  }
}

Future<void> open(WidgetTester tester, _Picker picker) => tester.pumpWidget(
  MaterialApp(home: UploadTicketScreen(imagePicker: picker)),
);

Finder source(String label) => find.widgetWithText(OutlinedButton, label);

void main() {
  testWidgets('picker cancel keeps the current image and never uploads', (
    tester,
  ) async {
    final picker = _Picker();
    await open(tester, picker);
    await tester.tap(source('Galería'));
    await tester.pump();
    expect(tester.widget<OutlinedButton>(source('Cámara')).onPressed, isNull);
    final submit = find.widgetWithText(FilledButton, 'Subir ticket');
    expect(tester.widget<FilledButton>(submit).onPressed, isNull);
    picker.pending.single.complete(
      XFile.fromData(
        base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX2QAAAAASUVORK5CYII=',
        ),
        name: 'synthetic.png',
        mimeType: 'image/png',
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsOneWidget);
    expect(tester.widget<FilledButton>(submit).onPressed, isNotNull);

    await tester.tap(source('Cámara'));
    await tester.pump();
    expect(tester.widget<FilledButton>(submit).onPressed, isNull);
    expect(tester.widget<OutlinedButton>(source('Galería')).onPressed, isNull);
    picker.pending.last.complete(null);
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsOneWidget);
    expect(tester.widget<FilledButton>(submit).onPressed, isNotNull);
    expect(picker.sources, [ImageSource.gallery, ImageSource.camera]);
  });

  testWidgets('camera denial has safe copy and permits a gallery retry', (
    tester,
  ) async {
    final picker = _Picker();
    await open(tester, picker);
    await tester.tap(source('Cámara'));
    await tester.pump();
    picker.pending.single.completeError(
      PlatformException(
        code: 'camera_access_denied',
        message: 'internal test detail',
      ),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('Permite la cámara en Ajustes o usa la galería.'),
      findsOneWidget,
    );
    expect(find.textContaining('internal test detail'), findsNothing);
    await tester.tap(source('Galería'));
    await tester.pump();
    picker.pending.last.complete(null);
    await tester.pumpAndSettle();
    expect(picker.sources, [ImageSource.camera, ImageSource.gallery]);
    expect(find.byType(Image), findsNothing);
  });

  testWidgets('a picker response after leaving the screen has no effect', (
    tester,
  ) async {
    final picker = _Picker();
    await open(tester, picker);
    await tester.tap(source('Galería'));
    await tester.pump();
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: Text('Otra pantalla'))),
    );
    picker.pending.single.completeError(
      PlatformException(code: 'photo_access_denied'),
    );
    await tester.pumpAndSettle();
    expect(find.text('Otra pantalla'), findsOneWidget);
    expect(find.byType(SnackBar), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
