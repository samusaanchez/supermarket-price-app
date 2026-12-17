const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('nearby stores validates coordinates and handles the exact location', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-map-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const db = new Client({ connectionString: DB });
  await db.connect();
  t.after(() => db.end());
  await db.query(`CREATE TEMP TABLE supermercados (id int, nombre text, cadena text, lat numeric, lng numeric,
    direccion text, horario text, activo boolean); SET search_path TO pg_temp, pg_catalog;
    INSERT INTO supermercados (id, nombre, lat, lng, activo) VALUES
      (1, 'A', 12.345, 23.456, true), (2, 'B', 12.346, 23.455, true), (3, 'C', 12.345, 23.456, false);`);
  const queries = t.mock.method(pool, 'query', (...args) => db.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const auth = { Authorization: `Bearer ${signAccessToken(randomUUID())}` };
  const list = (suffix = '') => fetch(`http://127.0.0.1:${server.address().port}/api/v1/supermercados${suffix}`, { headers: auth });
  for (const input of ['?lat=12.345', '?lat=91&lng=23.456', '?lat=12.345&lng=181', '?lat=12.345x&lng=23.456', '?radio=10', '?lat=0&lng=0&radio=-1']) {
    const response = await list(input);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(queries.mock.callCount(), 0);
  const all = await list();
  assert.deepEqual((await all.json()).supermercados.map((row) => row.id), [1, 2]);
  const there = await list('?lat=12.345&lng=23.456&radio=0');
  assert.equal(there.status, 200);
  assert.deepEqual((await there.json()).supermercados.map((row) => [row.id, row.distancia_km]), [[1, 0]]);
});
