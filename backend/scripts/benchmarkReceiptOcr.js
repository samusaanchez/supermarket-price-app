const { execFile } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
const { parsearLineas } = require('../src/services/receiptParsing');

const run = promisify(execFile);
const FIXTURE = path.join(__dirname, '..', 'test', 'ticket-synthetic.png');
const EXPECTED = new Map([['LECHE ENTERA', 129], ['ARROZ REDONDO', 215]]);
const VARIANTS = [
  ['png_original', null],
  ['jpeg_q60', ['-quality', '60']],
  ['jpeg_giro_4', ['-rotate', '4', '-quality', '85']],
  ['jpeg_contraste_bajo', ['+level', '40%,80%', '-quality', '85']],
  ['jpeg_giro_7_contraste_bajo', ['-rotate', '7', '+level', '40%,80%', '-quality', '70']],
  ['giro_4_enderezado', ['-deskew', '40%', '-colorspace', 'gray'], 'jpeg_giro_4.jpg'],
];

function score(lines) {
  const metrics = { exactas: 0, importes_incorrectos: 0, omitidas: 0, extras: 0 };
  const seen = new Set();
  for (const line of lines) {
    const name = line.texto.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!EXPECTED.has(name) || seen.has(name)) {
      metrics.extras++; continue;
    }
    seen.add(name);
    if (Math.round(line.precio * 100) === EXPECTED.get(name)) metrics.exactas++;
    else metrics.importes_incorrectos++;
  }
  metrics.omitidas = EXPECTED.size - seen.size;
  return metrics;
}

async function benchmark() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ocr-ticket-benchmark-'));
  const results = [];
  try {
    for (const [variant, adjustments, fromVariant] of VARIANTS) {
      let file = FIXTURE;
      if (adjustments) {
        const source = fromVariant ? path.join(dir, fromVariant) : FIXTURE;
        file = path.join(dir, `${variant}.${fromVariant ? 'png' : 'jpg'}`);
        try {
          await run('magick', [source, '-background', 'white', '-alpha', 'remove', ...adjustments, '-strip', file], {
            timeout: 5000, maxBuffer: 64 * 1024,
          });
        } catch (error) {
          if (error.code === 'ENOENT') throw new Error('Las variantes requieren ImageMagick 7 (magick) en local.');
          throw new Error('No se pudo preparar una variante de imagen ficticia.');
        }
      }
      try {
        const lines = parsearLineas(await recognizeReceipt(file, { timeoutMs: 10_000 }));
        results.push({ variante: variant, ...score(lines) });
      } catch (error) {
        results.push({ variante: variant, error_ocr: error.code ?? 'ERROR_OCR' });
      }
    }
    return { fixture: 'ticket-synthetic.png', productos_esperados: EXPECTED.size, resultados: results };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (process.argv.length > 2) {
    console.error('Esta prueba solo acepta la imagen sintética incluida; no pases rutas ni recibos personales.');
    process.exitCode = 1;
  } else {
    benchmark().then((result) => console.log(JSON.stringify(result, null, 2))).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { score };
