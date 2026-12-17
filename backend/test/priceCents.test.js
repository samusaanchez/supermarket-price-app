const assert = require('node:assert/strict');
const { test } = require('node:test');
const { toCents, fromCents } = require('../src/services/priceCents');

test('cents round-trip and multiply decimal prices without floating point', () => {
  assert.equal(toCents('0.01'), 1n);
  assert.equal(toCents('1.2'), 120n);
  assert.equal(fromCents(0n), '0.00');
  assert.equal(fromCents(toCents('0.10') * 3n + toCents('1.25') * 2n), '2.80');
  assert.equal(fromCents(toCents('9999.99') * 999n), '9989990.01');
  assert.throws(() => toCents('1.235'), /Unexpected decimal/);
});
