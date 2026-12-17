const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('catalog creation validates future unit-price inputs without changing deduplication', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-catalog-create-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const db = new Client({ connectionString: DB });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE categorias (id int PRIMARY KEY);
    CREATE TEMP TABLE productos (
      id uuid DEFAULT gen_random_uuid(), nombre varchar(500) NOT NULL, marca varchar(255) NOT NULL,
      tamano varchar(100) NOT NULL, presentacion varchar(100) NOT NULL,
      variante varchar(100) NOT NULL, categoria_id int REFERENCES categorias(id),
      cantidad_valor numeric(10,3), cantidad_unidad varchar(10),
      codigo_barras varchar(50), foto_url varchar(500), UNIQUE (marca,tamano,presentacion,variante));
    SET search_path TO pg_temp, pg_catalog;
    INSERT INTO categorias VALUES (1);
  `);
  const queries = t.mock.method(pool, 'query', (...args) => db.query(...args));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/productos`;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${signAccessToken(randomUUID())}` };
  const submit = (body) => fetch(url, {
    method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const base = { nombre: 'Producto ficticio', marca: 'Marca ficticia', tamano: '500 ml', presentacion: 'Botella' };
  for (const [body, code] of [[undefined, 'CAMPOS_REQUERIDOS'], [[], 'CAMPOS_REQUERIDOS'],
    [{ ...base, marca: true }, 'CAMPOS_INVALIDOS'],
    [{ ...base, foto_url: ['foto'] }, 'CAMPOS_INVALIDOS'],
    [{ ...base, nombre: 'A'.repeat(501) }, 'CAMPOS_INVALIDOS'],
    [{ ...base, categoria_id: false }, 'CATEGORIA_INVALIDA'],
    [{ ...base, cantidad_valor: '500' }, 'CANTIDAD_INCOMPLETA'],
    [{ ...base, cantidad_valor: 500, cantidad_unidad: 'gal' }, 'UNIDAD_INVALIDA'],
    ...[0, -1, 0.0001, 10000000, true, [5], '1,5'].map(cantidad_valor => [
      { ...base, cantidad_valor, cantidad_unidad: 'ml' }, 'CANTIDAD_INVALIDA',
    ]),
  ]) {
    const response = await submit(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, code);
  }
  assert.equal(queries.mock.callCount(), 0);
  const unknownCategory = await submit({ ...base, categoria_id: 9 });
  assert.equal(unknownCategory.status, 400);
  assert.equal((await unknownCategory.json()).error.code, 'CATEGORIA_INVALIDA');
  const created = await submit({ ...base, categoria_id: 1, cantidad_valor: '0.500', cantidad_unidad: 'L' });
  assert.equal(created.status, 201);
  const original = await created.json();
  assert.equal(original.ya_existia, false);
  assert.deepEqual([original.producto.categoria_id, original.producto.cantidad_valor, original.producto.cantidad_unidad], [1,'0.500','L']);
  const duplicate = await submit({ ...base, nombre: 'Alternativa ficticia', cantidad_valor: 1, cantidad_unidad: 'L' });
  assert.equal(duplicate.status, 200);
  const existing = await duplicate.json();
  assert.equal(existing.ya_existia, true);
  assert.deepEqual([existing.producto.id, existing.producto.nombre, existing.producto.cantidad_valor],
    [original.producto.id, base.nombre, '0.500']);
  const unspecified = await submit({ ...base, variante: 'otra' });
  assert.equal(unspecified.status, 201);
  assert.equal((await unspecified.json()).producto.cantidad_valor, null);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM productos')).rows[0].count, 2);
});
