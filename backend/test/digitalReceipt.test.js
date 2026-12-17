const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { preview } = require('../scripts/previewDigitalReceipt');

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
