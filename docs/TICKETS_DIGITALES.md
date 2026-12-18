# Tickets digitales y catálogo por sucursal

## Qué se puede obtener hoy

| Fuente | Acceso que consta en su documentación | ¿El código impreso da el desglose? |
| --- | --- | --- |
| Mercadona | [Correo o plataforma tras activar el servicio][mercadona]. El [portal de clientes][mercfact] permite solicitar facturas después de registrarse y aportar datos de la compra. | No se ha encontrado un acceso público documentado desde el código del papel. |
| Dia | [«Mi cuenta» en la app o en su web][dia], para compras físicas y online. | No se ha encontrado un enlace público documentado que devuelva los artículos. |
| Carrefour | [Papel Zero en Mi Carrefour][carrefour], dentro de Mi cuenta. La [app][carapp] también anuncia un QR para identificarse y pagar en caja. | El QR de pago no es una vía documentada para obtener el desglose de un ticket. |
| AEAT | [QR fiscal para cotejo o remisión][aeat], según el sistema de facturación. | Contiene NIF del emisor, serie/número, fecha e importe total, no las líneas de compra. Véase el [art. 21 de la Orden HAC/1177/2024][qrboe]. |

La [factura simplificada][boe] identifica el tipo de bienes, pero no garantiza
la marca, el GTIN ni un identificador de sucursal. Una factura ordinaria describe
las operaciones e incluye el precio unitario sin impuesto; tampoco garantiza
el GTIN. Un código de barras impreso en el ticket puede identificar el documento,
no necesariamente un producto. No se ha verificado una API pública de descarga
para estos retailers, ni autorización para automatizar las sesiones privadas.

## Orden de trabajo propuesto

1. Si la persona ya tiene el PDF o el documento digital, estudiar una importación
   del archivo que decide aportar. Mantener el original privado y separar el
   texto, el importe y los identificadores que realmente constan en él.
2. Para fotos, clasificar los códigos sin abrirlos ni registrar los secretos que
   puedan contener. Solo plantear una descarga si existe una vía del comercio
   documentada y permitida para ese uso. No usar enlaces desconocidos ni
   automatizar accesos a cuentas personales de los comercios.
3. Si falta una fuente digital verificable, usar OCR. El texto reconocido es
   una pista, no un precio confirmado ni una identificación inequívoca.

## Cómo crece el catálogo de una tienda

Una línea confirmada añade una observación para `(sucursal, producto)` con la
fecha, procedencia y confianza de entonces. Un ticket acreditado, una
observación de [Open Prices][openprices] y un aviso de usuario no tienen el
mismo grado de prueba. Mantener sus referencias y tipos separados, sin publicar
la foto original ni los datos de pago. El catálogo muestra lo observado y su
fecha; un producto sin observaciones no está necesariamente agotado.

Para una línea ambigua, priorizar los productos ya observados en esa sucursal.
Guardar cada equivalencia confirmada para sugerirla la próxima vez. El diseño
futuro de elección es deslizar entre candidatos, con opción de saltar o escanear
el GTIN del envase para buscarlo en [Open Food Facts][off]. Las pantallas
actuales no cambian por esta propuesta. Todavía no se ha implementado ni el
selector ni la importación de tickets digitales.

[mercadona]: https://privacyapps.mercadona.com/CondicionesTicketDigital.pdf
[mercfact]: https://www.portalcliente.mercadona.es/pclie/web/op.htm?fwk.locale=es_ES&operation=pclie.flow.inicio
[dia]: https://diacorporate.com/ticket-papel-cero-el-compromiso-dia-con-el-medioambiente/
[carrefour]: https://www.carrefour.es/clubcarrefour/app-mi-carrefour/papel-cero/
[carapp]: https://www.carrefour.es/clubcarrefour/app-mi-carrefour/
[aeat]: https://sede.agenciatributaria.gob.es/Sede/iva/sistemas-informaticos-facturacion-verifactu/informacion-tecnica/caracteristicas-qr-especificaciones-servicio-cotejo-factura.html
[qrboe]: https://www.boe.es/buscar/pdf/2024/BOE-A-2024-22138-consolidado.pdf
[boe]: https://www.boe.es/buscar/pdf/2012/BOE-A-2012-14696-consolidado.pdf
[openprices]: https://prices.openfoodfacts.org/about
[off]: https://world.openfoodfacts.org/data

## Prototipo local de PDF

Desde `backend`, con `pdfinfo` y `pdftotext` de Poppler instalados:

```bash
node scripts/previewDigitalReceipt.js test/ticket-digital-synthetic.pdf
node --test test/digitalReceipt.test.js
```

Acepta un PDF local de hasta 5 MiB y cinco páginas. Devuelve solo un resumen por
defecto; `--include-draft` muestra los artículos sugeridos para revisión. No
sube ni copia el archivo, no abre enlaces ni guarda precios. Un PDF sin texto
pasa al flujo alternativo de OCR. Solo se ha probado con documentos sintéticos:
no se supone que los formatos de cada cadena sean iguales. Aún no es una opción
de subida en la app. No añadas PDFs reales a Git ni pegues su borrador en logs.


## Medición sintética del OCR de fotos

Desde `backend`, con ImageMagick 7 (`magick`) disponible:

```bash
node scripts/benchmarkReceiptOcr.js
```

