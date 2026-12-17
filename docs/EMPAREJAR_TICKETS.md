# Emparejar productos de un ticket sin adivinar

**Propuesta para revisar.** La [prueba de concepto](../backend/test/receiptCandidateEvidence.test.js) no está conectada a la app, la API ni la base de datos. No cambia las pantallas ni el flujo de confirmación.

## Buscar, ordenar y confirmar

1. **Buscar candidatos.** Leer descripción, tamaño y código cuando estén presentes. Buscar por texto y añadir candidatos de un código verificado aunque no estén entre los primeros resultados por texto. No interpretar el precio, un parecido textual o un resultado único como identidad. Un código interno se conserva como texto, incluidos los ceros iniciales; no se equipara al código del envase.
2. **Ordenar para revisar.** Usar un tamaño legible y observaciones fechadas de la sucursal concreta. No trasladar evidencia entre sucursales de la misma cadena. Cuando texto claro y evidencia contextual señalen productos distintos, conservar ambos, explicar la discrepancia y no seleccionar por adelantado. Si falta el producto correcto, se puede dejar sin resolver; saltar o escanear el envase son opciones futuras de revisión, no cambios de pantalla de esta rama.
3. **Confirmar antes de escribir.** El candidato no es el producto confirmado y no crea una observación de precio. El precio solo se guarda al confirmar un producto concreto y una sucursal concreta; se conserva la fecha de compra si está confirmada. No escribir otro tamaño del mismo producto, otra sucursal ni una línea sin resolver. Mantener separados el día de compra y el momento en que se recibió la confirmación.

## Evidencia y correcciones

- **Ámbito.** Separar identificador interno de sucursal, referencia externa, identificador de producto verificado y observación de precio. Una referencia externa de OpenStreetMap incluye tipo de objeto e ID; un cambio de objeto no demuestra que la sucursal haya cambiado, abierto o cerrado.
- **Vigencia.** Registrar la fuente, la referencia trazable, la fecha observada, la fecha de verificación y el estado de la evidencia. Si un comercio reutiliza un código, un mapeo solo es candidato para el periodo de compra confirmado. Una fecha desconocida, periodos solapados para distintos productos o un mapeo revocado impiden considerarlo una pista fuerte. No se ha fijado un plazo de vigencia de producción.
- **Revisión.** Una propuesta futura debe quedar ligada al ticket, línea, cuenta y sucursal. Si se corrige la evidencia relevante, aparece un código competidor o cambia el tamaño del candidato, pedir revisar de nuevo. Cambios en otra sucursal no invalidan esta revisión. El servidor tendría que volver a comprobar la versión en la misma transacción que guarda el precio. La huella del prototipo compara estados de prueba: no concede acceso ni acredita aprobación.
- **Privacidad.** Guardar el mínimo necesario para explicar o corregir la evidencia. No incluir fotos ni OCR sin filtrar en diagnósticos ni en fuentes externas. Acordar quién puede corregir y cuánto tiempo se conservan las referencias antes de integrar. Retirar una correspondencia incorrecta del uso activo y, si se conserva para auditoría, enlazar la corrección sin reutilizar el dato revocado.

## Qué prueban las fuentes

- [Verified by GS1](https://www.gs1.org/services/verified-by-gs1) permite validar identificadores registrados, no probar presencia o precio en una tienda. GS1 también distingue [rangos de circulación restringida](https://www.gs1.org/standards/id-keys/company-prefix); un prefijo por sí solo no asigna producto ni sucursal.
- [Open Food Facts](https://world.openfoodfacts.org/data) publica datos de productos y distingue las licencias de la base, su contenido y las imágenes. Revisar las condiciones de cada fuente antes de copiar o redistribuir datos; no se importa ni redistribuye nada aquí.
- [Open Prices](https://openfoodfacts.github.io/open-prices/topics/data-quality/) documenta la relación entre precio, prueba, fecha y ubicación. Eso describe una observación, no precio de hoy ni stock. [OpenStreetMap](https://wiki.openstreetmap.org/wiki/Elements) documenta espacios de ID distintos para nodos, vías y relaciones.

## Qué falta antes de conectarlo

La matriz usa casos seleccionados y ficticios. Mostró que un código mal leído o un producto similar observado en la tienda pueden empeorar una sugerencia. La variante que conserva ambos candidatos evita esos errores en la matriz, pero deja en segundo lugar un código correcto cuando contradice a un texto claro. No es una medición de precisión real. Antes de integrar: acordar fuentes admitidas, vigencia y conservación; probar ausencia de candidato y correcciones entre revisión y confirmación; y decidir cómo sustituir la preselección textual actual sin cambiar la pantalla por sorpresa.
