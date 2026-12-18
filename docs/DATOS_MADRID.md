# Datos de supermercados de Madrid

El primer paso es preparar sucursales para revisión, no añadirlas de forma
masiva ni prometer inventario en directo. Este piloto usa el municipio de
Madrid, no el conjunto de la Comunidad.

## Repetir la preparación

Descarga el [CSV de Actividades del Ayuntamiento de Madrid][actividades].
Desde la raíz del repositorio, con Python 3.10 o posterior:

```bash
python3 scripts/preview_madrid_stores.py actividades.csv
python3 -m pip install -r scripts/requirements-madrid.txt
python3 scripts/prepare_madrid_import.py actividades.csv
python3 -m unittest discover -s scripts -p 'test_*.py'
```

Usa `--include-candidates` para incluir las filas en el JSON. Opcionalmente,
`--existing tiendas-locales.json` compara contra una exportación local con
campos `id`, `cadena`, `lat` y `lng`. Los posibles duplicados no se fusionan.
Ninguno de los dos scripts se conecta a PostgreSQL ni modifica datos. No subas
las exportaciones ni el CSV completo al repositorio.

La conversión usa [el sistema de coordenadas del Geoportal][crs]: EPSG:25830
(UTM en metros) a EPSG:4326 (latitud y longitud). El filtro de extensión del mapa
es una comprobación básica, no una prueba de pertenencia al municipio.

La dirección de la previsualización viene de los campos de **edificio**; las
coordenadas del local aproximan la entrada de los locales con acceso directo
por la calle. Si el portal de acceso figura en otra calle, esos dos campos no
son una confirmación de la misma entrada. El piloto deja los locales agrupados
y los asociados fuera de los candidatos independientes, incluso si aparece un
punto en su fila. Véase la [estructura municipal del censo][bm-esquema-censo].

## Comparar dos cargas del censo

Guarda localmente dos salidas de `prepare_madrid_import.py --include-candidates`,
cada una con una única fecha censal. Desde la raíz del repositorio:

```bash
node backend/scripts/compareMadridSnapshots.js anterior.json nueva.json
```

El informe compara por `id_local`, comprueba ambos CRS y exige que los conteos
por cadena y el total cuadren con las filas. Señala una cadena ausente o una
caída total de al menos el 20 % cuando la primera carga tiene 10 o más locales.
Son alertas de revisión, no una prueba de que una descarga esté completa ni de
que haya cerrado una tienda. Revisa el alcance, los filtros y la descarga antes
de interpretar ausencias. Los cambios de cadena, dirección o posición de más
de 15 metros también quedan para revisión. Solo devuelve conteos por defecto;
`--include-details` añade IDs y motivos, sin direcciones ni coordenadas. No
consulta la red ni modifica la base.

**Qué fecha se está comparando.** Anota el recurso descargado, el día de
consulta y `fx_carga` por separado. Usa `fx_carga` para identificar la carga,
no como fecha de visita, apertura o cierre de cada local. La [descripción
municipal de la extracción][bm-esquema-censo] dice que cada corte recoge la
última situación registrada. También advierte que no dispone de un
procedimiento que informe de cuándo cesa una actividad y el local cierra sin
que aparezca otra. Dos cargas coincidentes no demuestran actividad continua.
No encontrar el local en la web comercial tampoco demuestra un cierre.

**Ensayo con dos cargas oficiales (17/12/2026).** El [histórico de noviembre
2026, sección Actividades][actividades-nov26], contiene `fx_carga = 09/12/2026`;
no es la fecha del mes mostrado en el menú. El [CSV vigente descargado para
el piloto][actividades] contiene `fx_carga = 16/12/2026`. Los CSV tenían las
mismas columnas y una sola fecha de carga por archivo. Con el mismo filtro de
actividad, situación, acceso, rótulo y coordenadas, salieron **534 candidatos
en cada carga**, los 534 sin cambios en los campos que revisa el comparador.
Eso no prueba que todos los locales sigan abiertos ni que los CSV estén
completos. No se guardaron los CSV ni sus filas en el repositorio ni se importó
nada a la base. El histórico no se admite en el importador.

Para repetir la comparación con copias locales de esas dos cargas:

```bash
python3 scripts/prepare_madrid_import.py noviembre-2026.csv --snapshot historico-2026-11 --include-candidates > anterior.json
python3 scripts/prepare_madrid_import.py diciembre-2026.csv --include-candidates > nueva.json
node backend/scripts/compareMadridSnapshots.js anterior.json nueva.json
```

