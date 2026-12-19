const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('catalog detail returns only the current viewer rating and does not allow storage', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-catalog-detail-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const db = new Client({ connectionString: DB });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE productos (id uuid PRIMARY KEY, nombre text, marca text, tamano text,
      presentacion text, variante text, cantidad_valor numeric, cantidad_unidad text,
      foto_url text, confianza_promedio numeric, categoria_id int);
    CREATE TEMP TABLE categorias (id int, nombre text);
    CREATE TEMP TABLE supermercados (id int, nombre text, cadena text, activo boolean);
    CREATE TEMP TABLE precios (id int, producto_id uuid, supermercado_id int, precio numeric,
      confianza_usuario numeric, fecha_actualizacion timestamptz);
    CREATE TEMP TABLE valoraciones (producto_id uuid, usuario_id uuid, calidad int, precio int,
      updated_at timestamptz, PRIMARY KEY (producto_id, usuario_id));
    SET search_path TO pg_temp, pg_catalog;
  `);
  const viewerA = randomUUID();
  const viewerB = randomUUID();
  const unrated = randomUUID();
  const product = randomUUID();
  await db.query('INSERT INTO productos (id, nombre) VALUES ($1, $2)', [product, 'Producto ficticio']);
  await db.query(`INSERT INTO valoraciones (producto_id, usuario_id, calidad, precio)
    VALUES ($1,$2,5,1), ($1,$3,1,5)`, [product, viewerA, viewerB]);
  const queries = t.mock.method(pool, 'query', (...args) => db.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/productos`;
  const headers = id => ({ Authorization: `Bearer ${signAccessToken(id)}` });
  const detail = (user, id = product) => fetch(`${root}/${id}`, { headers: user ? headers(user) : {} });
  const guest = await detail(null);
  assert.equal(guest.status, 401);
  assert.equal(guest.headers.get('cache-control'), 'no-store');
  assert.equal(queries.mock.callCount(), 0);
  const missing = await detail(viewerA, randomUUID());
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');

  for (const [viewer, ownScores] of [[viewerA, [5, 1]], [viewerB, [1, 5]], [unrated, [null, null]]]) {
    const response = await detail(viewer);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { valoracion } = await response.json();
    assert.deepEqual(valoracion, {
      calidad_media: '3.0', precio_media: '3.0', total: 2,
      mi_calidad: ownScores[0], mi_precio: ownScores[1],
    });
  }
  await t.test('prices and dates stay with the exact product and active branch', async () => {
    const alternative = randomUUID();
    await db.query('INSERT INTO productos (id, nombre) VALUES ($1, $2)', [alternative, 'Producto ficticio']);
    await db.query(`INSERT INTO supermercados VALUES
      (11,'Centro ficticio','Cadena ficticia',true), (22,'Centro ficticio','Cadena ficticia',true),
      (33,'Centro ficticio','Cadena ficticia',true), (44,'Centro ficticio','Cadena ficticia',false)`);
    await db.query(`INSERT INTO precios VALUES
      (1,$1,11,1.60,0.75,'2026-12-03T10:00:00Z'), (2,$1,22,1.10,0.55,'2026-12-01T10:00:00Z'),
      (3,$1,44,0.01,0.95,'2026-12-05T10:00:00Z'), (4,$2,33,0.20,0.90,'2026-12-04T10:00:00Z')`,
    [product, alternative]);
    const response = await detail(viewerA);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { producto, precios } = await response.json();
    assert.equal(producto.id, product);
    assert.deepEqual(precios.map(({ supermercado_id, supermercado_nombre, precio, fecha_actualizacion }) =>
      [supermercado_id, supermercado_nombre, Number(precio), fecha_actualizacion]), [
      [22, 'Centro ficticio', 1.10, '2026-12-01T10:00:00.000Z'],
      [11, 'Centro ficticio', 1.60, '2026-12-03T10:00:00.000Z'],
    ]);
  });

  const submit = (body) => fetch(`${root}/${product}/valoraciones`, {
    method: 'POST', headers: { ...headers(viewerA), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const readsBeforeInvalid = queries.mock.callCount();
  for (const body of [undefined, {}, [], { calidad: 4 }, { calidad: true, precio: 2 },
    { calidad: [4], precio: 2 }, { calidad: '4.0', precio: 2 },
    { calidad: 2.5, precio: 2 }, { calidad: 4, precio: 0 }, { calidad: 4, precio: null }]) {
    const invalid = await submit(body);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get('cache-control'), 'no-store');
    assert.equal((await invalid.json()).error.code, 'VALORACION_INVALIDA');
  }
  assert.equal(queries.mock.callCount(), readsBeforeInvalid);
  const posted = await submit({ calidad: 4, precio: '2' });
  assert.equal(posted.status, 200);
  assert.equal(posted.headers.get('cache-control'), 'no-store');
  const own = (await posted.json()).valoracion;
  assert.deepEqual([own.mi_calidad, own.mi_precio], [4, 2]);
  const other = (await (await detail(viewerB)).json()).valoracion;
  assert.deepEqual([other.mi_calidad, other.mi_precio, other.total], [1, 5, 2]);
});
