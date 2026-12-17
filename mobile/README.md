# Cliente Flutter

Objetivos actuales: **iPhone y web**. El cliente llama a la API del repositorio,
que se ejecuta por separado. El OCR de tickets se hace en el backend, no en el
navegador ni en el iPhone.

## Web local

Arranca primero el [backend](../backend/README.md) en el puerto 3000. Luego, en
este directorio y con un Flutter compatible con `pubspec.yaml`:

```bash
flutter pub get
flutter run -d chrome
```

## iPhone

La compilación para iOS necesita macOS y Xcode. En el simulador, `localhost`
apunta al Mac. En un iPhone físico apunta al propio teléfono: falta conectar
el cliente a una URL accesible desde el dispositivo y probar allí la app.

La subida de tickets y la revisión son las mismas pantallas en ambas
plataformas. Usa imágenes de prueba sin datos personales.
