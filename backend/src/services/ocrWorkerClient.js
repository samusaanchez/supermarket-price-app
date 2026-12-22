const { execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { parsearCabecera, parsearLineas } = require('./receiptParsing');
const { promisify } = require('node:util');
const { resolveOcrLanguage } = require('./ocrLanguage');

const exec = promisify(execFile);
const WORKER_PATH = path.join(__dirname, 'ocrWorker.js');
const OCR_TIMEOUT_MS = 60_000;

async function recognizeReceipt(filePath, { timeoutMs = OCR_TIMEOUT_MS, beforeStart } = {}) {
  const langPath = await resolveOcrLanguage();
  const file = await stat(filePath).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!file?.isFile()) {
    const failure = new Error('No se encontró la foto del ticket');
    failure.code = 'OCR_FOTO_NO_ENCONTRADA';
    throw failure;
  }
  beforeStart?.();
  // One wall-clock allocation for both children; never replace an existing priced result.
  const deadline = performance.now() + timeoutMs;
  const first = await runWorker(filePath, langPath, timeoutMs);
  if (!/\.jpe?g$/i.test(filePath)) return first;
  return retryWithoutReplacingEvidence(first, deadline, performance.now.bind(performance),
    (remaining) => runWorker(filePath, langPath, remaining, ['--jpeg-rotation-only']));
}

async function retryWithoutReplacingEvidence(first, deadline, now, runRetry) {
  if (parsearLineas(first).length > 0) return first;
  const originalHeader = parsearCabecera(first);
  const remaining = Math.floor(deadline - now());
  if (remaining < 2000) return first;
  try {
    const candidate = await runRetry(remaining);
    if (!parsearLineas(candidate).length) return first;
    const candidateHeader = parsearCabecera(candidate);
    // Do not discard or splice together any recognized branch/date evidence.
    return Object.keys(originalHeader).every((key) =>
      originalHeader[key] == null || originalHeader[key] === candidateHeader[key]) ? candidate : first;
  } catch {
    // An optional second pass cannot erase the original reading.
    return first;
  }
}

async function runWorker(input, langPath, timeoutMs, extras = []) {
  try {
    const bytes = Buffer.isBuffer(input);
    const job = exec(process.execPath, ['--max-old-space-size=256', WORKER_PATH, bytes ? '--stdin' : input, langPath, ...extras], {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 256 * 1024,
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMPDIR: process.env.TMPDIR,
        HOME: process.env.HOME,
      },
    });
    if (bytes) {
      job.child.stdin.on('error', () => {}); // execFile reports the child failure or timeout.
      job.child.stdin.end(input);
    }
    return (await job).stdout;
  } catch (error) {
    const failure = new Error('No se completó la lectura del ticket');
    failure.code = error.killed && error.signal === 'SIGKILL' ? 'OCR_TIEMPO_AGOTADO' : 'ERROR_OCR';
    throw failure;
  }
}

async function recognizeReceiptBuffer(png, { timeoutMs = OCR_TIMEOUT_MS } = {}) {
  if (!Buffer.isBuffer(png) || png.length > 4 * 1024 * 1024 || png.length < 33 ||
      !png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
      png.readUInt32BE(16) === 0 || png.readUInt32BE(16) > 1600 ||
      png.readUInt32BE(20) === 0 || png.readUInt32BE(20) > 1600) {
    const error = new Error('La imagen del PDF excede los límites de OCR');
    error.code = 'OCR_IMAGEN_INVALIDA';
    throw error;
  }
  return runWorker(png, await resolveOcrLanguage(), timeoutMs);
}

module.exports = { recognizeReceipt, recognizeReceiptBuffer, retryWithoutReplacingEvidence };
