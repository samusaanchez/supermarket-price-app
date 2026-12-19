const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('catalog search and listings keep global, active and inactive branches distinct', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con PostgreSQL de pruebas, pg_trgm y unaccent',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-catalog-search-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const db = new Client({ connectionString: DB });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE productos (id text, nombre text, marca text, tamano text, presentacion text,
      variante text, cantidad_valor numeric, cantidad_unidad text, categoria_id int,
      foto_url text, confianza_promedio numeric);
    CREATE TEMP TABLE supermercados (id int, activo boolean);
    CREATE TEMP TABLE fotos (producto_id text, url text, estado text,
      votos_positivos int, votos_negativos int, created_at timestamptz);
    CREATE TEMP TABLE valoraciones (producto_id text, calidad int, precio int);
    CREATE TEMP TABLE precios (producto_id text, precio numeric, supermercado_id int, fecha_actualizacion timestamptz);
    SET search_path TO pg_temp, public;
    INSERT INTO supermercados VALUES (10,true), (20,true), (30,true), (40,false);
    INSERT INTO productos (id, nombre, marca, variante) VALUES ('a','TÉ','','Negro'), ('b','TE','','Verde');
    INSERT INTO precios (producto_id, precio, supermercado_id, fecha_actualizacion) VALUES
      ('a',1.35,10,'2026-01-01'), ('b',2.40,20,'2026-01-02'), ('a',0.01,40,'2026-01-01');
  `);
  const calls = t.mock.method(pool, 'query', (...args) => db.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const headers = { Authorization: `Bearer ${signAccessToken(randomUUID())}` };
  const url = `http://127.0.0.1:${server.address().port}/api/v1/productos/buscar`;
  const get = (query, auth = headers) => fetch(`${url}?${query}`, { headers: auth });
  const guest = await get('q=te', {});
  assert.equal(guest.status, 401);
  assert.equal(guest.headers.get('cache-control'), 'no-store');
  for (const [query, code] of [
    ['', 'QUERY_CORTA'], ['q=t', 'QUERY_CORTA'], ['q=te&q=ta', 'QUERY_INVALIDA'],
    [`q=${'x'.repeat(201)}`, 'QUERY_INVALIDA'],
    ['q=te&supermercado_id=', 'SUPERMERCADO_INVALIDO'],
    ['q=te&supermercado_id=10.5', 'SUPERMERCADO_INVALIDO'],
    ['q=te&supermercado_id=2147483648', 'SUPERMERCADO_INVALIDO'],
    ['q=te&supermercado_id=10&supermercado_id=20', 'SUPERMERCADO_INVALIDO'],
  ]) {
    const response = await get(query);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).error.code, code);
  }
  assert.equal(calls.mock.callCount(), 0);
  const global = await get('q=%20t%C3%A9%20');
  assert.equal(global.status, 200);
  assert.equal(global.headers.get('cache-control'), 'no-store');
  const globalBody = await global.json();
  assert.equal(globalBody.query, 'té');
  assert.deepEqual(globalBody.productos.map(row => [row.id, row.precio_actual]).sort(), [['a', null], ['b', null]]);
  for (const [branch, product, amount] of [[10, 'a', 1.35], [20, 'b', 2.40]]) {
    const scoped = await get(`q=te&supermercado_id=${branch}`);
    assert.equal(scoped.status, 200);
    assert.deepEqual((await scoped.json()).productos.map(row => [row.id, Number(row.precio_actual)]), [[product, amount]]);
  }
  const empty = await get('q=te&supermercado_id=30');
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).productos, []);
  const inactive = await get('q=te&supermercado_id=40');
  assert.equal(inactive.status, 200);
  assert.deepEqual((await inactive.json()).productos, []);
  const catalog = (query) => fetch(`${url.slice(0, -'/buscar'.length)}?${query}`, { headers });
  for (const [branch, ids] of [['10', ['a']], ['30', []], ['40', []], ['99', []]]) {
    const page = await catalog(`supermercado_id=${branch}`);
    assert.equal(page.status, 200);
    const { productos, paginacion } = await page.json();
    assert.deepEqual(productos.map(row => row.id), ids);
    assert.equal(paginacion.total, ids.length);
  }
  const globalPage = await catalog('');
  assert.equal(globalPage.status, 200);
  assert.deepEqual((await globalPage.json()).productos.map(row => [row.id, row.precio_actual]).sort(), [['a', null], ['b', null]]);
  const queriesBeforeInvalid = calls.mock.callCount();
  const invalidBranchOnList = await catalog('supermercado_id=10.5');
  assert.equal(invalidBranchOnList.status, 400);
  assert.equal((await invalidBranchOnList.json()).error.code, 'SUPERMERCADO_INVALIDO');
  assert.equal(calls.mock.callCount(), queriesBeforeInvalid);

  // Accent/case normalization applies to the brand as well as the product.
  await db.query(`INSERT INTO productos (id, nombre, marca) VALUES ('c','GALLETAS','CAFÉ ÁMBAR');
    INSERT INTO precios (producto_id, precio, supermercado_id, fecha_actualizacion)
      VALUES ('c',3.15,10,'2026-04-15');`);
  for (const query of ['cafe ambar', ' CAFÉ Ámbar ']) {
    const response = await get(`q=${encodeURIComponent(query)}`);
    assert.equal(response.status, 200);
    const { productos } = await response.json();
    assert.deepEqual(productos.map(({ id, precio_actual }) => [id, precio_actual]), [['c', null]]);
  }
  const inBranch = await get('q=cafe%20ambar&supermercado_id=10');
  assert.equal(inBranch.status, 200);
  assert.deepEqual((await inBranch.json()).productos.map(({ id, precio_actual }) => [id, Number(precio_actual)]), [['c', 3.15]]);
  const otherBranch = await get('q=cafe%20ambar&supermercado_id=20');
  assert.equal(otherBranch.status, 200);
  assert.deepEqual((await otherBranch.json()).productos, []);
  // A close alternative can still be suggested, but keeps its own ID, brand,
  // branch-specific price and observation date.
  await db.query(`INSERT INTO productos (id, nombre, marca) VALUES
      ('d','BEBIDA DE LIMÓN SIN AZÚCAR','SIERRA LÚNA'), ('e','BEBIDA DE LIMÓN SIN AZÚCAR','SIERRA LOMA');
    INSERT INTO precios (producto_id, precio, supermercado_id, fecha_actualizacion) VALUES
      ('d',2.20,10,'2026-04-15T09:00:00Z'), ('e',2.85,10,'2026-04-13T09:00:00Z'),
      ('e',1.90,20,'2026-04-17T09:00:00Z');`);
  const brandSearch = `q=${encodeURIComponent('bebida de limon sin azucar sierra luna')}`;
  const resultRows = async (params) => {
    const response = await get(params);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).productos.map(({ id, marca, precio_actual, fecha_precio }) =>
      [id, marca, precio_actual === null ? null : Number(precio_actual), fecha_precio]);
  };
  assert.deepEqual(await resultRows(brandSearch), [
    ['d', 'SIERRA LÚNA', null, null], ['e', 'SIERRA LOMA', null, null],
  ]);
  assert.deepEqual(await resultRows(`${brandSearch}&supermercado_id=10`), [
    ['d', 'SIERRA LÚNA', 2.20, '2026-04-15T09:00:00.000Z'], ['e', 'SIERRA LOMA', 2.85, '2026-04-13T09:00:00.000Z'],
  ]);
  assert.deepEqual(await resultRows(`${brandSearch}&supermercado_id=20`), [
    ['e', 'SIERRA LOMA', 1.90, '2026-04-17T09:00:00.000Z'],
  ]);

  const dateOnly = await get('q=15%2F04%2F2026');
  assert.equal(dateOnly.status, 200);
  assert.deepEqual((await dateOnly.json()).productos, []);
});
