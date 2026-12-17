const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Client } = require('pg');
const { matchingRows, matchRows, MAX_LINES } = require('../src/services/receiptMatching');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('matching validates the whole request and preserves manual prices and order', () => {
  assert.equal(matchingRows(), null);
  assert.equal(matchingRows({ lineas: [null] }), null);
  assert.equal(matchingRows({ lineas: [{ texto: 'x', precio: {} }] }), null);
  assert.equal(matchingRows({ lineas: [{ texto: 'x'.repeat(1001) }] }), null);
  assert.equal(matchingRows({ lineas: Array(MAX_LINES + 1).fill({ texto: 'x' }) }), null);
  assert.deepEqual(matchingRows({ lineas: [{ texto: ' LECHE ', precio: 0 }, { texto: '', precio: null }] }),
    [{ texto: 'LECHE', precio: 0 }, { texto: '', precio: null }]);
});

test('matching limits and sorts equal candidates visibly for review', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE productos (
    id uuid PRIMARY KEY, nombre text, marca text, tamano text, presentacion text, variante text
  ); SET search_path TO pg_temp, public, pg_catalog;`);
  for (const i of [4, 2, 3, 1]) {
    await client.query('INSERT INTO productos VALUES ($1,$2,$3,$4,$5,$6)',
      [`00000000-0000-0000-0000-00000000000${i}`, 'LECHE', 'MARCA', '1 L', 'BRIK', String(i)]);
  }
  let count = 0;
  const wrapped = { query: (...args) => { count++; return client.query(...args); } };
  const lineas = matchingRows({ lineas: [
    { texto: 'LECHE MARCA', precio: 1.25 }, { texto: 'x' }, { texto: 'LECHE MARCA', precio: 1.55 }, { texto: 'TOMATE' },
  ] });
  const res = await matchRows(wrapped, lineas);
  assert.equal(count, 1);
  assert.deepEqual(res.map((row) => row.clasificacion), ['revisar', 'sin_match', 'revisar', 'sin_match']);
  assert.deepEqual(res[0].candidatos.map((row) => row.variante), ['1', '2', '3']);
  assert.equal(res[2].precio, 1.55);
  assert.deepEqual(res[2].candidatos, res[0].candidatos);
  await client.query(`DELETE FROM productos WHERE variante <> '1'`);
  assert.equal((await matchRows(wrapped, lineas))[0].clasificacion, 'auto');

  // A unique accent-normalized exact label and a shorter OCR reading should
  // not carry the same certainty just because there is only one candidate.
  await client.query('INSERT INTO productos VALUES ($1,$2,$3,$4,$5,$6)',
    ['00000000-0000-0000-0000-000000000010', 'CAFÉ', 'AURORA', '250 g', 'PAQUETE', 'molido']);
  const coffeeLines = matchingRows({ lineas: [
    { texto: ' cafe aurora ', precio: 1.29 },
    { texto: 'CAFÉ AUR', precio: 0.95 },
    { texto: 'FRUTA INEXISTENTE', precio: null },
  ] });
  const coffee = await matchRows(wrapped, coffeeLines);
  assert.deepEqual(coffee.map((row) => row.clasificacion), ['auto', 'revisar', 'sin_match']);
  assert.deepEqual(coffee.map((row) => row.precio), [1.29, 0.95, null]);
  assert.equal(coffee[0].similitud_top, 1);
  assert.ok(coffee[1].similitud_top >= 0.4 && coffee[1].similitud_top < 0.8);
  assert.equal(coffee[1].candidatos[0].id, coffee[0].candidatos[0].id);
  assert.deepEqual(coffee[2].candidatos, []);
});
