const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { preview, previewScanned } = require('../scripts/previewDigitalReceipt');

const fixture = path.join(__dirname, 'ticket-digital-synthetic.pdf');
const available = ['pdfinfo', 'pdftotext'].every((command) => spawnSync(command, ['-v']).status === 0);

test('private PDF preview reads two lines without printing original text by default', {
  skip: !available && 'Install Poppler for the PDF test',
}, () => {
  const report = preview(fixture);
  assert.deepEqual(report, { source: 'pdf_local', status: 'review_required', pages: 1, suggested_items: 2, saved: false });
  assert.deepEqual(preview(fixture, { includeDraft: true }).draft, [
    { texto: 'LECHE ENTERA', precio: 1.29 },
    { texto: 'ARROZ REDONDO', precio: 2.15 },
  ]);
});

test('private PDF preview rejects non-PDF bytes and large inputs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'receipt-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'synthetic.pdf');
  await fs.writeFile(file, 'not a PDF');
  assert.throws(() => preview(file), /no es un PDF válido/);
  await fs.truncate(file, 5 * 1024 * 1024 + 1);
  assert.throws(() => preview(file), /5 MiB/);
});

// Assemble a synthetic document and compute offsets before writing its xref table.
function emptyPdf(pageCount) {
  const pages = Array.from({ length: pageCount }, (_, i) => 3 + i);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pageCount} /Kids [${pages.map((id) => `${id} 0 R`).join(' ')}] >>`,
    ...pages.map(() => '<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 100 100] >>'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('private PDF preview requests OCR if no text and rejects more than five pages', {
  skip: !available && 'Install Poppler for the PDF test',
}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'receipt-pages-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const blank = path.join(dir, 'blank.pdf');
  const long = path.join(dir, 'six-pages.pdf');
  await fs.writeFile(blank, emptyPdf(1));
  await fs.writeFile(long, emptyPdf(6));
  assert.equal(preview(blank).status, 'needs_ocr');
  assert.throws(() => preview(long), /entre 1 y 5 páginas/);
});


test('scanned PDF OCR is opt-in, bounded, and prints no provisional lines', {
  skip: (!available || spawnSync('pdftoppm', ['-v']).status !== 0) && 'Install Poppler for scanned PDF OCR',
  timeout: 15000,
}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'receipt-scan-page-limit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const scanned = path.join(__dirname, 'ticket-digital-scanned-synthetic.pdf');
  const beyond = path.join(dir, 'three-pages.pdf');
  await fs.writeFile(beyond, emptyPdf(3));
  assert.equal(preview(scanned).status, 'needs_ocr');
  assert.deepEqual(await previewScanned(scanned), {
    source: 'pdf_local_ocr', status: 'review_required', pages: 1, suggested_items: 2, saved: false, ocr: 'completed',
  });
  assert.deepEqual(await previewScanned(beyond), {
    source: 'pdf_local', status: 'needs_ocr', pages: 3, suggested_items: 0, saved: false, ocr: 'page_limit',
  });
  assert.deepEqual(await previewScanned(fixture), preview(fixture));
});

test('PDF CLI keeps the synthetic original untouched and leaves no local raster', {
  skip: (!available || spawnSync('pdftoppm', ['-v']).status !== 0) && 'Install Poppler for scanned PDF OCR',
  timeout: 18000,
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-cli-fixture-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scratch = path.join(root, 'scratch');
  await fs.mkdir(scratch);
  const stored = 'synthetic-private-name.pdf';
  const input = await fs.readFile(path.join(__dirname, 'ticket-digital-scanned-synthetic.pdf'));
  await fs.writeFile(path.join(root, stored), input, { mode: 0o600 });
  const script = path.join(__dirname, '..', 'scripts', 'previewDigitalReceipt.js');
  const call = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: root, env: { ...process.env, TMPDIR: scratch }, encoding: 'utf8', timeout: 14000,
  });
  const scan = call(stored, '--scan-ocr');
  assert.equal(scan.status, 0);
  assert.equal(scan.stderr, '');
  assert.deepEqual(JSON.parse(scan.stdout), {
    source: 'pdf_local_ocr', status: 'review_required', pages: 1, suggested_items: 2, saved: false, ocr: 'completed',
  });
  assert.deepEqual(await fs.readFile(path.join(root, stored)), input);
  assert.deepEqual((await fs.readdir(root)).sort(), ['scratch', stored]);
  assert.deepEqual(await fs.readdir(scratch), []);

  const missing = call('synthetic-missing-private-name.pdf');
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr.trim(), 'No se pudo abrir el PDF local.');
  assert.deepEqual(await fs.readdir(scratch), []);
});