[actividades-nov26]: https://datos.madrid.es/dataset/209548-0-censo-locales-historico/resource/209548-881-censo-locales-historico

### Comprobar el contorno municipal

En una comprobación de solo lectura el 17/12/2026, cruzamos los puntos UTM de
cada carga con el [polígono oficial del término municipal][madrid-contorno],
usando el [fichero SHP][madrid-contorno-shp] en `EPSG:25830`. El Geoportal
fecha estos datos el 31/08/2026. Los **534 puntos** de cada carga quedaron
estrictamente dentro: ninguno en el borde ni fuera. En cada carga hay un
punto a menos de 50 m del borde (el más próximo, a 11,8 m). Esa distancia
se refiere a la coordenada censal, no a la puerta del comercio.

Es un control de estas dos muestras, no una validación automática del
importador, una prueba de cobertura ni evidencia de que un local siga
abierto. No se incorporó el polígono ni se actualizaron tiendas. Las copias
locales se pueden contrastar en un SIG con ambas capas en `EPSG:25830` y
clasificando por separado interior, borde y exterior.

[madrid-contorno]: https://geoportal.madrid.es/IDEAM_WBGEOPORTAL/dataset.iam?id=63dc1627-762b-11e9-861d-ecb1d753f6e8
[madrid-contorno-shp]: https://geoportal.madrid.es/fsdescargas/IDEAM_WBGEOPORTAL/LIMITES_ADMINISTRATIVOS/Termino_Municipal/Termino_Municipal.zip

## Registrar una revisión sin decidir altas

Anota el `id_local`, la **fecha de revisión**, el resultado (`corroborado`,
`ambiguo` o `pendiente`), la referencia oficial consultada y un motivo corto.
La fecha de revisión no sustituye la fecha censal. No copies domicilios ni
coordenadas al informe de revisión. Corroborar una referencia no significa que
la sucursal esté dada de alta en la app ni que tenga precios disponibles.

- `corroborado`: la ficha oficial identifica la misma sede sin contradicción.
- `ambiguo`: hay dos accesos, números o intervalos plausibles y falta comprobar
  si corresponden al mismo local. Un solape de números no basta para corroborar.
- `pendiente`: falta una referencia oficial suficiente o el dato básico para
  cotejarlo. Conserva la fila como pendiente, sin elegir ni fusionar registros.

Ejemplos ficticios: `000001`, `2026-12-17`, `ambiguo`, ficha ficticia `A-01`,
`esquina_sin_equivalencia`; `000002`, `2026-12-17`, `pendiente`, sin ficha,
`numero_no_comprobado`. Cuando exista una ficha oficial, registra su URL o un
identificador verificable, sin datos de acceso o parámetros privados.

## Primera pasada

Carga municipal del 16/12/2026: 534 candidatos de 9 cadenas con coordenadas
convertidas. Doce locales forman seis pares a revisar en la misma cadena. En
la muestra de direcciones, el [localizador de Dia][dia] coincide con Cavanilles
47, Ferrocarril 30 y Jaime el Conquistador 30. El [de Lidl][lidl] coincide con
Áncora 3, Soria 2 y Tirso de Molina 16, pero en Tirso de Molina el censo devuelve
más de un registro. En Paseo de la Esperanza, el censo y [Alcampo][alcampo]
indican números diferentes (45 y 51); requiere revisión. Estos cruces no
acreditan la vigencia de las demás filas.

Antes de importar: confirmar los conflictos y una muestra por cadena; asignar
un identificador de origen único (`id_local` del Ayuntamiento), separado de la
clave de la app; y ensayar dos importaciones en una BD de pruebas para confirmar
que la segunda no añade duplicados ni sobrescribe aportes de usuarios.

Atribución: Ayuntamiento de Madrid, Censo de locales y actividades
(transformado), [CC BY 4.0][cc]. Las fuentes que se usen para comprobar una
dirección no se incorporan por defecto al conjunto de datos.

## Productos, precios y evidencias

[Open Food Facts][off] identifica el producto (por ejemplo, por código de
barras). Una ficha no indica en qué tiendas se vende. [Open Prices][prices]
aporta observaciones de precio fechadas. Un ticket confirmado puede aportar
una observación por sucursal, sin publicar la foto original. Un dato ausente no
significa sin stock. Los precios se conservan por sucursal, con fecha y la
confianza disponible cuando se confirmó el dato; no se propagan por cadena.

