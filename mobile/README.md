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
Una vez que exista una API accesible por HTTPS, pasa su origen como parámetro de
compilación (sin `/api/v1`, sin credenciales):

```bash
flutter run -d <id-del-iphone> --dart-define=API_ORIGIN=https://api.example.invalid
```

Sustituye la dirección de ejemplo por tu API. El mismo parámetro funciona para
web. Una compilación de producción exige ese origen HTTPS y no usa `localhost`
por defecto. En desarrollo, HTTP explícito solo se admite en loopback.
Este repositorio no aprovisiona ni aloja la API.

La subida de tickets y la revisión son las mismas pantallas en ambas
plataformas. Usa imágenes de prueba sin datos personales.

Para iniciar la carga de una foto, las fichas aceptan la ruta de catálogo de
la API configurada o la del
[servidor de imágenes de Open Food Facts][off-images] por HTTPS. Para una URL
fuera de esas dos fuentes, se mantiene la imagen de sustitución. El cliente no
añade el token de la API a las peticiones de imágenes del catálogo.

[off-images]: https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/how-to-download-images/
