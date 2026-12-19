# Supermarket Price App

App de comparación de precios de supermercados a partir de tickets. El cliente
Flutter está orientado a **iPhone y web**. La API usa Express, PostgreSQL y JWT.

## Qué hay implementado

- Registro e inicio de sesión, catálogo, buscador y mapa de supermercados.
- Listas de la compra con comparación de precios registrados por sucursal.
  Un importe ausente no significa que falte stock.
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

## Verificar con datos ficticios

`node --test` desde `backend` ejecuta las pruebas. Por defecto puede omitir
pruebas de integración. Para incluirlas, prepara dos bases locales desechables
en UTF-8, sin importar datos reales:

- Una de pruebas con `pg_trgm` y `unaccent`. Usa su URL para
  `RECEIPT_PHOTO_TEST_DB` y `MADRID_IMPORT_TEST_DB`. Las pruebas correspondientes
  crean tablas temporales durante sus conexiones.
- Una segunda base **vacía**, con nombre `receipt_smoke_*`, separada de la
  anterior. Usa su URL en `RECEIPT_FLOW_SMOKE_DB`. El ensayo HTTP aplica las
  migraciones, crea una cuenta y un ticket ficticios y comprueba el OCR y la
  confirmación; no reutilices esa base para la siguiente ejecución.

Comprueba la codificación del servidor en cada una de esas bases locales:

```sql
SHOW server_encoding;
```

Debe responder `UTF8`. Si responde `SQL_ASCII`, crea bases de pruebas nuevas en
UTF-8. No basta con cambiar la codificación del cliente: PostgreSQL cuenta de
forma distinta los caracteres con tilde o `ñ` en los campos de texto con límite.

Con esas variables configuradas, el modelo español local y `pdfinfo`,
`pdftotext` y `pdftoppm` (Poppler) disponibles:

```bash
# Desde backend/
RECEIPT_OCR_SMOKE=1 node --test
```

`flutter test` desde `mobile` comprueba el cliente sin abrir un navegador ni un
iPhone. Para probar la versión web de producción en local, usa orígenes HTTPS
separados con certificados que Chrome acepte. El cliente recibe el origen de
la API en `API_ORIGIN`, y la API recibe el de la web en `CORS_ALLOWED_ORIGINS`,
sin rutas. No desactives la comprobación de certificados. Con una cuenta y
un recibo ficticios, comprueba «Mis tickets», subida, reapertura de la foto
privada, OCR y confirmación de un precio en la sucursal elegida. Un resultado
de Chrome no sustituye [las pruebas físicas de iPhone](docs/PRUEBA_IPHONE.md)
ni verifica Safari.

## Dónde seguir

- [API, base de datos y OCR](backend/README.md)
- [Cliente Flutter](mobile/README.md)
- [Estado y próximos pasos](docs/ESTADO.md)

## Licencia

Todos los derechos reservados.
