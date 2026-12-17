const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { parsearLineas } = require('../src/services/receiptParsing');

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 5;
const MAX_OUTPUT_BYTES = 256 * 1024;
const TIMEOUT_MS = 4000;

function runPoppler(command, args, input) {
  const { status, error, stdout } = spawnSync(command, args, {
    input,
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C' },
  });
  if (error?.code === 'ENOENT') throw new Error('Necesitas Poppler (pdfinfo y pdftotext).');
  if (error?.code === 'ETIMEDOUT' || error?.code === 'ENOBUFS') {
    throw new Error('No se leyó el PDF: excede los límites de tiempo o texto.');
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

function preview(file, { includeDraft = false } = {}) {
  const input = readLocalPdf(file);
  // Pass bytes on stdin, never as a shell argument or a URL.
  const info = runPoppler('pdfinfo', ['-'], input);
  const pageCount = Number(info.match(/^Pages:\s+(\d+)$/m)?.[1]);
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_PAGES) {
    throw new Error('Solo se admiten PDFs de entre 1 y 5 páginas.');
  }
  const text = runPoppler('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], input);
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

function main(args) {
  if (!args.length || args.length > 2 || (args.length === 2 && args[1] !== '--include-draft')) {
    console.error('Uso: node scripts/previewDigitalReceipt.js <archivo.pdf> [--include-draft]');
    return 1;
  }
  try {
    const result = preview(args[0], { includeDraft: args[1] === '--include-draft' });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    // Node filesystem errors may contain a path or filename with private data.
    console.error(error.code ? 'No se pudo abrir el PDF local.' : error.message);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { preview };