Sin argumentos, la prueba lee `test/ticket-synthetic.png`. Crea variantes temporales,
mide importes exactos, importes incorrectos, líneas omitidas y sugerencias
extra, y borra las imágenes temporales. No usa tickets personales ni guarda
resultados en la base de datos. Un nombre transformado por el OCR cuenta como
sugerencia extra y como línea esperada omitida; no se asigna por semejanza.

Medición local del 17/12/2026 con dos productos esperados por variante: PNG,
JPEG comprimido, contraste bajo y giro de 7° con contraste bajo dieron 2/2. La
variante de giro de 4° dio 1/2: el OCR perdió el separador decimal del arroz y
el parser no lo publicó como un importe. Una segunda pasada experimental
tras enderezar esa misma imagen recuperó 2/2. No hubo importes incorrectos
en las sugerencias aceptadas por el parser en esta muestra. Es un solo
recibo inventado, no una medida de éxito en campo. No se añadió ese
preprocesado al flujo de la app ni se verificó en un iPhone físico.

Para el recibo ficticio con precios de referencia, usa:

```bash
node scripts/benchmarkReceiptOcr.js --referencias
```

Ese modo solo abre `test/ticket-rates-synthetic.png` y añade el contador
`precios_referencia_propuestos` para los importes de referencia conocidos de
ese recibo. El contador puede coincidir con una sugerencia extra o con un
importe incorrecto. El 17/12/2026 recuperó los dos importes impresos en
cuatro variantes (original, giro de 4°, giro de 7° con contraste bajo y giro
enderezado), con cero referencias propuestas. Son variantes de una sola
imagen ficticia. Ningún modo acepta rutas de recibos ni guarda datos en la app.

### JPEG reducido (dos recibos ficticios)

```bash
node scripts/benchmarkReceiptOcr.js --reducidas
```

Compara cada PNG original con copias a 70 %, 50 %, 35 % y 25 % de su tamaño,
con calidad JPEG 55. En una ejecución local del 18/12/2026 se recuperaron los
dos importes por recibo del original al 35 %. Al 25 %, ninguno de los dos
recibos produjo líneas de producto. No hubo importes incorrectos ni se
propusieron precios de referencia en estas dos imágenes de prueba. No es un
umbral mínimo para fotos reales y no cambia la compresión, el OCR ni el guardado
en la app. El modo usa solo las dos imágenes incluidas, no acepta rutas de
usuario y borra los derivados temporales.

### Orientación EXIF (dos recibos ficticios)

```bash
node scripts/benchmarkReceiptOcr.js --orientacion
```

Compara los PNG originales con un JPEG cuyos píxeles están de lado, el mismo
JPEG con una etiqueta EXIF de orientación 6 y un PNG que Sharp ha reorientado
usando esa etiqueta. Añadir la etiqueta no vuelve a comprimir el JPEG.
En la ejecución local del 19/12/2026, el OCR recuperó los dos importes de cada
original y de cada PNG reorientado. Ninguna de las copias guardadas de lado
produjo líneas de producto, con o sin etiqueta. El resultado se limita a estas
imágenes y al motor probado. No prueba la cámara, Safari, HEIC ni el OCR en
producción. No cambia la subida ni las imágenes guardadas en la app.

El modo usa solo los dos ejemplos incluidos, no acepta rutas y elimina los
archivos temporales. Usa Sharp y el modelo local de español; no requiere
ImageMagick para estas variantes.

## Precios de referencia en el OCR

El OCR no propone como precio de compra un importe marcado solo como precio
por kilo, litro o unidad. Si una línea también tiene un importe final
separado, se conserva el importe leído y la API marca la duda. Un posible
separador decimal ilegible se registra como omisión en el diagnóstico;
no se adivina el valor ni se recalcula a partir de pesos o descuentos.
Las pruebas usan textos inventados: no certifican el formato de una cadena.
La pantalla de revisión no muestra todavía todos estos motivos diagnósticos.

## PDFs escaneados sin capa de texto

El comando normal sigue sin hacer OCR. Para un PDF que ya tienes guardado y
no contiene texto extraíble, puedes pedir la comprobación local explícitamente:

```bash
cd backend
node scripts/previewDigitalReceipt.js archivo.pdf --scan-ocr
```

Requiere Poppler (`pdftoppm`), Tesseract.js y el modelo local `spa.traineddata`.
La opción admite hasta dos páginas escaneadas, 1.600 píxeles de lado y 4 MiB de
salida rasterizada por página. Cada etapa se limita por tiempo. Las páginas
se pasan en memoria, sin escribir imágenes auxiliares, abrir enlaces ni guardar
nada en la base. Muestra solo el número de sugerencias; no se combina con
`--include-draft`. Si el PDF ya tiene texto, se mantiene el camino normal. Un
escaneo fuera de límites o un OCR no disponible sigue requiriendo revisión
manual. La prueba automática usa un PDF de una página que contiene solamente
la imagen del recibo ficticio. No hay integración en pantallas ni validación con
PDFs reales.

**Límite de la capa de texto.** Si se puede extraer texto, `--scan-ocr` no
compara ese texto con lo que se ve en la página. En una prueba ficticia, la
capa repetía la leche y omitía el arroz. Un OCR independiente de la página
visible leyó ambos artículos, pero los dos métodos contaron dos sugerencias.
Un recuento igual no confirma que coincidan los artículos ni los importes.
Revisa cada sugerencia contra el PDF visible. Si discrepan o el importe no
se lee, no lo des por válido ni lo reconstruyas a partir del total.
