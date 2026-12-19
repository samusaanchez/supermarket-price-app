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

test('the full line limit preserves blank and repeated entries without padding the lookup', async () => {
  const empty = matchingRows({ lineas: [{ texto: '  ', precio: 1.25 }, { texto: 'X' }] });
  assert.deepEqual(await matchRows({ query() { assert.fail('No searchable line'); } }, empty), [
    { texto: '', precio: 1.25, clasificacion: 'sin_match', similitud_top: 0, candidatos: [] },
    { texto: 'X', precio: null, clasificacion: 'sin_match', similitud_top: 0, candidatos: [] },
  ]);

  const candidate = { id: '00000000-0000-0000-0000-000000000010', nombre: 'LECHE', marca: 'NUBE', similitud: 1 };
  const input = Array.from({ length: MAX_LINES }, (_, index) => {
    const texto = ['  LECHE NUBE ', 'X', '  '][index % 3];
    return { texto, precio: index % 2 ? null : 1 + index / 100 };
  });
  input[MAX_LINES - 1] = { texto: ' ARROZ LUNA ', precio: 2.15 };
  const lines = matchingRows({ lineas: input });
  let calls = 0;
  const results = await matchRows({
    async query(_sql, params) {
      calls++;
      assert.deepEqual(params, [['LECHE NUBE', 'ARROZ LUNA']]);
      return { rows: [{ texto: 'LECHE NUBE', ...candidate }] };
    },
  }, lines);
  assert.equal(calls, 1);
  assert.deepEqual(results, input.map(({ texto: raw, precio }) => {
    const texto = raw.trim();
    return texto === 'LECHE NUBE'
      ? { texto, precio, clasificacion: 'auto', similitud_top: 1, candidatos: [candidate] }
      : { texto, precio, clasificacion: 'sin_match', similitud_top: 0, candidatos: [] };
  }));
});

test('normalized matches preserve each original receipt line and price', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE productos (
    id uuid PRIMARY KEY, nombre text, marca text, tamano text, presentacion text, variante text
  ); SET search_path TO pg_temp, public, pg_catalog;
  INSERT INTO productos VALUES
    ('00000000-0000-0000-0000-000000000010','CAFÉ','AURORA','250 g','BOLSA','molido'),
    ('00000000-0000-0000-0000-000000000011','CAFÉ','AURORA','1 kg','BOLSA','grano');`);
  let count = 0;
  const wrapped = { query: (...args) => { count++; return client.query(...args); } };
  const lines = matchingRows({ lineas: [
    { texto: 'Café Aurora', precio: 1.20 }, { texto: 'CAFE AURORA', precio: 1.45 },
    { texto: 'café aurora', precio: null }, { texto: 'CAFÉ AUR', precio: 0.95 },
    { texto: 'CAFE AURORA', precio: 2.05 }, { texto: 'PAN NUBE', precio: null },
  ] });
  const results = await matchRows(wrapped, lines);
  assert.equal(count, 1);
  assert.deepEqual(results.map(({ texto, precio }) => [texto, precio]),
    [['Café Aurora', 1.20], ['CAFE AURORA', 1.45], ['café aurora', null],
      ['CAFÉ AUR', 0.95], ['CAFE AURORA', 2.05], ['PAN NUBE', null]]);
  for (const index of [0, 1, 2, 4]) {
    assert.equal(results[index].clasificacion, 'revisar');
    assert.equal(results[index].similitud_top, 1);
    assert.deepEqual(results[index].candidatos.map(({ tamano }) => tamano), ['250 g', '1 kg']);
  }
  assert.equal(results[3].clasificacion, 'revisar');
  assert.ok(results[3].similitud_top < 1);
  assert.deepEqual(results[5].candidatos, []);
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
});

test('candidate confidence keeps exact boundaries and does not promote a tied top score', async () => {
  const cases = [
    ['FRUTA FICTICIA A', [0.3999], 'sin_match'],
    ['FRUTA FICTICIA B', ['0.4'], 'revisar'],
    ['FRUTA FICTICIA C', [0.7999], 'revisar'],
    ['FRUTA FICTICIA D', ['0.8', 0.7999], 'auto'],
    ['FRUTA FICTICIA E', [0.8, '0.8'], 'revisar'],
    ['FRUTA FICTICIA F', [], 'sin_match'],
  ];
  const lineas = matchingRows({ lineas: cases.map(([texto], i) => ({ texto, precio: 1 + i / 100 })) });
  const rows = cases.flatMap(([texto, scores]) => scores.map((similitud, i) => ({
    texto, id: `00000000-0000-0000-0000-00000000000${i + 1}`, nombre: 'Fruta ficticia', similitud,
  })));
  const results = await matchRows({ query: async () => ({ rows }) }, lineas);
  assert.deepEqual(results.map(({ texto, precio }) => ({ texto, precio })), lineas);
  assert.deepEqual(results.map(({ clasificacion, similitud_top }) => [clasificacion, similitud_top]),
    cases.map(([, scores, clasificacion]) => [clasificacion, Number(scores[0] ?? 0)]));
  assert.deepEqual(results[4].candidatos.map(({ similitud }) => similitud), [0.8, '0.8']);
});
