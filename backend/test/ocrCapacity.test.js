const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { recognizeReceipt, recognizeReceiptBuffer, retryWithoutReplacingEvidence } = require('../src/services/ocrWorkerClient');
const { BUSY, createOcrGate, createOcrBudget } = require('../src/services/ocrCapacity');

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
  await assert.rejects(recognizeReceipt(fixture, { timeoutMs: 1 }), { code: 'OCR_TIEMPO_AGOTADO' });
});


test('the same synthetic PNG gives the same OCR result from disk and memory', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15_000,
}, async () => {
  const fixture = path.join(__dirname, 'ticket-synthetic.png');
  const original = await readFile(fixture);
  const inMemory = Buffer.from(original);
  const diskResult = await recognizeReceipt(fixture);
  const memoryResult = await recognizeReceiptBuffer(inMemory);
  assert.match(diskResult, /LECHE ENTERA/);
  assert.equal(memoryResult, diskResult);
  assert.deepEqual(inMemory, original);
  assert.deepEqual(await readFile(fixture), original);
});

test('OCR quota is per user and expires without reserving work for users over quota', async () => {
  const store = createOcrBudget({ limit: 2, windowMs: 5000, maxKeys: 4 });
  const tryRun = createOcrGate();
  let finish;
  const first = tryRun(async () => {
    store('user-a', 1000);
    return new Promise((resolve) => { finish = resolve; });
  });
  assert.equal(await tryRun(() => store('user-a', 1000)), BUSY);
  finish('done');
  assert.equal(await first, 'done');
  await tryRun(() => store('user-a', 1000));
  await assert.rejects(tryRun(() => store('user-a', 2000)), { code: 'OCR_LIMITE_USUARIO', retryAfter: 4 });
  await tryRun(() => store('user-b', 2000));
  await tryRun(() => store('user-a', 6000));
});

test('OCR windows use elapsed time even when the server calendar clock jumps', (t) => {
  let wallTime = 100000;
  let elapsed = 1000;
  t.mock.method(Date, 'now', () => wallTime);
  const productionClock = createOcrBudget({ limit: 1 });
  productionClock('synthetic-a');
  const reserve = createOcrBudget({ limit: 1, windowMs: 5000, clock: () => elapsed });
  reserve('synthetic-a');
  wallTime += 3_600_000;
  assert.throws(() => productionClock('synthetic-a'), { code: 'OCR_LIMITE_USUARIO' });
  elapsed = 2000;
  assert.throws(() => reserve('synthetic-a'), { code: 'OCR_LIMITE_USUARIO', retryAfter: 4 });
  wallTime -= 7_200_000;
  elapsed = 5999;
  assert.throws(() => reserve('synthetic-a'), { code: 'OCR_LIMITE_USUARIO', retryAfter: 1 });
  elapsed = 6000;
  assert.doesNotThrow(() => reserve('synthetic-a'));
  assert.doesNotThrow(() => reserve('synthetic-b'));
});

test('a stale rotation tag does not replace a successful OCR reading of upright pixels', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15_000,
}, async (t) => {
  const sharp = require('sharp');
  const { parsearLineas } = require('../src/services/receiptParsing');
  const dir = await mkdtemp(path.join(tmpdir(), 'receipt-ocr-orientation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const upright = await sharp(path.join(__dirname, 'ticket-branch-synthetic.png')).jpeg({ quality: 85 }).toBuffer();
  const exif6 = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const stale = Buffer.concat([upright.subarray(0, 2), exif6, upright.subarray(2)]);
  assert.equal((await sharp(stale).metadata()).orientation, 6);
  assert.deepEqual(await sharp(stale).raw().toBuffer(), await sharp(upright).raw().toBuffer());
  const control = path.join(dir, 'upright.jpg');
  const tagged = path.join(dir, 'stale-tag.jpg');
  await writeFile(control, upright);
  await writeFile(tagged, stale);
  const expected = [{ texto: 'LECHE ENTERA', precio: 1.29 }, { texto: 'ARROZ REDONDO', precio: 2.15 }];
  assert.deepEqual(parsearLineas(await recognizeReceipt(control)), expected);
  assert.deepEqual(parsearLineas(await recognizeReceipt(tagged)), expected);
  assert.deepEqual(await readFile(tagged), stale);
});


test('an optional rotation shares the deadline and cannot erase known receipt evidence', async () => {
  const first = 'LIDL\nCALLE CIRCUITO FICTICIO 28\nFECHA DE COMPRA: 12.08.2026\n';
  const food = 'LECHE ENTERA 1,29\n';
  for (const [candidate, expected] of [
    [first + food, first + food], [food, first], [first.replace('28', '32') + food, first],
    [first.replace('12.08.2026', '13.08.2026') + food, first],
  ]) {
    const calls = [];
    const got = await retryWithoutReplacingEvidence(first, 61_000, () => 18_000, async (ms) => {
      calls.push(ms);
      return candidate;
    });
    assert.equal(got, expected);
    assert.deepEqual(calls, [43_000]);
  }
  let unexpected = 0;
  const never = async () => { unexpected++; throw Error('unexpected second read'); };
  assert.equal(await retryWithoutReplacingEvidence(first + food, 61_000, () => 18_000, never), first + food);
  assert.equal(await retryWithoutReplacingEvidence(first, 61_000, () => 59_001, never), first);
  assert.equal(unexpected, 0);
  assert.equal(await retryWithoutReplacingEvidence(first, 61_000, () => 18_000, async () => { throw Error('test deadline'); }), first);
});
