import 'dart:async';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:geolocator/geolocator.dart';

class LocationDeniedException implements Exception {
  final String message;
  LocationDeniedException(this.message);

  @override
  String toString() => 'LocationDeniedException: $message';
}

class LocationService {
  static const _deadline = Duration(seconds: 12);

  Future<Position> current() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      throw LocationDeniedException(
        'Activa la ubicación en tu sistema para centrar el mapa.',
      );
    }

    // The web browser asks permission on getCurrentPosition; asking separately
    // would read the location twice and is not supported by all browsers.
    if (!kIsWeb) {
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.deniedForever) {
        throw LocationDeniedException(
          'Permite la ubicación en los ajustes del dispositivo para centrarte.',
        );
      }
      if (permission != LocationPermission.whileInUse &&
          permission != LocationPermission.always) {
        throw LocationDeniedException(
          'Sin permiso de ubicación puedes seguir usando el mapa manualmente.',
        );
      }
    }

    try {
      return await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.medium,
          timeLimit: _deadline,
        ),
      ).timeout(_deadline);
    } on PermissionDeniedException {
      throw LocationDeniedException(
        kIsWeb
            ? 'Permite la ubicación en los ajustes del navegador para centrarte.'
            : 'Permite la ubicación en los ajustes del dispositivo para centrarte.',
      );
    } on TimeoutException {
      throw LocationDeniedException(
        'No llegó la ubicación. Puedes mover el mapa manualmente.',
      );
    }
  }
}
