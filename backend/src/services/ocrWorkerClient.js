const { execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const path = require('node:path');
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
  return runWorker(filePath, langPath, timeoutMs);
}

async function runWorker(input, langPath, timeoutMs) {
  try {
    const bytes = Buffer.isBuffer(input);
    const job = exec(process.execPath, ['--max-old-space-size=256', WORKER_PATH, bytes ? '--stdin' : input, langPath], {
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

module.exports = { recognizeReceipt, recognizeReceiptBuffer };
