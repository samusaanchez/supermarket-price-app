import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:mobile/services/location_service.dart';

class FakeLocation extends GeolocatorPlatform {
  bool enabled = true;
  LocationPermission initial = LocationPermission.denied;
  LocationPermission answer = LocationPermission.denied;
  int prompts = 0;
  int positions = 0;

  @override
  Future<bool> isLocationServiceEnabled() async => enabled;

  @override
  Future<LocationPermission> checkPermission() async => initial;

  @override
  Future<LocationPermission> requestPermission() async {
    prompts++;
    return answer;
  }

  @override
  Future<Position> getCurrentPosition({
    LocationSettings? locationSettings,
  }) async {
    positions++;
    expect(locationSettings?.accuracy, LocationAccuracy.medium);
    expect(locationSettings?.timeLimit, const Duration(seconds: 12));
    return Position(
      longitude: -3.7,
      latitude: 40.41,
      timestamp: DateTime.utc(2026, 12, 17),
      accuracy: 30,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 0,
      speedAccuracy: 0,
    );
  }
}

void main() {
  late FakeLocation platform;
  setUp(() {
    final previous = GeolocatorPlatform.instance;
    platform = FakeLocation();
    GeolocatorPlatform.instance = platform;
    addTearDown(() => GeolocatorPlatform.instance = previous);
  });

  test(
    'an explicit foreground request uses the granted position once',
    () async {
      platform.answer = LocationPermission.whileInUse;
      final position = await LocationService().current();
      expect(position.latitude, 40.41);
      expect(platform.prompts, 1);
      expect(platform.positions, 1);
    },
  );

  test('a denial never reads the position', () async {
    await expectLater(
      LocationService().current(),
      throwsA(isA<LocationDeniedException>()),
    );
    expect(platform.prompts, 1);
    expect(platform.positions, 0);
  });

  test(
    'a system block or disabled service does not prompt or read the position',
    () async {
      platform.initial = LocationPermission.deniedForever;
      await expectLater(
        LocationService().current(),
        throwsA(isA<LocationDeniedException>()),
      );
      platform.enabled = false;
      await expectLater(
        LocationService().current(),
        throwsA(isA<LocationDeniedException>()),
      );
      expect(platform.prompts, 0);
      expect(platform.positions, 0);
    },
  );
}
