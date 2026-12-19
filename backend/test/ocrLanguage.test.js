const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { test } = require('node:test');
const { resolveOcrLanguage } = require('../src/services/ocrLanguage');
const { recognizeReceipt } = require('../src/services/ocrWorkerClient');

test('OCR language resolution uses the repository model, not the current directory', async () => {
  assert.equal(await resolveOcrLanguage({}), path.join(__dirname, '..'));
  await assert.rejects(resolveOcrLanguage({ OCR_LANG_DIR: 'relative/path' }), { code: 'OCR_IDIOMA_NO_DISPONIBLE' });
  await assert.rejects(resolveOcrLanguage({ OCR_LANG_DIR: 'https://example.invalid/data' }), { code: 'OCR_IDIOMA_NO_DISPONIBLE' });
});

test('the explicit OCR model path fails closed when missing, then uses the file if mounted', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ocr-language-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previous = process.env.OCR_LANG_DIR;
  process.env.OCR_LANG_DIR = directory;
  t.after(() => { if (previous == null) delete process.env.OCR_LANG_DIR; else process.env.OCR_LANG_DIR = previous; });
  const fixture = path.join(__dirname, 'ticket-synthetic.png');
  const model = path.join(directory, 'spa.traineddata');
  let reservations = 0;
  const unavailable = () => assert.rejects(recognizeReceipt(fixture, {
    beforeStart: () => { reservations++; },
  }), (error) => {
    assert.equal(error.code, 'OCR_IDIOMA_NO_DISPONIBLE');
    assert.ok(!error.message.includes(directory) && !error.message.includes('spa.traineddata'));
    return true;
  });
  await unavailable();
  await mkdir(model);
  await unavailable();
  await rm(model, { recursive: true });
  await writeFile(model, '');
  await unavailable();
  await writeFile(model, 'synthetic file for path-validation only');
  assert.equal(await resolveOcrLanguage(), directory);
  await rm(model);
  await unavailable();
  assert.equal(reservations, 0);
});

test('only an eligible OCR file reaches the attempt reservation', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ocr-input-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let reservations = 0;
  const denied = new Error('synthetic reservation denied');
  const beforeStart = () => {
    reservations++;
    throw denied;
  };
  for (const input of [path.join(directory, 'missing-synthetic.png'), directory]) {
    await assert.rejects(recognizeReceipt(input, { beforeStart }), { code: 'OCR_FOTO_NO_ENCONTRADA' });
  }
  assert.equal(reservations, 0);
  // The valid synthetic file reached reservation exactly once. Denial is
  // returned unchanged instead of being mistaken for an OCR engine failure.
  const valid = path.join(__dirname, 'ticket-synthetic.png');
  await assert.rejects(recognizeReceipt(valid, { beforeStart }), (error) => error === denied);
  assert.equal(reservations, 1);
});
