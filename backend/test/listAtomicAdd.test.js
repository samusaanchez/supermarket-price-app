const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client, Pool } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('list item changes commit the owned item and list timestamp together', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-list-atomic-add-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  // Separate schema allows both HTTP requests to use real database connections.
  const id = `test_list_add_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: DB });
  await admin.connect();
  const scoped = new Pool({ connectionString: DB, options: `-c search_path=${id},pg_catalog`, max: 4 });
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await scoped.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${id} CASCADE`);
    await admin.end();
  });
  await admin.query(`CREATE SCHEMA ${id}`);
  await scoped.query(`
    CREATE TABLE listas_compra (id uuid PRIMARY KEY, usuario_id uuid NOT NULL, updated_at timestamptz);
    CREATE TABLE productos (id uuid PRIMARY KEY);
    CREATE TABLE lista_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      lista_id uuid REFERENCES listas_compra(id) ON DELETE CASCADE,
      producto_id uuid REFERENCES productos(id) ON DELETE CASCADE,
      cantidad int CHECK (cantidad BETWEEN 1 AND 999), UNIQUE (lista_id,producto_id));
  `);
  let race;
  const queries = t.mock.method(pool, 'query', (...args) => {
    const result = scoped.query(...args);
    if (race && args[1]?.[2] === race.itemId && ++race.pending === 2) race.bothSubmitted();
    return result;
  });
  const owner = randomUUID();
  const list = randomUUID();
  const otherList = randomUUID();
  const product = randomUUID();
  const originalTimestamp = '2000-01-01T00:00:00.000Z';
  await scoped.query(`INSERT INTO listas_compra VALUES ($1,$2,$5),($3,$4,$5)`,
    [list, owner, otherList, randomUUID(), originalTimestamp]);
  await scoped.query('INSERT INTO productos VALUES ($1)', [product]);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1/listas`;
  const submit = (lista, producto, cantidad) => fetch(`${root}/${lista}/items`, {
    method: 'POST', headers: { Authorization: `Bearer ${signAccessToken(owner)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ producto_id: producto, cantidad }),
  });
  const foreign = await submit(otherList, product, 1);
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).error.code, 'NO_ENCONTRADO');
  const missing = await submit(list, randomUUID(), 1);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'PRODUCTO_NO_EXISTE');
  assert.equal((await scoped.query('SELECT * FROM lista_items')).rowCount, 0);

  const requests = await Promise.all([submit(list, product, 400), submit(list, product, 500)]);
  for (const response of requests) {
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  const [one, two] = await Promise.all(requests.map(async response => (await response.json()).item));
  assert.equal(one.id, two.id);
  assert.equal(Math.max(one.cantidad, two.cantidad), 900);
  const capped = await submit(list, product, 150);
  assert.equal((await capped.json()).item.cantidad, 999);
  const changed = await scoped.query(`SELECT id,updated_at FROM listas_compra WHERE id IN ($1,$2)`, [list, otherList]);
  assert.notEqual(changed.rows.find(x => x.id === list).updated_at.toISOString(), originalTimestamp);
  assert.equal(changed.rows.find(x => x.id === otherList).updated_at.toISOString(), originalTimestamp);
  assert.equal(queries.mock.callCount(), 5);

  // Force the final timestamp update to fail and verify no item change survives it.
  const nextProduct = randomUUID();
  await scoped.query('INSERT INTO productos VALUES ($1)', [nextProduct]);
  const change = (method, lista, item, cantidad) => fetch(`${root}/${lista}/items/${item}`, {
    method, headers: { Authorization: `Bearer ${signAccessToken(owner)}`, 'Content-Type': 'application/json' },
    ...(method === 'PATCH' ? { body: JSON.stringify({cantidad}) } : {}),
  });
  const denied = await change('PATCH', otherList, one.id, 5);
  assert.equal(denied.status, 404);
  const updated = await change('PATCH', list, one.id, 998);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).item.cantidad, 998);

  await scoped.query("ALTER TABLE listas_compra ADD CONSTRAINT reject_new_timestamp CHECK (updated_at = '2000-01-01T00:00Z') NOT VALID");
  const aborted = await submit(list, nextProduct, 1);
  assert.equal(aborted.status, 500);
  assert.equal((await scoped.query('SELECT id FROM lista_items WHERE producto_id = $1', [nextProduct])).rowCount, 0);
  const abortedEdit = await change('PATCH', list, one.id, 123);
  const abortedDelete = await change('DELETE', list, one.id);
  assert.equal(abortedEdit.status, 500);
  assert.equal(abortedDelete.status, 500);
  assert.equal((await scoped.query('SELECT cantidad FROM lista_items WHERE id = $1', [one.id])).rows[0].cantidad, 998);
  await scoped.query('ALTER TABLE listas_compra DROP CONSTRAINT reject_new_timestamp');
  assert.equal((await change('DELETE', list, one.id)).status, 204);
  assert.equal((await scoped.query('SELECT id FROM lista_items WHERE id = $1', [one.id])).rowCount, 0);

  // Keep the two HTTP writes overlapping behind a real PostgreSQL parent lock.
  const target = randomUUID();
  const untouched = randomUUID();
  await scoped.query('INSERT INTO lista_items VALUES ($1,$3,$5,2),($2,$4,$5,4)',
    [target, untouched, list, otherList, product]);
  await admin.query('BEGIN');
  let competing;
  let timer;
  try {
    await admin.query(`SELECT id FROM ${id}.listas_compra WHERE id = $1 FOR UPDATE`, [list]);
    const submitted = new Promise((resolve) => { race = { itemId: target, pending: 0, bothSubmitted: resolve }; });
    competing = Promise.all([change('PATCH', list, target, 5), change('DELETE', list, target)]);
    await Promise.race([submitted, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('No se enviaron ambas mutaciones de la prueba')), 5000);
    })]);
  } finally {
    clearTimeout(timer);
    race = null;
    await admin.query('ROLLBACK');
  }
  const [patch, remove] = await competing;
  assert.equal(remove.status, 204);
  assert.ok([200, 404].includes(patch.status));
  if (patch.status === 200) assert.equal((await patch.json()).item.cantidad, 5);
  else assert.equal((await patch.json()).error.code, 'NO_ENCONTRADO');
  assert.deepEqual((await scoped.query('SELECT id, cantidad FROM lista_items WHERE producto_id = $1', [product])).rows,
    [{ id: untouched, cantidad: 4 }]);
  const unrelated = await scoped.query('SELECT updated_at FROM listas_compra WHERE id = $1', [otherList]);
  assert.equal(unrelated.rows[0].updated_at.toISOString(), originalTimestamp);

  await t.test('a late mutation for a removed line cannot modify the re-added product', async () => {
    const addAgain = await submit(list, product, 3);
    assert.equal(addAgain.status, 201);
    const { item: replacement } = await addAgain.json();
    assert.notEqual(replacement.id, target);
    // Make an accidental timestamp update observable without sleeping.
    await scoped.query('UPDATE listas_compra SET updated_at = $2 WHERE id = $1', [list, originalTimestamp]);
    for (const method of ['PATCH', 'DELETE']) {
      const stale = await change(method, list, target, 9);
      assert.equal(stale.status, 404);
      assert.equal(stale.headers.get('cache-control'), 'no-store');
      assert.equal((await stale.json()).error.code, 'NO_ENCONTRADO');
    }
    assert.deepEqual((await scoped.query('SELECT id, cantidad FROM lista_items WHERE lista_id = $1', [list])).rows,
      [{ id: replacement.id, cantidad: 3 }]);
    const parent = await scoped.query('SELECT updated_at FROM listas_compra WHERE id = $1', [list]);
    assert.equal(parent.rows[0].updated_at.toISOString(), originalTimestamp);
  });

});
