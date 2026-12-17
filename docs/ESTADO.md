# Estado del proyecto

## Implementado en el repositorio

- API Express con autenticación JWT, migraciones de PostgreSQL, catálogo,
  supermercados, listas, precios, tickets, fotos, votos y reclamaciones.
- Cliente Flutter con mapa, catálogo, listas, subida y revisión de tickets.
- OCR en español con **Tesseract.js en el backend**. No usa ML Kit. El
  reconocimiento propone texto, precios y cabecera; no publica precios por sí
  solo. Se necesita el paso de confirmación.
- Integración de catálogo con Open Food Facts por código de barras.

## Prioridades, sin cambiar pantallas

1. **Privacidad y seguridad.** Aislar los archivos de tickets de las fotos de
   catálogo. Comprobar el propietario de la imagen al servirla; verificar la
   carga autenticada tanto en web como en iPhone. Limitar y validar las subidas
   antes de añadir usuarios reales.
2. **OCR medible.** Añadir tickets sintéticos de varias tiendas, incluidos
   totales, impuestos, descuentos, unidades y precios por peso; medir qué líneas
   detecta, qué precios recupera y qué líneas descarta. Controlar los recursos que
   usa el OCR y evitar que una lectura fallida bloquee la revisión manual.
3. **iPhone y web.** Configurar una URL de API para pruebas en dispositivos reales
   y verificar el flujo completo desde la subida hasta la confirmación. No hay
   despliegue configurado. El alojamiento web queda para más adelante.

Ver [arranque local](../README.md) y [API](../backend/README.md).