[actividades]: https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales
[crs]: https://geoportal.madrid.es/IDEAM_WBGEOPORTAL/dataset.iam?id=aea6e94a-eb4c-11ee-95fd-c8e265887098
[cc]: https://creativecommons.org/licenses/by/4.0/
[dia]: https://www.dia.es/tiendas/buscador-tiendas/madrid/madrid
[lidl]: https://www.lidl.es/s/es-ES/tiendas/madrid/
[alcampo]: https://www.compraonline.alcampo.es/content/sup_639_8429674233503416421
[off]: https://world.openfoodfacts.org/data
[prices]: https://prices.openfoodfacts.org/about

## Revisión de los seis pares y el caso Alcampo

| Censo | Comprobación exterior | Decisión del piloto |
| --- | --- | --- |
| Lidl, Tirso de Molina 16 (dos IDs) | [Una ficha oficial en el 16][lidl-tirso]. | Un solo local anunciado; no elegir un ID por orden. |
| Ahorramas, José del Hierro 55 y 57 | [Una ficha oficial para el 55–57][ah-hierro]. | Una ficha comercial para dos portales; ambos registros censales quedan pendientes de correspondencia. |
| Carrefour, Conde de Peñalver 15 y 17 | [La ficha de Carrefour Market sitúa el local en el 15][car-penalver]. | El 15 tiene respaldo; no cargar el 17 como segundo local. |
| Ahorramas, Víctor Manuel III 9 y 11 A | [Ahorramas publica el 11][ah-victor]. | El 11 y el 11 A son portales distintos; ambos registros censales quedan pendientes de correspondencia. |
| Mercadona, Pintor Juan Gris 3 y San Germán 6 | [Mercadona indica el 3][merc-gris]; [Alimarket describe la esquina con San Germán 6][ali-gris]. | No duplicar esa esquina. |
| Dia, Oña 119 y 123 | [Dia publica el 123][dia-ona]. | El 123 tiene respaldo comercial; el 119 sigue pendiente y no se trata como una baja. |
| Alcampo, Paseo de la Esperanza 45 | La [ficha oficial de Alcampo][alcampo] indica 51. | Mantener fuera hasta comprobar el acceso y la correspondencia; no sustituir números a ciegas. |

**Lidl, Plaza de Tirso de Molina 16, contraste del 17/12/2026.** Las
cargas censales del [9][actividades-nov26] y [16 de diciembre][actividades]
mantienen dos locales con el mismo número de policía de edificio y acceso,
que coincide con el del [callejero oficial][callejero-portales]. Los locales
tienen distintos secuenciales censales y sus puntos están separados 16,3 m.
La [ficha de Lidl][lidl-tirso] corrobora la dirección, pero no identifica cuál
de los dos registros censales corresponde a la tienda anunciada. Mantener
ambos pendientes de esa correspondencia: no elegir por orden, fusionar ni
cargar dos tiendas por compartir el portal.

**Ahorramas, José del Hierro, contraste del 17/12/2026.** Las cargas
censales del [9][actividades-nov26] y [16 de diciembre][actividades] conservan
un local en el 55 y otro en el 57. Cada uno mantiene su propio portal, sin
letra, para edificio y acceso de tipo «Puerta Calle». El [callejero
oficial][callejero-portales] distingue el 55 y el 57. La [ficha de
Ahorramas][ah-hierro] anuncia una tienda en el 55–57, pero no identifica un
registro censal ni un acceso principal. Mantener ambos pendientes: no elegir
uno, fusionar registros ni deducir una segunda tienda o un cierre.

**Ahorramas, Víctor Manuel III, contraste del 17/12/2026.** Las cargas
censales del [9][actividades-nov26] y [16 de diciembre][actividades] conservan
los dos locales en el 9 y el 11 A, respectivamente. En cada local coinciden
el portal del edificio y el de acceso. El [callejero oficial][callejero-portales]
distingue tres portales en la misma vía: 9, 11 y 11 A. La [ficha de
Ahorramas][ah-victor] publica el 11, sin letra, y no identifica ninguno de
los dos registros censales. Mantener ambos pendientes: no equiparar el 11
con el 11 A, sustituir el 9 ni deducir una segunda tienda o un cierre.

