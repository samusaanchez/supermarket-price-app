const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const { PRIVATE_DIR } = require('../services/receiptPhotos');
const { CATALOG_MIME, CatalogImageError, catalogBusy } = require('../services/catalogImage');

// Carpeta física donde se guardan las fotos (backend/uploads).
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');

// Se crea al arrancar si no existe.
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MAX_CATALOG_UPLOADS = 4;
let catalogUploads = 0;
const catalogPhoto = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (CATALOG_MIME.has(file.mimetype)) return cb(null, true);
    cb(new CatalogImageError(415, 'FORMATO_FOTO', 'Elige una foto de producto JPEG, PNG o WebP.'));
  },
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 1, fieldSize: 128, parts: 3 },
}).single('foto');

function oneCatalogPhoto(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (catalogUploads >= MAX_CATALOG_UPLOADS) {
    const error = catalogBusy();
    return res.set('Retry-After', '3').status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  catalogUploads++;
  let released = false;
  function release() {
    if (released) return;
    released = true;
    catalogUploads--;
  }
  res.once('finish', release);
  res.once('close', release);
  catalogPhoto(req, res, (error) => {
    if (!error) return next();
    if (error instanceof CatalogImageError) {
      return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({ error: {
        code: tooLarge ? 'FOTO_DEMASIADO_GRANDE' : 'FOTO_INVALIDA',
        message: tooLarge ? 'La foto supera el límite de 10 MB.' : 'Adjunta una foto y un producto.',
      } });
    }
    next(error);
  });
}

const EXTENSION_POR_TIPO = new Map([
  ['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp'],
  ['image/heic', '.heic'], ['image/heif', '.heif'], ['image/gif', '.gif'],
  ['image/bmp', '.bmp'], ['image/tiff', '.tiff'], ['image/avif', '.avif'],
]);

fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
const uploadTicket = multer({
  storage: multer.diskStorage({
    destination: PRIVATE_DIR,
    filename: (_req, file, cb) => cb(null, randomUUID() + EXTENSION_POR_TIPO.get(file.mimetype)),
  }),
  fileFilter: (_req, file, cb) => cb(null, EXTENSION_POR_TIPO.has(file.mimetype)),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0, parts: 1 },
});

function oneTicketPhoto(req, res, next) {
  res.set('Cache-Control', 'no-store');
  uploadTicket.single('foto')(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({ error: {
        code: tooLarge ? 'FOTO_DEMASIADO_GRANDE' : 'FOTO_INVALIDA',
        message: tooLarge ? 'La foto supera el límite de 10 MB.' : 'Adjunta una sola foto del ticket.',
      } });
    }
    next(error);
  });
}

module.exports = { oneCatalogPhoto, oneTicketPhoto, UPLOAD_DIR };
