const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');

const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('each account sees only its claims and responses are not stored', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-claim-privacy-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE precios (id uuid PRIMARY KEY);
    CREATE TEMP TABLE fotos (id uuid PRIMARY KEY);
    CREATE TEMP TABLE reclamaciones (
      id uuid DEFAULT gen_random_uuid(), usuario_id uuid, tipo text, precio_id uuid, foto_id uuid,
      motivo text, estado text DEFAULT 'pendiente', created_at timestamptz DEFAULT now(), resolved_at timestamptz
    );
    SET search_path TO pg_temp, pg_catalog;`);
  const productPrice = randomUUID();
  await client.query('INSERT INTO precios VALUES ($1)', [productPrice]);
  const photoId = randomUUID();
  await client.query('INSERT INTO fotos VALUES ($1)', [photoId]);
  const query = t.mock.method(pool, 'query', (...args) => client.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/reclamaciones`;
  const owners = [[randomUUID(), 'Revisión ficticia A'], [randomUUID(), 'Revisión ficticia B']];
  const auth = (user) => ({ Authorization: `Bearer ${signAccessToken(user)}` });
  const anonymous = await fetch(url);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get('cache-control'), 'no-store');
  const submit = (user, body) => fetch(url, {
    method: 'POST', headers: { ...auth(user), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const [firstOwner] = owners[0];
  for (const [body, code] of [
    [[], 'DATOS_INVALIDOS'],
    [{ tipo: 'precio' }, 'OBJETIVO_REQUERIDO'],
    [{ tipo: 'precio', precio_id: 'un producto' }, 'ID_INVALIDO'],
    [{ tipo: 'precio', precio_id: productPrice, foto_id: photoId }, 'ID_INVALIDO'],
    [{ tipo: 'foto', foto_id: photoId, motivo: 123 }, 'MOTIVO_INVALIDO'],
  ]) {
    const invalid = await submit(firstOwner, body);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get('cache-control'), 'no-store');
    assert.equal((await invalid.json()).error.code, code);
  }
  assert.equal(query.mock.callCount(), 0);
  const absent = await submit(firstOwner, { tipo: 'foto', foto_id: randomUUID() });
  assert.equal(absent.status, 404);
  assert.equal((await absent.json()).error.code, 'NO_ENCONTRADO');
  for (const [user, motivo] of owners) {
    const write = await submit(user, { tipo: 'precio', precio_id: productPrice, motivo: ` ${motivo} ` });
    assert.equal(write.status, 201);
    assert.equal(write.headers.get('cache-control'), 'no-store');
  }
  for (const [user, motivo] of owners) {
    const view = await fetch(url, { headers: auth(user) });
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('cache-control'), 'no-store');
    const { reclamaciones } = await view.json();
    assert.deepEqual(reclamaciones.map((row) => row.motivo), [motivo]);
  }
  const photo = await submit(firstOwner, { tipo: 'foto', foto_id: photoId });
  assert.equal(photo.status, 201);
  const stored = await client.query('SELECT foto_id, precio_id, motivo FROM reclamaciones WHERE tipo = $1', ['foto']);
  assert.deepEqual(stored.rows, [{ foto_id: photoId, precio_id: null, motivo: null }]);
});
