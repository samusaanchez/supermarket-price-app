const sharp = require('sharp');
const { matchesImageType } = require('./receiptImageType');

const CATALOG_MIME = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const MAX_PIXELS = 25_000_000;
const MAX_SIDE = 1600;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_DECODERS = 2;
let inFlight = 0;

class CatalogImageError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function catalogBusy() {
  return new CatalogImageError(503, 'FOTOS_OCUPADAS', 'Hay otras fotos en proceso. Vuelve a intentarlo en unos segundos.');
}

async function sanitizeCatalogImage(bytes, type) {
  const format = CATALOG_MIME.get(type);
  if (!format || !Buffer.isBuffer(bytes) || !matchesImageType(bytes, type)) {
    throw new CatalogImageError(415, 'FORMATO_FOTO', 'Elige una foto de producto JPEG, PNG o WebP.');
  }
  if (inFlight >= MAX_DECODERS) throw catalogBusy();
  inFlight++;
  try {
    const input = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning' });
    const info = await input.metadata();
    if (info.format !== format || (info.pages ?? 1) !== 1) throw new Error('Not a still image');
    const image = await input.autoOrient()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 85 })
      .timeout({ seconds: 5 }).toBuffer();
    if (image.length > MAX_BYTES) throw new Error('Output too large');
    // Sharp strips EXIF, XMP, ICC and IPTC unless a metadata preservation API is used.
    return image;
  } catch (_) {
    throw new CatalogImageError(422, 'FOTO_NO_PROCESABLE', 'No se pudo preparar la foto. Prueba con una imagen fija y más pequeña.');
  } finally {
    inFlight--;
  }
}

module.exports = { CATALOG_MIME, CatalogImageError, catalogBusy, sanitizeCatalogImage };
