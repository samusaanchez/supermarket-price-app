const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('quantity writes reject malformed values and preserve the rest of the list', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-list-quantity-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE listas_compra (id uuid PRIMARY KEY, usuario_id uuid, updated_at timestamptz);
    CREATE TEMP TABLE lista_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lista_id uuid,
      producto_id uuid, cantidad int NOT NULL, UNIQUE (lista_id, producto_id));
    SET search_path TO pg_temp, pg_catalog;`);
  const owner = randomUUID();
  const list = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  const productC = randomUUID();
  await client.query("INSERT INTO listas_compra VALUES ($1,$2,'2026-12-01T00:00Z')", [list, owner]);
  await client.query('INSERT INTO lista_items VALUES ($1,$2,$3,2),($4,$2,$5,7)', [itemA, list, productA, itemB, productB]);
  const snapshot = async () => (await client.query('SELECT id, producto_id, cantidad FROM lista_items ORDER BY id')).rows;
  const before = await snapshot();
  const touched = async () => (await client.query('SELECT updated_at FROM listas_compra WHERE id = $1', [list])).rows[0].updated_at;
  const timeBefore = await touched();
  const queries = t.mock.method(pool, 'query', (...args) => client.query(...args));
  const connects = t.mock.method(pool, 'connect', async () => ({ query: (...args) => client.query(...args), release() {} }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const ownerUrl = `http://127.0.0.1:${server.address().port}/api/v1/listas/${list}`;
  const root = `${ownerUrl}/items`;
  const unauthorized = await fetch(`${ownerUrl}/comparar`);
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
  function request(method, body, user = owner) {
    const headers = { Authorization: `Bearer ${signAccessToken(user)}`, 'Content-Type': 'application/json' };
    return fetch(method === 'PATCH' ? `${root}/${itemA}` : root, { method, body: JSON.stringify(body), headers });
  }
  for (const invalid of [1.5, '1.5', 0, 1000, '12x', '1e2', '001', '2\n', [2], {}, null, true]) {
    for (const method of ['POST', 'PATCH']) {
      const response = await request(method, { producto_id: productC, cantidad: invalid });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, 'CANTIDAD_INVALIDA');
    }
  }
  for (const value of [undefined, {}, [], { producto_id: productA }]) {
    const response = await request('PATCH', value);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'CANTIDAD_INVALIDA');
  }
  assert.equal(queries.mock.callCount(), 0);
  assert.equal(connects.mock.callCount(), 0);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await touched(), timeBefore);

  const denied = await request('PATCH', { cantidad: 1 }, randomUUID());
  assert.equal(denied.status, 404);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await touched(), timeBefore);
  for (const [quantity, result] of [['1', 1], [999, 999]]) {
    const response = await request('PATCH', { cantidad: quantity });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).item, { id: itemA, cantidad: result });
    assert.equal((await snapshot()).find((row) => row.id === itemB).cantidad, 7);
  }
  const add = await request('POST', { producto_id: productC });
  assert.equal(add.status, 201);
  assert.equal(add.headers.get('cache-control'), 'no-store');
  assert.equal((await add.json()).item.cantidad, 1);
  const increment = await request('POST', { producto_id: productC, cantidad: '3' });
  assert.equal(increment.status, 201);
  assert.equal((await increment.json()).item.cantidad, 4);
  assert.deepEqual((await snapshot()).filter((row) => row.id === itemA || row.id === itemB)
    .map(({ id, cantidad }) => [id, cantidad]).sort(), [[itemA, 999], [itemB, 7]].sort());
});
