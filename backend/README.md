# Backend

API de la app del supermercado: Express, PostgreSQL y JWT. La interfaz HTTP
usa el prefijo `/api/v1` y devuelve JSON, salvo las imágenes y las cargas
multipart.

## Puesta en marcha

```bash
npm ci
cp .env.example .env
# Rellena DATABASE_URL y JWT_SECRET en .env (nunca lo subas a GitHub).
npm run migrate
npm start
curl http://localhost:3000/api/v1/ping
```

Las migraciones requieren acceso a la base de datos PostgreSQL y a las
extensiones `pg_trgm` y `unaccent`. Para generar un secreto aleatorio local
puedes usar `openssl rand -hex 32`. Los tokens de acceso y de renovación tienen
plazos separados, configurables en `.env`.

## Tickets y precios

1. `POST /tickets` guarda una imagen del campo multipart `foto`. Requiere sesión.
2. `POST /tickets/:id/ocr` comprueba el propietario y usa Tesseract.js en español
   para proponer líneas y datos de cabecera. Puede tardar más en el primer uso.
3. `POST /tickets/emparejar` busca los productos del catálogo que encajan.
4. `POST /tickets/:id/confirmar` escribe los precios después de la revisión.

Usa tickets sintéticos en desarrollo. Verifica la privacidad de las imágenes
por propietario antes de abrir el servicio a usuarios.

Open Food Facts se consulta por código de barras. No interviene en el OCR.
