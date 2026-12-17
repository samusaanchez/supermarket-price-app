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
