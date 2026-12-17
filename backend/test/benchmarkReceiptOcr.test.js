const assert = require('node:assert/strict');
const { test } = require('node:test');
const { score } = require('../scripts/benchmarkReceiptOcr');

test('OCR benchmark separates wrong amounts from missing or extra products', () => {
  assert.deepEqual(score([]), { exactas: 0, importes_incorrectos: 0, omitidas: 2, extras: 0 });
  assert.deepEqual(score([{ texto: 'leche entera ', precio: 1.19 }, { texto: 'otro', precio: 2 }]),
    { exactas: 0, importes_incorrectos: 1, omitidas: 1, extras: 1 });
  assert.deepEqual(score([{ texto: 'LECHE ENTERA', precio: 1.29 }, { texto: 'ARROZ REDONDO', precio: 2.15 },
    { texto: 'LECHE ENTERA', precio: 1.29 }]), { exactas: 2, importes_incorrectos: 0, omitidas: 0, extras: 1 });
});
