# Backend

API de la app del supermercado: Express, PostgreSQL y JWT. La interfaz HTTP
usa el prefijo `/api/v1` y devuelve JSON, salvo las imágenes y las cargas
multipart.

## Puesta en marcha

Usa Node.js 22 o posterior y `npm ci` en la plataforma que ejecutará la API.

```bash
npm ci
cp .env.example .env
# Rellena DATABASE_URL y JWT_SECRET en .env (nunca lo subas a GitHub).
npm run migrate
npm start
curl http://localhost:3000/api/v1/ping
```

Las migraciones requieren acceso a la base de datos PostgreSQL y a las
extensiones `pg_trgm` y `unaccent`. En una base nueva, ejecuta una vez
`CREATE EXTENSION IF NOT EXISTS pg_trgm;` y
`CREATE EXTENSION IF NOT EXISTS unaccent;` antes de migrar. Los datos iniciales
son de demostración, no precios vigentes. Para generar un secreto aleatorio local
puedes usar `openssl rand -hex 32`. Los tokens de acceso y de renovación tienen
plazos separados, configurables en `.env`. Registro e inicio de sesión comparten
un límite temporal por IP y por proceso; la renovación tiene su propio límite.
Los tokens no se guardan en caché. En un despliegue con proxy o varios procesos,
configura de forma explícita la IP de origen y el límite compartido en el proxy;
la app no da por válidas las cabeceras de proxy por defecto.

## Acceso desde la web

En desarrollo, Chrome local puede llamar a la API desde `localhost`,
`127.0.0.1` o `[::1]`, en el puerto que asigne Flutter. Fuera de desarrollo,
la API no concede acceso CORS por defecto. Si se publica el cliente web por
separado, pon sus orígenes HTTPS exactos en `CORS_ALLOWED_ORIGINS`, separados por
comas (sin ruta; es el origen de la **web**, no el de la API). No se permiten
cookies entre orígenes. El iPhone nativo y otros clientes sin `Origin` siguen
usando la API normalmente; CORS no sustituye la autenticación.

## Tickets y precios

1. `POST /tickets` guarda una sola imagen del campo multipart `foto`, hasta
   10 MB, después de comprobar que la cabecera coincide con su tipo declarado.
   Requiere sesión. Validar la cabecera no garantiza que el OCR pueda leerla.
2. `POST /tickets/:id/ocr` comprueba el propietario y usa Tesseract.js en español
   para proponer líneas y datos de cabecera. Carga `spa.traineddata` desde
   `backend/` o desde el directorio absoluto opcional `OCR_LANG_DIR`. No descarga
   el modelo durante la lectura. Si no está disponible, devuelve `503` y la
   edición manual sigue funcionando.
   Se procesa un ticket por proceso a la vez, sin cola. Si está ocupado, la API
   devuelve `503` con `Retry-After`. Una cuenta puede iniciar seis lecturas
   por minuto por proceso. Al superar ese límite, recibe `429` con
   `Retry-After`. Un rechazo por falta de capacidad no consume intentos.
   Si una lectura supera 60 segundos, se
   termina su proceso de lectura y se devuelve `504`. La revisión manual
   sigue disponible. Para OCR, usa JPEG o PNG: ambos pasaron con el ticket
   sintético. Guardar un HEIC no implica poder leerlo; el HEIC sintético no fue
   decodificado por Tesseract. Falta probar el flujo en un iPhone físico.
   La respuesta incluye avisos `revision.dudas` (índice del
   candidato, desde cero) y `revision.omitidas` (número de línea de texto, desde
   uno). No modifica los importes ni copia el texto omitido. La pantalla actual
   aún no usa estos avisos para pedir revisión.
3. `POST /tickets/emparejar` busca los productos del catálogo que encajan.
4. `POST /tickets/:id/confirmar` escribe los precios después de la revisión.
   Exige una sucursal activa y al menos un producto confirmado. La fecha de
   compra, si se conoce, queda en el ticket; la fecha actual del precio todavía
   es la de la aportación, no la de compra.

`GET /tickets/:id/foto` devuelve los bytes solo al propietario con sesión.
Los tickets nuevos se guardan fuera de `uploads`; los antiguos conservan sus
archivos y pasan por la misma comprobación. `/uploads` solo sirve fotos
registradas en el catálogo que no estén asociadas a un ticket.

Arranca el cliente y el backend de la misma versión. No publiques las carpetas
`backend/uploads` ni `backend/private-ticket-uploads` desde un proxy o CDN: la
API comprueba los permisos. Si alguna versión anterior estuvo expuesta, revisa
sus cachés antes de usar datos reales.

