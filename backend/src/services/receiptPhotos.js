const path = require('node:path');
const pool = require('../db/pool');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'uploads');
const PRIVATE_DIR = path.join(__dirname, '..', '..', 'private-ticket-uploads');
const LEGACY_PREFIX = '/uploads/';
const PRIVATE_PREFIX = '/private-tickets/';
const RASTER_NAME = /^[a-z0-9][a-z0-9_-]*\.(?:jpe?g|png|webp|gif|bmp|tiff?|heic|heif|avif)$/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Stored references are internal. Never accept a URL or a nested path.
function locateReceiptPhoto(reference) {
  if (typeof reference !== 'string') return null;
  const choices = [[PRIVATE_PREFIX, PRIVATE_DIR], [LEGACY_PREFIX, PUBLIC_DIR]];
  for (const [prefix, directory] of choices) {
    if (!reference.startsWith(prefix)) continue;
    const filename = reference.slice(prefix.length);
    if (RASTER_NAME.test(filename)) return { directory, filename };
  }
  return null;
}

function publicTicket(ticket) {
  return { ...ticket, foto_url: `/api/v1/tickets/${ticket.id}/foto` };
}

function notFound(res) {
  return res.status(404).json({ error: { code: 'NO_ENCONTRADO', message: 'Foto no encontrada' } });
}

function sendImage(res, next, file) {
  // Prevent shared caching and content sniffing.
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.sendFile(file.filename, {
    root: file.directory,
    cacheControl: false,
    lastModified: false,
    acceptRanges: false,
  }, (err) => {
    if (!err) return;
    if (!res.headersSent && (err.statusCode === 404 || err.code === 'ENOENT')) {
      return notFound(res);
    }
    next(err);
  });
}

async function getReceiptPhoto(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!UUID.test(req.params.id)) return notFound(res);
  const { rows } = await pool.query(
    'SELECT foto_url FROM tickets WHERE id = $1 AND usuario_id = $2',
    [req.params.id, req.userId],
  );
  const file = locateReceiptPhoto(rows[0]?.foto_url);
  if (!file) return notFound(res);
  sendImage(res, next, file);
}

// Only registered catalog photos are public. A legacy receipt reference always wins.
async function getCatalogPhoto(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const filename = req.params.filename;
  if (!RASTER_NAME.test(filename)) return notFound(res);
  const { rows } = await pool.query(
    `SELECT 1 FROM fotos f WHERE f.url = $1
       AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.foto_url = f.url)
       LIMIT 1`,
    [LEGACY_PREFIX + filename],
  );
  if (rows.length === 0) return notFound(res);
  sendImage(res, next, { directory: PUBLIC_DIR, filename });
}

module.exports = {
  PRIVATE_DIR, PRIVATE_PREFIX, getCatalogPhoto, getReceiptPhoto, locateReceiptPhoto, publicTicket,
};
