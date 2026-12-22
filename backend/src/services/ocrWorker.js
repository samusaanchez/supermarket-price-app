const path = require('node:path');
const { readFileSync, openSync, readSync, fstatSync, closeSync } = require('node:fs');
const { recognize } = require('tesseract.js');

// Correct explicit rotational EXIF in a disposable OCR input, never a stored receipt.
const MAX_JPEG_BYTES = 10 * 1024 * 1024;
const MAX_ORIENT_PIXELS = 16_000_000;
const MAX_DERIVATIVE_BYTES = 16 * 1024 * 1024;

function isBoundedJpeg(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_JPEG_BYTES) return false;
    const prefix = Buffer.alloc(3);
    return readSync(fd, prefix, 0, prefix.length, 0) === prefix.length &&
      prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function imageForOcr(image) {
  if (typeof image !== 'string' || !/\.jpe?g$/i.test(image)) return image;
  try {
    if (!isBoundedJpeg(image)) return image;
    const sharp = require('sharp');
    const input = sharp(image, { limitInputPixels: MAX_ORIENT_PIXELS, failOn: 'warning' });
    const info = await input.metadata();
    if (info.format !== 'jpeg' || ![3, 6, 8].includes(info.orientation) ||
        !info.width || !info.height || info.width * info.height > MAX_ORIENT_PIXELS) return image;
    const derivative = await input.autoOrient().png().timeout({ seconds: 5 }).toBuffer();
    return derivative.length <= MAX_DERIVATIVE_BYTES ? derivative : image;
  } catch {
    // Preserve the pre-existing OCR path on unsupported or unreadable metadata.
    return image;
  }
}

// Executed in an isolated child process. The parent supplies a server-owned path.
async function main() {
  try {
    const langPath = process.argv[3];
    if (!langPath || !path.isAbsolute(langPath)) throw new Error('Local OCR language directory required');
    const image = process.argv[2] === '--stdin' ? readFileSync(0) : process.argv[2];
    let selected = image;
    if (process.argv[4] === '--jpeg-rotation-only') {
      selected = await imageForOcr(image);
      if (selected === image) return;
    }
    const { data } = await recognize(selected, 'spa', { langPath, gzip: false, cacheMethod: 'none' });
    process.stdout.write(data.text || '');
  } catch {
    // Never print document content or the filename on failure.
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { imageForOcr };
