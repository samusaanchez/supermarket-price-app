# Estado del proyecto

## Implementado en el repositorio

- API Express con autenticación JWT, migraciones de PostgreSQL, catálogo,
  supermercados, listas, precios, tickets, fotos, votos y reclamaciones.
- Cliente Flutter con mapa, catálogo, listas, subida y revisión de tickets.
- OCR en español con **Tesseract.js en el backend**. No usa ML Kit. El
  reconocimiento propone texto, precios y cabecera; no publica precios por sí
  solo. Se necesita el paso de confirmación.
- Integración de catálogo con Open Food Facts por código de barras.
- Fotos de tickets privadas por propietario en el backend. Las fotos del
  catálogo conservan su ruta pública; las subidas nuevas solo sirven la
  copia recodificada sin metadatos del original.

## Prioridades, sin cambiar pantallas

1. **Privacidad y seguridad.** Verificar la carga autenticada en un iPhone
   físico. Reforzar la validación de archivos y los límites de uso antes de
   abrir la app a usuarios reales.
2. **OCR medible.** La prueba sintética cubre precios, totales, descuentos y
   cabeceras. Ampliar la muestra con tickets de varias cadenas, distintos
   formatos y fotos tomadas con iPhone. Medir por separado las coincidencias
   del producto y del importe; una lectura no sustituye la revisión.
3. **iPhone y web.** Ambos clientes llaman al OCR del backend. Verificamos en
   Chrome una compilación web de producción con `API_ORIGIN`, dos orígenes
   HTTPS locales y PostgreSQL desechable. Sigue pendiente probar Safari y
   un iPhone físico. No hay despliegue configurado.
4. **Datos de Madrid.** Revisar los candidatos antes de añadirlos a la app.
   Ver [fuentes y previsualización](DATOS_MADRID.md).

## Ideas para más adelante

- [Tickets digitales y catálogo por sucursal](TICKETS_DIGITALES.md): probar
  documentos aportados por la persona, guardar evidencia fechada y presentar
  candidatos deslizando solo cuando haya que desambiguar.

- Una pestaña de valoración de productos con relación calidad-precio por un
  lado e información nutricional por otro. Evaluar Nutri-Score y otros datos
  de Open Food Facts con su procedencia y disponibilidad. No está implementada.

Ver [arranque local](../README.md) y [API](../backend/README.md).
