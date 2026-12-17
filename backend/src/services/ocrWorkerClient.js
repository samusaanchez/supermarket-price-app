const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { resolveOcrLanguage } = require('./ocrLanguage');

const exec = promisify(execFile);
const WORKER_PATH = path.join(__dirname, 'ocrWorker.js');
const OCR_TIMEOUT_MS = 60_000;

async function recognizeReceipt(filePath, timeoutMs = OCR_TIMEOUT_MS) {
  const langPath = await resolveOcrLanguage();
  try {
    const { stdout } = await exec(process.execPath, ['--max-old-space-size=256', WORKER_PATH, filePath, langPath], {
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
    return stdout;
  } catch (error) {
    const failure = new Error('No se completó la lectura del ticket');
    failure.code = error.killed && error.signal === 'SIGKILL' ? 'OCR_TIEMPO_AGOTADO' : 'ERROR_OCR';
    throw failure;
  }
}

module.exports = { recognizeReceipt };