## Pruebas

Desde `backend`, ejecuta `node --test`. Para incluir la prueba de privacidad,
configura `RECEIPT_PHOTO_TEST_DB` con la URL de un PostgreSQL local de pruebas.
La prueba crea tablas temporales en una sola conexión y usa archivos sintéticos.
Para comprobarlo en la app, abre «Mis tickets» y el detalle de un ticket con una
foto sintética. La foto debe verse sin cambiar el diseño de la pantalla.

Las pruebas de extracción desde texto sintético se ejecutan con `node --test`.
Usa `RECEIPT_OCR_SMOKE=1` para probar también Tesseract con una imagen ficticia;
con el modelo local incluido en el repositorio. El OCR propone
líneas y el ticket debe seguir pendiente hasta la revisión y confirmación.

### Ciclo completo con un ticket sintético

Crea una base PostgreSQL local **vacía y desechable** cuyo nombre empiece por
`receipt_smoke_`. Usa una cuenta local que pueda activar `pg_trgm` y `unaccent`.
Desde `backend`, con el archivo local `spa.traineddata` disponible, apunta a
esa base y ejecuta:

```bash
RECEIPT_FLOW_SMOKE_DB=postgresql://usuario@127.0.0.1:5432/receipt_smoke_local \
  node --test test/receiptFlowSmoke.test.js
```

La prueba se salta por defecto, rechaza bases que no estén vacías y no elimina
bases. Ejecuta las migraciones y comprueba por HTTP registro, subida privada,
OCR y confirmación del precio para una única sucursal. Usa una base vacía nueva
en cada ejecución. No uses una copia con datos de usuarios.

Open Food Facts se consulta por código de barras. No interviene en el OCR.


## Fotos de catálogo

`POST /api/v1/fotos` recibe una foto fija JPEG, PNG o WebP de hasta 10 MiB y
25 megapíxeles. La API corrige la orientación visible y guarda un JPEG de hasta
1.600 píxeles por lado, sin conservar los metadatos del archivo de entrada.
Solo se sirve la copia derivada con la referencia de catálogo; el original de
la subida no se escribe a disco. Esto no elimina nada visible en la foto.
La lista autenticada devuelve `es_mia` para la sesión que consulta, no el
identificador de la cuenta que aportó la foto. Las listas de compra y las
consultas autenticadas de fotos usan `Cache-Control: no-store`.

El cambio cubre subidas nuevas. No revisa ni vuelve a codificar fotos antiguas,
no cambia las imágenes externas y no cambia las reglas de fotos privadas de
los tickets. Si el selector entrega un formato no compatible, elige o exporta
un JPEG o PNG. La prueba usa una imagen sintética con metadatos de ejemplo;
queda pendiente comprobar qué archivo entrega un iPhone físico.

```bash
node --test test/catalogImages.test.js
# RECEIPT_PHOTO_TEST_DB habilita también la prueba HTTP con PostgreSQL.
```

## Altas manuales y coordenadas del mapa

Los identificadores de ficha son enteros positivos. Al añadir una tienda
manualmente, la API exige latitud y longitud explícitas y dentro de rango.
El cero solo cuenta si se envía como número o texto decimal; no se deduce de
un campo vacío. Las respuestas del mapa no se guardan en caché. La validación
no confirma que el comercio exista ni cambia el estado de las altas manuales.
El histórico de Madrid sigue siendo una herramienta aparte de revisión.

## Búsqueda por sucursal

`GET /api/v1/productos/buscar` requiere autenticación y un único texto `q`
de 2 a 200 caracteres tras retirar espacios al principio y al final.
Sin `supermercado_id` la búsqueda es general y no asigna un precio de sucursal.
Con un identificador válido solo devuelve productos con precio registrado en
esa sucursal. Un identificador inválido da 400, no amplía la búsqueda.

## Consulta por código de barras

El [servicio de Open Food Facts][off-detalle] propone datos de catálogo, no
precios ni existencias. El código devuelto debe corresponder al solicitado;
se permiten los ceros iniciales que admite su [normalización][off-codigos].
Si el código no consta, la API devuelve 404. Un registro sin nombre utilizable
recibe un aviso distinto, y un fallo del proveedor devuelve 502. Una marca, un
tamaño o una foto que falten no se inventan.

[off-detalle]: https://openfoodfacts.github.io/documentation/docs/Product-Opener/v2/products/get-product-by-code/
[off-codigos]: https://openfoodfacts.github.io/openfoodfacts-server/api/ref-barcode-normalization/
