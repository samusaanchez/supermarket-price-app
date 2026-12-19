const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { score, scoreReferences } = require('../scripts/benchmarkReceiptOcr');

test('OCR benchmark separates wrong amounts from missing or extra products', () => {
  assert.deepEqual(score([]), { exactas: 0, importes_incorrectos: 0, omitidas: 2, extras: 0 });
  assert.deepEqual(score([{ texto: 'leche entera ', precio: 1.19 }, { texto: 'otro', precio: 2 }]),
    { exactas: 0, importes_incorrectos: 1, omitidas: 1, extras: 1 });
  assert.deepEqual(score([{ texto: 'LECHE ENTERA', precio: 1.29 }, { texto: 'ARROZ REDONDO', precio: 2.15 },
    { texto: 'LECHE ENTERA', precio: 1.29 }]), { exactas: 2, importes_incorrectos: 0, omitidas: 0, extras: 1 });
});


test('the rates benchmark counts known reference suggestions, not real final prices', () => {
  const printed = [
    { texto: 'LECHE ENTERA', precio: 1.29 },
    { texto: 'NARANJA 1,99 EUR/KG', precio: 0.90 },
  ];
  assert.deepEqual(scoreReferences(printed), {
    exactas: 2, importes_incorrectos: 0, omitidas: 0, extras: 0, precios_referencia_propuestos: 0,
  });
  assert.deepEqual(scoreReferences([...printed, { texto: 'PERA 0,452 kG Xx', precio: 1.99 }]), {
    exactas: 2, importes_incorrectos: 0, omitidas: 0, extras: 1, precios_referencia_propuestos: 1,
  });
  assert.deepEqual(scoreReferences([{ texto: 'NARANJA 1,99 EUR/KG', precio: 1.99 }]), {
    exactas: 0, importes_incorrectos: 1, omitidas: 1, extras: 0, precios_referencia_propuestos: 1,
  });
});


test('the benchmark CLI never accepts an arbitrary receipt path', () => {
  const script = path.join(__dirname, '../scripts/benchmarkReceiptOcr.js');
  const fakePath = '/synthetic/receipt-must-not-be-opened.jpg';
  for (const args of [[fakePath], ['--reducidas', fakePath], ['--reducidas', '--referencias'], ['--orientacion', fakePath], ['--orientacion', '--referencias']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 2000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /No pases rutas/);
    assert.doesNotMatch(result.stderr, /receipt-must-not-be-opened/);
  }
});

test('orientation benchmark cleans only its own temporary files when OCR is unavailable', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'orientation-benchmark-cleanup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sentinel = path.join(root, 'keep.txt');
  writeFileSync(sentinel, 'unchanged');
  const script = path.join(__dirname, '../scripts/benchmarkReceiptOcr.js');
  const result = spawnSync(process.execPath, [script, '--orientacion'], {
    env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root, OCR_LANG_DIR: path.join(root, 'no-model') },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const reports = JSON.parse(result.stdout);
  assert.deepEqual(reports.map(({ fixture }) => fixture), ['ticket-synthetic.png', 'ticket-rates-synthetic.png']);
  for (const { resultados } of reports) {
    assert.deepEqual(resultados.map(({ variante }) => variante),
      ['png_original', 'jpeg_de_lado', 'jpeg_de_lado_exif_6', 'png_auto_orientado']);
    assert.ok(resultados.every(({ error_ocr }) => error_ocr === 'OCR_IDIOMA_NO_DISPONIBLE'));
  }
  assert.deepEqual(readdirSync(root), ['keep.txt']);
  assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged');
  assert.doesNotMatch(result.stdout, /no-model/);
});
