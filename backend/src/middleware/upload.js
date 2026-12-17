const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const { PRIVATE_DIR } = require('../services/receiptPhotos');

// Carpeta física donde se guardan las fotos (backend/uploads).
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');

// Se crea al arrancar si no existe.
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const unico = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, unico);
  },
});

// Solo aceptamos imágenes.
function fileFilter(req, file, cb) {
  cb(null, file.mimetype.startsWith('image/'));
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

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

module.exports = { upload, uploadTicket, oneTicketPhoto, UPLOAD_DIR };
