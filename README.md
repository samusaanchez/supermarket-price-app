# Supermarket Price App

App de comparación de precios de supermercados a partir de tickets. El cliente
Flutter está orientado a **iPhone y web**. La API usa Express, PostgreSQL y JWT.

## Qué hay implementado

- Registro e inicio de sesión, catálogo, buscador y mapa de supermercados.
- Listas de la compra con comparación de precios y disponibilidad por tienda.
- Subida de tickets y OCR en español en el servidor con Tesseract.js. El OCR
  propone líneas: el usuario revisa y confirma antes de actualizar precios.
- Fotos de productos, votos y reclamaciones. El catálogo puede consultar
  Open Food Facts por código de barras y usar sus imágenes.

El código está en desarrollo. No hay despliegue configurado en el repositorio.
**Usa tickets sintéticos para las pruebas.** La privacidad de las imágenes de
tickets debe verificarse antes de abrir la aplicación a usuarios.

## Ejecutar en local

Necesitas Node.js 22 o posterior, PostgreSQL 14+ (con `pg_trgm` y `unaccent`) y Flutter con
Dart 3.12.2 o una versión 3.x compatible con `mobile/pubspec.yaml`.

```bash
cd backend
npm ci
cp .env.example .env
# Configura DATABASE_URL y un JWT_SECRET aleatorio. No subas .env.
npm run migrate
npm start
```

La API responde en `http://localhost:3000/api/v1`. En otra terminal:

```bash
cd mobile
flutter pub get
flutter run -d chrome
```

El iPhone físico no puede usar el `localhost` del ordenador. Configúralo con
`API_ORIGIN` cuando haya una API HTTPS accesible, y prueba en el dispositivo.
Consulta las instrucciones del [cliente Flutter](mobile/README.md).

## Dónde seguir

- [API, base de datos y OCR](backend/README.md)
- [Cliente Flutter](mobile/README.md)
- [Estado y próximos pasos](docs/ESTADO.md)

## Licencia

Todos los derechos reservados.
