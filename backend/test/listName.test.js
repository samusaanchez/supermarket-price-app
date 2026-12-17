const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');

const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('list creation and rename validate names before touching PostgreSQL', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-list-names-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE listas_compra (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), usuario_id uuid NOT NULL, nombre varchar(255) NOT NULL,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
  ); SET search_path TO pg_temp, pg_catalog;`);
  const query = t.mock.method(pool, 'query', (...args) => client.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/listas`;
  const owner = randomUUID();
  const other = randomUUID();
  const submit = (body, id, user = owner) => fetch(id ? `${root}/${id}` : root, {
    method: id ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${signAccessToken(user)}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  for (const id of [undefined, randomUUID()]) {
    for (const body of [undefined, [], {}, { nombre: {} }, { nombre: 42 }, { nombre: '  ' }, { nombre: 'a'.repeat(256) }]) {
      const invalid = await submit(body, id);
      assert.equal(invalid.status, 400);
      assert.equal(invalid.headers.get('cache-control'), 'no-store');
      assert.equal((await invalid.json()).error.code, 'NOMBRE_INVALIDO');
    }
  }
  assert.equal(query.mock.callCount(), 0);
  const create = await submit({ nombre: '  Compra ficticia  ' });
  assert.equal(create.status, 201);
  const { lista } = await create.json();
  assert.equal(lista.nombre, 'Compra ficticia');
  assert.equal(lista.num_items, 0);
  const forbidden = await submit({ nombre: 'Lista ajena' }, lista.id, other);
  assert.equal(forbidden.status, 404);
  assert.equal((await client.query('SELECT nombre FROM listas_compra')).rows[0].nombre, 'Compra ficticia');
  const rename = await submit({ nombre: `  ${'ñ'.repeat(255)}  ` }, lista.id);
  assert.equal(rename.status, 200);
  assert.equal((await rename.json()).lista.nombre, 'ñ'.repeat(255));
});
