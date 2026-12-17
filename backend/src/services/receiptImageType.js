const { open } = require('node:fs/promises');

const hasPrefix = (bytes, prefix) => bytes.subarray(0, prefix.length).equals(prefix);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const TIFF_LE = Buffer.from([0x49, 0x49, 0x2a, 0x00]);
const TIFF_BE = Buffer.from([0x4d, 0x4d, 0x00, 0x2a]);
const AVIF = new Set(['avif', 'avis']);
const HEIC = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const HEIF = new Set(['mif1', 'msf1', ...HEIC]);

function boxBrands(bytes) {
  if (bytes.length < 16 || bytes.toString('latin1', 4, 8) !== 'ftyp') return [];
  const length = bytes.readUInt32BE(0);
  if (length < 16 || length % 4 !== 0) return [];
  const brands = [bytes.toString('latin1', 8, 12)];
  for (let index = 16; index + 4 <= Math.min(length, bytes.length); index += 4) {
    brands.push(bytes.toString('latin1', index, index + 4));
  }
  return brands;
}

function matchesImageType(bytes, mime) {
  switch (mime) {
    case 'image/jpeg': return hasPrefix(bytes, JPEG);
    case 'image/png': return hasPrefix(bytes, PNG);
    case 'image/webp': return bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6));
    case 'image/bmp': return bytes.length >= 14 && bytes.toString('latin1', 0, 2) === 'BM';
    case 'image/tiff': return hasPrefix(bytes, TIFF_LE) || hasPrefix(bytes, TIFF_BE);
    case 'image/avif': return boxBrands(bytes).some((brand) => AVIF.has(brand));
    case 'image/heic': return boxBrands(bytes).some((brand) => HEIC.has(brand));
    case 'image/heif': {
      const brands = boxBrands(bytes);
      return !brands.some((brand) => AVIF.has(brand)) && brands.some((brand) => HEIF.has(brand));
    }
    default: return false;
  }
}

async function validateImagePrefix(filePath, mime) {
  const file = await open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128), 0, 128, 0);
    return matchesImageType(buffer.subarray(0, bytesRead), mime);
  } finally {
    await file.close();
  }
}

module.exports = { matchesImageType, validateImagePrefix };