**Dia, calle Oña, contraste del 17/12/2026.** Las cargas censales del
[9][actividades-nov26] y [16 de diciembre][actividades] mantienen dos locales,
en el 119 y el 123. En cada uno coinciden el portal de edificio y el de acceso
por «Puerta Calle», sin letra. El [callejero oficial][callejero-portales]
distingue ambos portales; el [buscador de Dia][dia-ona] sí muestra la dirección
123. Esa ficha no corrobora el 119, pero tampoco permite darlo de baja ni
fusionar los registros. Mantener la duda separada y no importar por proximidad.

**Alcampo, Paseo de la Esperanza, contraste del 17/12/2026.** El [histórico
con carga del 09/12/2026][actividades-nov26] y el [vigente con carga del
16/12/2026][actividades] coinciden: el mismo local censal tiene el 45 como
número de edificio y de acceso, con tipo «Puerta Calle». El [callejero de
direcciones vigentes][callejero-portales] asigna identificadores distintos al
45 y al 51, sin sufijo, en la misma vía. La [ficha oficial de Alcampo][alcampo]
y la [ficha sectorial de Alimarket][alcampo-alimarket] publican el 51. Ninguna
de esas fichas vincula los dos portales. Mantener pendiente: no escoger un
acceso, crear una segunda sucursal ni aplicar una sustitución de número por
proximidad.

[callejero-portales]: https://datos.madrid.es/dataset/213605-0-callejero-oficial-madrid/resource/213605-4-callejero-oficial-madrid-csv
[alcampo-alimarket]: https://www.alimarket.es/establecimiento_pdf/390747-2024-2243992/alcampo-supermercado

Por cercanía no se demuestra una baja ni la inexistencia de otro local. Las
fichas sirven para comprobar muestras; no sustituyen el censo ni implican
permiso para redistribuir bases comerciales.

## Ensayo de importación idempotente

La migración `015` añade una referencia de procedencia separada del ID de la
app. El importador arranca en modo simulación de solo lectura. Requiere un JSON
local con la salida `--include-candidates` y otro con una lista revisada a mano
(`id_local`, `aprobado: true`, `evidencia_url` de la cadena). No selecciona filas
por sí solo. El ensayo con `--apply` solo admite una BD en loopback y registra
locales nuevos **inactivos**. Una segunda ejecución reconoce el mismo origen e
ID; las coincidencias próximas se dejan pendientes y no cambia tiendas
existentes. Nunca aplicar a la BD de trabajo sin revisar el plan de salida.

Desde `backend`, con `MADRID_IMPORT_DB` apuntando a una base local de pruebas ya
migrada, `node scripts/importMadridStores.js candidatos.json revisados.json`
hace la simulación. Las pruebas de PostgreSQL leen `MADRID_IMPORT_TEST_DB` y
usan tablas temporales. No se han importado ni publicado sucursales reales.

[lidl-tirso]: https://www.lidl.es/s/es-ES/tiendas/madrid/plaza-tirso-de-molina-16/
[ah-hierro]: https://www.ahorramas.com/encuentra-tu-tienda/comunidad-de-madrid/madrid/c-de-jose-del-hierro-numero55-numero57.html
[ah-victor]: https://www.ahorramas.com/encuentra-tu-tienda/comunidad-madrid/madrid/c-de-victor-manuel-iii-numero11.html
[car-penalver]: https://www.carrefour.es/tiendas-carrefour/supermercados/carrefour-market/conde_de_penalver_-_s.aspx
[merc-gris]: https://info.mercadona.es/es/actualidad/madrid-mercadona-inaugura-una-nueva-tienda-eficiente-en-madrid/news
[ali-gris]: https://www.alimarket.es/alimentacion/establecimiento/1081103-2026-2579470/mercadona
[dia-ona]: https://www.dia.es/tiendas/buscador-tiendas/madrid/madrid/28050

## Open Prices como complemento, no como catálogo

Consulta de solo lectura del 17/12/2026: [61 observaciones en un radio de 15 km
alrededor del centro de Madrid][op-api-all], con moneda EUR y lugar físico OSM;
[28 del último año][op-api-year] y [13 de los últimos 90 días][op-api-period].
El radio incluye municipios vecinos. En estas 13 observaciones, 11 tenían
«Madrid» como ciudad de OpenStreetMap y 2 no. Ninguna de las 11 se pudo asociar
a las tres sucursales ya revisadas en este piloto. El registro más reciente de
la consulta se observó el 02/11/2026. Esto mide la cobertura de esa consulta,
no la disponibilidad o los precios de hoy de las tiendas de Madrid.

