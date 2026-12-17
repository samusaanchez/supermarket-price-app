# Fechas de los precios aportados

Borrador técnico. No cambia los precios ni la forma de mostrarlos.

## Lo que sabemos hoy

- `tickets.fecha_compra` guarda la fecha que propone el OCR cuando puede leerla. El cliente no la muestra para confirmar o corregir antes de guardar. El OCR
  solo propone una fecha válida y no futura en la cabecera, si no hay otra
  distinta y no es un rótulo de caducidad, pago o promoción. Que sea sugerida
  no significa que esté verificada.
- `precios.fecha_actualizacion` y `precios_historico.fecha` son fechas de aportación. No prueban que ese importe se viera en tienda ese día.
- Las observaciones corresponden a una sucursal y a un producto, no a toda la cadena. Un precio guardado no acredita stock ni que siga vigente.

## Paso propuesto

1. Añadir campos opcionales para fecha observada y procedencia en una migración separada. Las filas existentes quedan sin fecha observada. No copiar la fecha de aportación ni enlazar tickets históricos por aproximación.
2. Registrar cada observación nueva, su procedencia y el motivo por el que se aplica o no al precio visible. Nunca publicar la referencia al ticket ni la foto junto al precio.
3. Cuando exista una fecha confirmada por la persona, comparar fechas de compra para la misma sucursal y el mismo producto. Una observación anterior debe ir al historial sin sobrescribir una posterior. Si la fecha anterior es desconocida, la fecha de aportación solo es un límite superior, no una fecha de compra.
4. Al leer el precio, separar «visto el» de «aportado el». «Último precio conocido» no significa «vigente».

## Decisiones antes de activarlo

- ¿La fecha OCR sin revisión puede influir en qué precio se muestra? La opción conservadora es registrarla como sugerida y requerir confirmación para tratarla como fecha observada.
- Si no hay fecha ni precio anterior, ¿mostrar el precio con fecha desconocida o dejarlo en el historial hasta verificar una observación? Si ya hay un precio con fecha confirmada, uno sin fecha no debe sustituirlo.
- ¿Cómo se tratan dos líneas del mismo producto con importes distintos en el mismo ticket? Podrían corresponder a peso, cantidades o promociones. No elegir automáticamente el menor.

## Casos de prueba previstos

Fecha imposible y fecha futura (día local de Madrid), fecha anterior, igual y posterior; dato anterior sin fecha, primer dato sin fecha, dos importes el mismo día, separación entre sucursales y rollback sin revelar fotos ni identificadores internos. Antes de activar, probar la migración con filas sintéticas y demostrar que no modifica ni reclasifica los precios anteriores.
