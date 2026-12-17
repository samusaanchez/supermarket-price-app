const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
const { BUSY, createOcrGate } = require('../src/services/ocrCapacity');

test('a busy OCR gate refuses a second job without creating a queue', async () => {
  const tryRun = createOcrGate();
  let finish;
  const first = tryRun(() => new Promise((resolve) => { finish = resolve; }));
  let ran = false;
  assert.equal(await tryRun(() => { ran = true; }), BUSY);
  assert.equal(ran, false);
  finish('first');
  assert.equal(await first, 'first');
  assert.equal(await tryRun(() => 'next'), 'next');
});

test('a failed OCR job releases its slot', async () => {
  const tryRun = createOcrGate();
  await assert.rejects(tryRun(async () => { throw new Error('synthetic failure'); }), /synthetic failure/);
  assert.equal(await tryRun(() => 'recovered'), 'recovered');
});

test('a worker stopped by its wall-clock limit returns a typed failure', async () => {
  const fixture = path.join(__dirname, 'ticket-synthetic.png');
  await assert.rejects(recognizeReceipt(fixture, 1), { code: 'OCR_TIEMPO_AGOTADO' });
});
