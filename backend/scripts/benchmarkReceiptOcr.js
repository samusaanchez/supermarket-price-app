const { execFile } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const sharp = require('sharp');
const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
const { parsearLineas } = require('../src/services/receiptParsing');

const run = promisify(execFile);
const BASIC = {
  fixture: 'ticket-synthetic.png',
  expected: new Map([['LECHE ENTERA', 129], ['ARROZ REDONDO', 215]]),
  variants: [
    ['png_original', null],
    ['jpeg_q60', ['-quality', '60']],
    ['jpeg_giro_4', ['-rotate', '4', '-quality', '85']],
    ['jpeg_contraste_bajo', ['+level', '40%,80%', '-quality', '85']],
    ['jpeg_giro_7_contraste_bajo', ['-rotate', '7', '+level', '40%,80%', '-quality', '70']],
    ['giro_4_enderezado', ['-deskew', '40%', '-colorspace', 'gray'], 'jpeg_giro_4.jpg'],
  ],
};
const REFERENCES = {
  fixture: 'ticket-rates-synthetic.png',
  expected: new Map([['LECHE ENTERA', 129], ['NARANJA 1,99 EUR/KG', 90]]),
  // Known distractors from this printed fixture, not production heuristics.
  referenceCents: new Map([['PLATANO', 199], ['TOMATE', 179], ['PERA', 199], ['NARANJA', 199]]),
  variants: [
    ['png_original', null],
    ['jpeg_giro_4', ['-rotate', '4', '-quality', '80']],
    ['jpeg_giro_7_contraste_bajo', ['-rotate', '7', '+level', '40%,80%', '-quality', '70']],
    ['giro_4_enderezado', ['-deskew', '40%', '-colorspace', 'gray'], 'jpeg_giro_4.jpg'],
  ],
};

const REDUCED_VARIANTS = [
  ['png_original', null],
  ...[70, 50, 35, 25].map((percentage) => [`jpeg_${percentage}_por_ciento`, ['-resize', `${percentage}%`, '-quality', '55']]),
];

function score(lines, { expected, referenceCents } = BASIC) {
  const metrics = { exactas: 0, importes_incorrectos: 0, omitidas: 0, extras: 0 };
  if (referenceCents) metrics.precios_referencia_propuestos = 0;
  const seen = new Set();
  for (const line of lines) {
    const name = line.texto.trim().toUpperCase().replace(/\s+/g, ' ');
    const cents = Math.round(line.precio * 100);
    if (referenceCents) {
      const product = name.normalize('NFD').replace(/\p{M}/gu, '').split(' ')[0];
      if (referenceCents.get(product) === cents) metrics.precios_referencia_propuestos++;
    }
    if (!expected.has(name) || seen.has(name)) {
      metrics.extras++; continue;
    }
    seen.add(name);
    if (cents === expected.get(name)) metrics.exactas++;
    else metrics.importes_incorrectos++;
  }
  metrics.omitidas = expected.size - seen.size;
  return metrics;
}

// APP1 for generated JPEGs only: little-endian TIFF, one SHORT Orientation=6.
// Insert it without re-encoding so the tagged and untagged files share pixels.
const EXIF_6 = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');

async function scoreFile(variante, file, config) {
  try {
    const lines = parsearLineas(await recognizeReceipt(file, { timeoutMs: 10_000 }));
    return { variante, ...score(lines, config) };
  } catch (error) {
    return { variante, error_ocr: error.code ?? 'ERROR_OCR' };
  }
}

async function benchmarkOrientation(config) {
  const fixture = path.join(__dirname, '..', 'test', config.fixture);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ocr-ticket-orientation-'));
  try {
    const sideways = await sharp(fixture).rotate(270).jpeg({ quality: 85 }).toBuffer();
    const tagged = Buffer.concat([sideways.subarray(0, 2), EXIF_6, sideways.subarray(2)]);
    const meta = await sharp(tagged).metadata();
    if (meta.orientation !== 6) throw new Error('No se pudo preparar la orientación del recibo ficticio.');
    const normalized = await sharp(tagged).autoOrient().png().toBuffer();
    const resultados = [];
    for (const [variante, image] of [
      ['png_original', null], ['jpeg_de_lado', sideways], ['jpeg_de_lado_exif_6', tagged], ['png_auto_orientado', normalized],
    ]) {
      const file = image ? path.join(dir, variante) : fixture;
      if (image) await writeFile(file, image);
      resultados.push(await scoreFile(variante, file, config));
    }
    return { fixture: config.fixture, productos_esperados: config.expected.size, resultados };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function benchmark(config) {
  const fixture = path.join(__dirname, '..', 'test', config.fixture);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ocr-ticket-benchmark-'));
  const results = [];
  try {
    for (const [variant, adjustments, fromVariant] of config.variants) {
      let file = fixture;
      if (adjustments) {
        const source = fromVariant ? path.join(dir, fromVariant) : fixture;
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
      results.push(await scoreFile(variant, file, config));
    }
    return { fixture: config.fixture, productos_esperados: config.expected.size, resultados: results };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = args.length === 0 ? '' : args.length === 1 ? args[0] : null;
  let result;
  if (option === '') result = benchmark(BASIC);
  if (option === '--referencias') result = benchmark(REFERENCES);
  if (option === '--reducidas') {
    result = (async () => {
      const reports = [];
      for (const config of [BASIC, REFERENCES]) reports.push(await benchmark({ ...config, variants: REDUCED_VARIANTS }));
      return reports;
    })();
  }
  if (option === '--orientacion') {
    result = (async () => [await benchmarkOrientation(BASIC), await benchmarkOrientation(REFERENCES)])();
  }
  if (!result) {
    console.error('Usa el comando sin argumentos, con --referencias, --reducidas o --orientacion. No pases rutas ni recibos personales.');
    process.exitCode = 1;
  } else {
    result.then((report) => console.log(JSON.stringify(report, null, 2))).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { score, scoreReferences: (lines) => score(lines, REFERENCES) };