**Decisión:** usar Open Prices como pista complementaria, no para rellenar
cestas ni afirmar qué vende una cadena. Mantener el censo, las observaciones y
las pruebas por separado. El [operador indica ODbL 1.0 para los datos de
precios][prices] y CC BY-SA 4.0 para las imágenes de prueba. Consultar las
[condiciones ODbL][op-odbl] antes de redistribuir o combinar datos; el piloto no
copia ni publica imágenes, usuarios, comentarios o rutas de pruebas. Algunas
ubicaciones vienen de [OpenStreetMap][op-osm]; conservar la atribución
correspondiente si se publican en el futuro.

Desde `backend`, el informe offline recibe un JSON local de la API con `items`
(hasta 500 observaciones), el censo preparado, las revisiones de sucursal y la
fecha del informe. Si el JSON contiene solo una página, no se extrapolan sus
resultados al resto. No recibe URLs ni se conecta a PostgreSQL:

```bash
node scripts/previewOpenPricesMadrid.js observaciones.json candidatos.json revisados.json 2026-12-17
```

Devuelve solo conteos por defecto. Con `--include-candidates` añade campos
mínimos para revisión local, nunca nombres de usuario, fotos o prueba original.
Exige GTIN con dígito de control válido, importe EUR, fecha y una sola sucursal
revisada con la misma marca explícita a 50 m como máximo. Los descuentos, los
productos sin código de barras, las ubicaciones online y lo ambiguo quedan
fuera de esa lista. El [validador del proyecto][op-validator] exige dejar
`price_per` sin valor para observaciones de un producto con código de barras;
no se inventa un precio por kilo o por unidad a partir de ese campo vacío.
Una candidata sigue pendiente de revisión humana y no cambia el precio visible.

Fuentes: [documentación de datos y exportación][op-data], [campos y filtros del
API][op-fields] y [dataset original][op-hf]. No se importaron datos reales.

[op-api-all]: https://prices.openfoodfacts.org/api/v1/prices?lat=40.4168&lon=-3.7038&radius_km=15&location__type=OSM&currency=EUR&size=1&order_by=-date
[op-api-year]: https://prices.openfoodfacts.org/api/v1/prices?lat=40.4168&lon=-3.7038&radius_km=15&location__type=OSM&currency=EUR&size=1&order_by=-date&date__gte=2025-12-17
[op-api-period]: https://prices.openfoodfacts.org/api/v1/prices?lat=40.4168&lon=-3.7038&radius_km=15&location__type=OSM&currency=EUR&size=50&order_by=-date&date__gte=2026-09-18
[op-odbl]: https://opendatacommons.org/licenses/odbl/1-0/
[op-osm]: https://www.openstreetmap.org/copyright
[op-validator]: https://github.com/openfoodfacts/open-prices/blob/main/open_prices/prices/validators.py
[op-data]: https://openfoodfacts.github.io/open-prices/guides/data/
[op-fields]: https://openfoodfacts.github.io/documentation/docs/Open-prices/prices/prices_list/
[op-hf]: https://huggingface.co/datasets/openfoodfacts/open-prices

## Segunda tanda de sucursales contrastadas

Se añadieron tres direcciones con ficha oficial a la revisión manual: [ALDI,
General Ricardos 55][aldi-ricardos]; [Alcampo, Sierra Vieja 78][alcampo-sierra];
y [BM Urban, Paseo de las Delicias 92][bm-delicias]. Son establecimientos de
Madrid, no precios ni inventario. La [ficha de BM Caleruega][bm-caleruega]
publica el 90 frente al 92 censal; ese caso se deja pendiente. [Ahorramas
Manzanares][ah-manzanares] publica un rango 90–92, mientras que la ficha
censal revisada tiene el 90: no se elige un acceso sin comprobarlo. El
[localizador general de Supercor][op-supercor] no bastó para corroborar las
direcciones revisadas: no se añadieron sucursales de esa cadena a esta tanda.

Con las tres nuevas y las tres anteriores se repitió la simulación del
importador en una base PostgreSQL desechable. Las seis podrían entrar como
inactivas según esa base de prueba. La base quedó con sus cinco tiendas de
demostración y cero referencias nuevas. Tampoco cambió el resultado al cruzar
las 13 observaciones de Open Prices con las seis sucursales revisadas: ninguna
quedó como candidata. No fue una importación real ni una comprobación contra
una base de producción.

