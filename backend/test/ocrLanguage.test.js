const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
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
  let workerStarted = false;
  await assert.rejects(recognizeReceipt(path.join(__dirname, 'ticket-synthetic.png'), {
    beforeStart: () => { workerStarted = true; },
  }), { code: 'OCR_IDIOMA_NO_DISPONIBLE' });
  assert.equal(workerStarted, false);
  await writeFile(path.join(directory, 'spa.traineddata'), 'synthetic file for path-validation only');
  assert.equal(await resolveOcrLanguage(), directory);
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
