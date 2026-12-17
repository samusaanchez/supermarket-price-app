const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { parsearLineas } = require('../src/services/receiptParsing');
const { recognizeReceiptBuffer } = require('../src/services/ocrWorkerClient');

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 5;
const MAX_OUTPUT_BYTES = 256 * 1024;
const TIMEOUT_MS = 4000;

function runPoppler(command, args, input, { binary = false } = {}) {
  const { status, error, stdout } = spawnSync(command, args, {
    input,
    encoding: binary ? 'buffer' : 'utf8',
    maxBuffer: binary ? 4 * 1024 * 1024 : MAX_OUTPUT_BYTES,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C' },
  });
  if (error?.code === 'ENOENT') throw new Error('Necesitas Poppler (pdfinfo, pdftotext y pdftoppm para OCR).');
  if (error?.code === 'ETIMEDOUT' || error?.code === 'ENOBUFS') {
    throw new Error('No se leyó el PDF: excede los límites de tiempo o tamaño de salida.');
  }
  if (error || status !== 0) throw new Error('PDF ilegible, protegido o no compatible.');
  return stdout;
}

function readLocalPdf(file) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_PDF_BYTES) throw new Error('Solo se admite un PDF local de hasta 5 MiB.');
    const input = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < input.length) {
      const n = fs.readSync(fd, input, offset, input.length - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    if (offset !== stat.size || input.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('El archivo no es un PDF válido o cambió durante la lectura.');
    }
    return input.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function inspectPdf(file) {
  const input = readLocalPdf(file);
  // Pass bytes on stdin, never as a shell argument or a URL.
  const info = runPoppler('pdfinfo', ['-'], input);
  const pageCount = Number(info.match(/^Pages:\s+(\d+)$/m)?.[1]);
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_PAGES) {
    throw new Error('Solo se admiten PDFs de entre 1 y 5 páginas.');
  }
  const text = runPoppler('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], input);
  return { input, pageCount, text };
}

function baseReport(text, pageCount, includeDraft = false) {
  const lines = parsearLineas(text);
  const result = {
    source: 'pdf_local',
    status: lines.length ? 'review_required' : (text.trim() ? 'no_candidates' : 'needs_ocr'),
    pages: pageCount,
    suggested_items: lines.length,
    saved: false,
  };
  if (includeDraft) result.draft = lines;
  return result;
}

function preview(file, { includeDraft = false } = {}) {
  const { pageCount, text } = inspectPdf(file);
  return baseReport(text, pageCount, includeDraft);
}

async function previewScanned(file) {
  const { input, pageCount, text } = inspectPdf(file);
  const unchanged = baseReport(text, pageCount);
  if (text.trim()) return unchanged;
  if (pageCount > 2) return { ...unchanged, ocr: 'page_limit' };
  let count = 0;
  try {
    for (let page = 1; page <= pageCount; page++) {
      // The original bytes go in and the raster gets piped to OCR from memory.
      const png = runPoppler('pdftoppm', ['-f', String(page), '-l', String(page), '-scale-to', '1600',
        '-gray', '-hide-annotations', '-png', '-singlefile', '-'], input, { binary: true });
      count += parsearLineas(await recognizeReceiptBuffer(png, { timeoutMs: 10_000 })).length;
    }
  } catch {
    return { ...unchanged, ocr: 'unavailable' };
  }
  return { ...unchanged, source: 'pdf_local_ocr', status: count ? 'review_required' : 'no_candidates',
    suggested_items: count, ocr: 'completed' };
}

async function main(args) {
  if (!args.length || args.length > 2 || (args.length === 2 && !['--include-draft', '--scan-ocr'].includes(args[1]))) {
    console.error('Uso: node scripts/previewDigitalReceipt.js <archivo.pdf> [--include-draft | --scan-ocr]');
    return 1;
  }
  try {
    const result = args[1] === '--scan-ocr' ? await previewScanned(args[0]) : preview(args[0], { includeDraft: args[1] === '--include-draft' });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    // Node filesystem errors may contain a path or filename with private data.
    console.error(error.code ? 'No se pudo abrir el PDF local.' : error.message);
    return 1;
  }
}

if (require.main === module) main(process.argv.slice(2)).then((status) => { process.exitCode = status; });

module.exports = { preview, previewScanned };