[aldi-ricardos]: https://www.aldi.es/encuentra-tu-supermercado/madrid/calle-del-general-ricardos-55/4146048.html
[alcampo-sierra]: https://www.compraonline.alcampo.es/content/sup_882_16823421964072265143
[bm-delicias]: https://www.bmsupermercados.es/tienda-14241.htm
[bm-caleruega]: https://www.bmsupermercados.es/tienda-14248.htm
[ah-manzanares]: https://www.ahorramas.com/encuentra-tu-tienda/comunidad-comunidad-de-madrid/madrid/av-del-manzanares-numero90-numero92.html
[op-supercor]: https://www.supercor.es/tiendas/

## Contraste por cadena: BM en el municipio de Madrid

El 17/12/2026, al seleccionar provincia **Madrid** y población **Madrid** en
el [localizador de BM][bm-localizador], la lista mostró 34 fichas distintas:
17 Complet, 16 Urban y 1 Shop. Las cargas censales del 09/12 y del 16/12
contienen los mismos 16 candidatos BM del piloto. Son dos recuentos de
fuentes con reglas distintas: la diferencia no mide la cobertura del censo.

En los 16 candidatos del piloto, ocho coinciden en calle y portal con su
ficha, y un noveno coincide tras comprobar un cambio de nombre:
Aviador Zorita 48 en el [censo][actividades] y [Comandante Zorita 48 en
BM][bm-zorita] usan el mismo portal de la misma vía, según el [acuerdo
municipal][bm-boam] y el código de vía `201600` del [callejero][bm-viario]. Dos casos siguen pendientes:
[Caleruega][bm-caleruega] (92 en el censo, 90 en BM) y [Pico Balaitús][bm-pico]
(41 en el censo, 41–47 en BM; el censo registra el acceso por otra calle).
Otros cinco no tuvieron una coincidencia directa en el localizador; no se
clasifican como bajas. Este contraste no cambia direcciones ni acredita
aperturas, precios, stock o la vigencia de toda la cadena. No se importó
ningún registro ni se publicó el listado del localizador.

Al revisar por separado los campos de edificio y acceso (véase la
[descripción del censo][bm-esquema-censo]), ambos cortes coinciden:

- **Pico Balaitús**: el censo registra edificio 41 y acceso por Pico de la
  Pinareja 2. El [callejero vigente][bm-portales] registra 41, 43, 45 y 47
  como portales distintos en Pico Balaitús. BM publica 41–47 sin señalar
  ese acceso alternativo. Que el 41 esté en el intervalo no lo confirma
  como entrada de la tienda.
- **Caleruega**: el censo registra el 92 tanto para edificio como para acceso.
  El callejero da identificadores de dirección distintos al 90 y al 92;
  la ficha de BM publica 90. El número se mantiene pendiente, no se cambia
  por proximidad.

Se contrastaron las fichas comerciales y el callejero el 17/12/2026. Ningún
cruce identifica por sí solo la entrada que usa la clientela ni prueba que
ambas fuentes describan el mismo local físico. Las dos filas siguen sin alta.

[bm-localizador]: https://www.bmsupermercados.es/tiendas.htm
[bm-zorita]: https://www.bmsupermercados.es/tienda-14249.htm
[bm-pico]: https://www.bmsupermercados.es/tienda-14268.htm
[bm-boam]: https://sede.madrid.es/portal/site/tramites/menuitem.b4c91589e7f6a5d829da39e5a8a409a0/?numPagina=1&target=texto&vgnextchannel=741d814231ede410VgnVCM1000000b205a0aRCRD&vgnextfmt=default&vgnextoid=df3f0a21867db510VgnVCM1000001d4a900aRCRD
[bm-viario]: https://datos.madrid.es/id/dataset/213605-0-callejero-oficial-madrid/resource/213605-2-callejero-oficial-madrid-csv/download/vialesevolucionhistorica_20261122.csv
[bm-portales]: https://datos.madrid.es/dataset/213605-0-callejero-oficial-madrid/resource/213605-4-callejero-oficial-madrid-csv/download/213605-4-callejero-oficial-madrid-csv.csv
[bm-esquema-censo]: https://datos.madrid.es/en/dataset/200085-0-censo-locales/resource/200085-9-censo-locales/download/200085-9-censo-locales.pdf
