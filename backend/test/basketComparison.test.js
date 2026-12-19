const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client, Pool } = require('pg');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;

test('basket comparison ranks coverage before price and never substitutes another branch', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-shopping-basket-test';
  const pool = require('../src/db/pool');
  const app = require('../src/index');
  const { signAccessToken } = require('../src/services/token');
  const schema = `test_basket_${randomUUID().replaceAll('-', '')}`;
  const client = new Client({ connectionString: DB });
  const reader = new Client({ connectionString: DB });
  await client.connect();
  t.after(async () => {
    await reader.end();
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog;`);
  await reader.connect();
  await reader.query(`SET search_path TO ${schema}, pg_catalog;`);
  await client.query(`
    CREATE TABLE listas_compra (id uuid, usuario_id uuid, nombre text, updated_at timestamptz);
    CREATE TABLE lista_items (id uuid, lista_id uuid, producto_id uuid, cantidad int, created_at timestamptz);
    CREATE TABLE productos (id uuid, nombre text, marca text, tamano text, presentacion text, variante text, cantidad_valor numeric, cantidad_unidad text);
    CREATE TABLE supermercados (id int, nombre text, cadena text, activo boolean);
    -- Keep the price domain from the current-prices migration: a missing
    -- observation is an absent row, not a stored zero or null amount.
    CREATE TABLE precios (producto_id uuid NOT NULL, supermercado_id int NOT NULL,
      precio numeric(10,2) NOT NULL CHECK (precio > 0 AND precio < 10000),
      fecha_actualizacion timestamptz, UNIQUE (producto_id, supermercado_id));
    INSERT INTO supermercados VALUES (1, 'Centro ficticio', 'Cadena ficticia', true),
      (2, 'Centro ficticio', 'Cadena ficticia', true), (3, 'Sin precios', 'Cadena ficticia', true),
      (4, 'Aún inactivo', 'Cadena ficticia', false);`);
  t.mock.method(pool, 'query', (...args) => client.query(...args));
  const releases = [];
  const comparisonItemFields = [];
  t.mock.method(pool, 'connect', async () => ({
    async query(...args) {
      const result = await reader.query(...args);
      if (typeof args[0] === 'string' && /FROM lista_items li\s+JOIN productos/.test(args[0])) {
        comparisonItemFields.push(result.fields.map(({ name }) => name));
      }
      return result;
    },
    release(discard) { releases.push(Boolean(discard)); },
  }));
  const owner = randomUUID();
  const otherOwner = randomUUID();
  const listId = randomUUID();
  const otherListId = randomUUID();
  const emptyListId = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  await client.query(`INSERT INTO listas_compra (id,usuario_id,nombre) VALUES ($1,$2,'Cesta ficticia'), ($3,$2,'Vacía'), ($4,$5,'Otra cesta ficticia')`,
    [listId, owner, emptyListId, otherListId, otherOwner]);
  await client.query(`INSERT INTO productos (id,nombre,marca,tamano)
    VALUES ($1,'Yogur natural','Marca ficticia','125 g'), ($2,'Yogur natural','Marca ficticia','500 g')`, [productA, productB]);
  await client.query(`INSERT INTO lista_items VALUES
    ($1,$2,$3,3,'2026-12-01'), ($4,$2,$5,2,'2026-12-02'), ($6,$7,$3,5,'2026-12-01')`,
    [itemA, listId, productA, itemB, productB, randomUUID(), otherListId]);
  await client.query(`INSERT INTO precios VALUES ($1,1,0.10,'2026-12-10T12:00:00Z'), ($2,1,1.25,'2026-12-11T00:00:00Z'),
    ($1,2,0.20,'2026-12-12T12:00:00Z'), ($2,2,0.99,'2026-12-13T00:00:00Z'), ($1,4,0.01,'2026-12-11'), ($2,4,0.01,'2026-12-11')`, [productA, productB]);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/listas`;
  const compare = (id, user = owner) => fetch(`${root}/${id}/comparar`, { headers: { Authorization: `Bearer ${signAccessToken(user)}` } });
  assert.equal((await compare(listId, randomUUID())).status, 404);
  assert.equal((await compare(listId, otherOwner)).status, 404);
  assert.equal((await compare(otherListId, owner)).status, 404);
  await t.test('an empty basket is distinct from a basket without observed prices', async (cases) => {
    const empty = await compare(emptyListId);
    assert.equal(empty.status, 200);
    const emptyBody = await empty.json();
    assert.equal(emptyBody.items_count, 0);
    assert.deepEqual(emptyBody.supermercados, []);

    const unpricedList = randomUUID();
    const unpricedItem = randomUUID();
    const unpricedProduct = randomUUID();
    cases.after(async () => {
      await client.query('DELETE FROM precios WHERE producto_id = $1', [unpricedProduct]);
      await client.query('DELETE FROM lista_items WHERE id = $1', [unpricedItem]);
      await client.query('DELETE FROM listas_compra WHERE id = $1', [unpricedList]);
      await client.query('DELETE FROM productos WHERE id = $1', [unpricedProduct]);
    });
    await client.query(`INSERT INTO listas_compra (id,usuario_id,nombre) VALUES ($1,$2,'Sin observaciones')`, [unpricedList, owner]);
    await client.query(`INSERT INTO productos (id,nombre,marca,tamano) VALUES ($1,'TÉ FICTICIO','Marca de prueba','100 g')`, [unpricedProduct]);
    await client.query(`INSERT INTO lista_items VALUES ($1,$2,$3,2,'2026-12-01T00:00:00Z')`, [unpricedItem, unpricedList, unpricedProduct]);
    // An old price at an inactive branch is not an active observation.
    await client.query(`INSERT INTO precios VALUES ($1,4,0.60,'2026-12-01T00:00:00Z')`, [unpricedProduct]);
    const unpriced = await compare(unpricedList);
    assert.equal(unpriced.status, 200);
    assert.equal(unpriced.headers.get('cache-control'), 'no-store');
    const { items_count, supermercados } = await unpriced.json();
    assert.equal(items_count, 1);
    assert.deepEqual(supermercados.map(({ supermercado_id, productos_disponibles, productos_totales, total, items }) => [
      supermercado_id, productos_disponibles, productos_totales, total,
      items.map(({ item_id, producto_id, cantidad, precio, subtotal, fecha_actualizacion }) =>
        [item_id, producto_id, cantidad, precio, subtotal, fecha_actualizacion]),
    ]), [1, 2, 3].map((id) => [id, 0, 1, '0.00', [[unpricedItem, unpricedProduct, 2, null, null, null]]]));
  });

  let response = await compare(listId);
  assert.equal(response.status, 200);
  const first = await response.json();
  assert.deepEqual(comparisonItemFields.at(-1), ['item_id', 'cantidad', 'producto_id', 'nombre', 'marca', 'tamano']);
  assert.equal(first.items_count, 2);
  assert.deepEqual(first.supermercados.map((s) => [s.supermercado_id, s.productos_disponibles, s.total]),
    [[2, 2, '2.58'], [1, 2, '2.80'], [3, 0, '0.00']]);
  // Branches may have identical display labels. The precise branch ID,
  // current unit price and observation timestamp must still stay together.
  const sameLabelBranches = first.supermercados.filter(({ supermercado_nombre }) => supermercado_nombre === 'Centro ficticio');
  assert.deepEqual(sameLabelBranches.map(({ supermercado_id, supermercado_cadena, items }) => [
    supermercado_id, supermercado_cadena,
    items.map(({ producto_id, precio, fecha_actualizacion }) => [producto_id, precio, fecha_actualizacion]),
  ]), [
    [2, 'Cadena ficticia', [[productA, '0.20', '2026-12-12T12:00:00.000Z'], [productB, '0.99', '2026-12-13T00:00:00.000Z']]],
    [1, 'Cadena ficticia', [[productA, '0.10', '2026-12-10T12:00:00.000Z'], [productB, '1.25', '2026-12-11T00:00:00.000Z']]],
  ]);
  const productLines = (branch) => branch.items.map((item) => [
    item.producto_id, item.nombre, item.marca, item.tamano, item.cantidad, item.precio, item.subtotal,
  ]);
  assert.deepEqual(productLines(first.supermercados[0]), [
    [productA, 'Yogur natural', 'Marca ficticia', '125 g', 3, '0.20', '0.60'],
    [productB, 'Yogur natural', 'Marca ficticia', '500 g', 2, '0.99', '1.98'],
  ]);
  assert.deepEqual(productLines(first.supermercados[1]), [
    [productA, 'Yogur natural', 'Marca ficticia', '125 g', 3, '0.10', '0.30'],
    [productB, 'Yogur natural', 'Marca ficticia', '500 g', 2, '1.25', '2.50'],
  ]);
  assert.ok(first.supermercados[2].items.every((i) => i.precio === null && i.subtotal === null));

  const other = await compare(otherListId, otherOwner);
  assert.equal(other.status, 200);
  assert.equal(other.headers.get('cache-control'), 'no-store');
  const otherBasket = await other.json();
  assert.equal(otherBasket.items_count, 1);
  assert.deepEqual(otherBasket.supermercados.map((s) => [s.supermercado_id, s.productos_disponibles, s.total]),
    [[1, 1, '0.50'], [2, 1, '1.00'], [3, 0, '0.00']]);
  const perBranch = otherBasket.supermercados.map((s) => s.items[0]);
  assert.deepEqual(perBranch.map((i) => [i.cantidad, i.precio, i.subtotal]),
    [[5, '0.10', '0.50'], [5, '0.20', '1.00'], [5, null, null]]);
  assert.equal(perBranch[0].fecha_actualizacion.slice(0, 10), '2026-12-10');
  assert.equal(perBranch[1].fecha_actualizacion.slice(0, 10), '2026-12-12');
  assert.equal(perBranch[2].fecha_actualizacion, null);

  await t.test('equal exact totals use numeric branch IDs after coverage and total', async () => {
    const branches = [9, 11, 12, 102];
    await client.query(`INSERT INTO supermercados (id, nombre, cadena, activo)
      SELECT id, 'Sucursal ficticia ' || id, 'Cadena ficticia', TRUE FROM unnest($1::int[]) AS t(id)`, [branches]);
    try {
      await client.query(`INSERT INTO precios VALUES ($1,9,0.01,NULL),
        ($1,11,0.11,NULL), ($2,11,0.28,NULL),
        ($1,12,0.12,NULL), ($2,12,0.27,NULL),
        ($1,102,0.20,NULL), ($2,102,0.15,NULL)`, [productA, productB]);
      const result = await compare(listId);
      assert.equal(result.status, 200);
      const selected = (await result.json()).supermercados.filter((branch) => branches.includes(branch.supermercado_id));
      assert.deepEqual(selected.map(({ supermercado_id, productos_disponibles, total }) =>
        [supermercado_id, productos_disponibles, total]), [[11, 2, '0.89'], [12, 2, '0.90'], [102, 2, '0.90'], [9, 1, '0.03']]);
      assert.deepEqual(selected.slice(1, 3).map(({ items }) => items.map(({ subtotal }) => subtotal)),
        [['0.36', '0.54'], ['0.60', '0.30']]);
      assert.equal(selected[3].items.find(({ producto_id }) => producto_id === productB).subtotal, null);
    } finally {
      await client.query('DELETE FROM precios WHERE supermercado_id = ANY($1::int[])', [branches]);
      await client.query('DELETE FROM supermercados WHERE id = ANY($1::int[])', [branches]);
    }
  });

  await t.test('basket totals preserve the deciding cent at the supported price and quantity limits', async () => {
    const largeList = randomUUID();
    const bulkProduct = randomUUID();
    const singleProduct = randomUUID();
    await client.query(`INSERT INTO listas_compra (id, usuario_id, nombre) VALUES ($1, $2, 'Cesta límite ficticia')`,
      [largeList, owner]);
    await client.query(`INSERT INTO productos (id, nombre, marca, tamano) VALUES
      ($1, 'Lote ficticio', 'Marca de prueba', '999 g'), ($2, 'Unidad ficticia', 'Marca de prueba', '10 g')`,
    [bulkProduct, singleProduct]);
    await client.query(`INSERT INTO lista_items VALUES
      ($1, $2, $3, 999, '2026-12-01'), ($4, $2, $5, 1, '2026-12-02')`,
    [randomUUID(), largeList, bulkProduct, randomUUID(), singleProduct]);
    await client.query(`INSERT INTO precios VALUES
      ($1, 1, 9999.99, '2026-12-10'), ($1, 2, 9999.99, '2026-12-10'),
      ($2, 1, 1.20, '2026-12-10'), ($2, 2, 1.19, '2026-12-10')`, [bulkProduct, singleProduct]);
    try {
      const response = await compare(largeList);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const { supermercados } = await response.json();
      assert.deepEqual(supermercados.map((branch) => [branch.supermercado_id, branch.productos_disponibles, branch.total]),
        [[2, 2, '9989991.20'], [1, 2, '9989991.21'], [3, 0, '0.00']]);
      assert.deepEqual(supermercados[0].items.map(({ cantidad, precio, subtotal }) => [cantidad, precio, subtotal]),
        [[999, '9999.99', '9989990.01'], [1, '1.19', '1.19']]);
      assert.deepEqual(supermercados[1].items.map(({ cantidad, precio, subtotal }) => [cantidad, precio, subtotal]),
        [[999, '9999.99', '9989990.01'], [1, '1.20', '1.20']]);
    } finally {
      await client.query('DELETE FROM precios WHERE producto_id = ANY($1::uuid[])', [[bulkProduct, singleProduct]]);
      await client.query('DELETE FROM lista_items WHERE lista_id = $1', [largeList]);
      await client.query('DELETE FROM productos WHERE id = ANY($1::uuid[])', [[bulkProduct, singleProduct]]);
      await client.query('DELETE FROM listas_compra WHERE id = $1', [largeList]);
    }
  });

  await client.query('UPDATE lista_items SET cantidad = 1 WHERE lista_id = $1', [listId]);
  await client.query('UPDATE precios SET precio = 10 WHERE supermercado_id = 1');
  await client.query('UPDATE precios SET precio = 0.50 WHERE supermercado_id = 2 AND producto_id = $1', [productA]);
  await client.query('DELETE FROM precios WHERE supermercado_id = 2 AND producto_id = $1', [productB]);
  response = await compare(listId);
  assert.equal(response.status, 200);
  const partial = await response.json();
  assert.deepEqual(partial.supermercados.map((s) => [s.supermercado_id, s.productos_disponibles, s.total, s.productos_totales]),
    [[1, 2, '20.00', 2], [2, 1, '0.50', 2], [3, 0, '0.00', 2]]);
  assert.deepEqual(partial.supermercados[1].items.map((i) => [i.precio, i.subtotal]), [['0.50', '0.50'], [null, null]]);
  assert.equal(partial.supermercados[1].items[1].fecha_actualizacion, null);

  // A costs 2 × 1.50, B costs 3 × 1.00. Both have one known price.
  await client.query('UPDATE lista_items SET cantidad = CASE WHEN producto_id = $1 THEN 2 ELSE 3 END WHERE lista_id = $2', [productA, listId]);
  await client.query('DELETE FROM precios WHERE supermercado_id IN (1, 2)');
  await client.query(`INSERT INTO precios VALUES ($1,1,1.50,'2026-12-12T12:00:00Z'), ($2,2,1.00,'2026-12-13')`, [productA, productB]);
  response = await compare(listId);
  assert.equal(response.status, 200);
  const tie = await response.json();
  assert.deepEqual(tie.supermercados.map((s) => [s.supermercado_id, s.productos_disponibles, s.total]),
    [[1, 1, '3.00'], [2, 1, '3.00'], [3, 0, '0.00']]);
  assert.equal(tie.supermercados[0].items[1].precio, null);
  assert.equal(tie.supermercados[1].items[0].precio, null);

  // Branch 4 was hidden while inactive, even with its own prices. Reactivate
  // it with only one observation, then prove it does not borrow the other price.
  await client.query('DELETE FROM precios WHERE supermercado_id = 4 AND producto_id = $1', [productB]);
  await client.query('UPDATE supermercados SET activo = TRUE WHERE id = 4');
  response = await compare(listId);
  assert.equal(response.status, 200);
  const reopened = await response.json();
  const revivedBranch = reopened.supermercados.find((branch) => branch.supermercado_id === 4);
  assert.equal(revivedBranch.total, '0.02');
  assert.equal(revivedBranch.productos_disponibles, 1);
  assert.deepEqual(revivedBranch.items.map(({ producto_id, cantidad, precio, subtotal }) =>
    [producto_id, cantidad, precio, subtotal]), [[productA, 2, '0.01', '0.02'], [productB, 3, null, null]]);
  assert.deepEqual(reopened.supermercados.filter((branch) => branch.supermercado_id !== 4), tie.supermercados);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM precios WHERE supermercado_id = 4')).rows[0].n, 1);

  // 3 × 0.10 and 2 × 0.15 really tie. Binary floating point can make
  // the lower-ID branch look more expensive; compare exact cents instead.
  await client.query('DELETE FROM precios WHERE supermercado_id IN (1, 2)');
  await client.query(`INSERT INTO precios VALUES ($1,1,0.10,'2026-12-12'), ($2,2,0.15,'2026-12-13')`, [productB, productA]);
  const totalsForPair = (result) => result.supermercados.filter((branch) => [1, 2].includes(branch.supermercado_id))
    .map((branch) => [branch.supermercado_id, branch.productos_disponibles, branch.total]);
  response = await compare(listId);
  assert.equal(response.status, 200);
  assert.deepEqual(totalsForPair(await response.json()), [[1, 1, '0.30'], [2, 1, '0.30']]);

  // An actual one-cent difference must reverse that stable-ID tie order.
  await client.query('UPDATE lista_items SET cantidad = 1 WHERE lista_id = $1 AND producto_id = $2', [listId, productA]);
  await client.query('UPDATE precios SET precio = 0.29 WHERE supermercado_id = 2 AND producto_id = $1', [productA]);
  response = await compare(listId);
  assert.equal(response.status, 200);
  assert.deepEqual(totalsForPair(await response.json()), [[2, 1, '0.29'], [1, 1, '0.30']]);

  await t.test('reversing item order preserves full-coverage cent totals and branch order', async () => {
    const forwardId = randomUUID();
    const reversedId = randomUUID();
    await client.query(`INSERT INTO listas_compra (id,usuario_id,nombre)
      VALUES ($1,$2,'Cesta ficticia'), ($3,$2,'Cesta ficticia inversa')`, [forwardId, owner, reversedId]);
    await client.query(`INSERT INTO lista_items VALUES
      ($1,$2,$3,2,'2026-12-01'), ($4,$2,$5,1,'2026-12-02'),
      ($6,$7,$5,1,'2026-12-01'), ($8,$7,$3,2,'2026-12-02')`,
      [randomUUID(), forwardId, productA, randomUUID(), productB, randomUUID(), reversedId, randomUUID()]);
    await client.query('DELETE FROM precios WHERE supermercado_id IN (1, 2, 3)');
    try {
      await client.query(`INSERT INTO precios VALUES
        ($1,1,0.10,'2026-12-13'),($2,1,0.30,'2026-12-13'),
        ($1,2,0.15,'2026-12-13'),($2,2,0.21,'2026-12-13'),
        ($1,3,0.20,'2026-12-13'),($2,3,0.10,'2026-12-13')`, [productA, productB]);
      for (const [id, expectedOrder] of [[forwardId, [productA, productB]], [reversedId, [productB, productA]]]) {
        const compared = await compare(id);
        assert.equal(compared.status, 200);
        const result = await compared.json();
        const full = result.supermercados.filter((branch) => [1, 2, 3].includes(branch.supermercado_id));
        assert.deepEqual(full.map((branch) => [branch.supermercado_id, branch.productos_disponibles, branch.total]),
          [[1, 2, '0.50'], [3, 2, '0.50'], [2, 2, '0.51']]);
        for (const branch of full) {
          assert.deepEqual(branch.items.map(({ producto_id }) => producto_id), expectedOrder);
        }
      }
    } finally {
      await client.query('DELETE FROM precios WHERE supermercado_id = 3');
    }
  });

  // A fresh comparison after removing A excludes A from both branches, even
  // where its price still exists in the catalogue, and may reorder branches.
  await client.query('DELETE FROM precios WHERE supermercado_id IN (1, 2)');
  await client.query(`INSERT INTO precios VALUES
    ($1,1,1.00,'2026-12-12'), ($2,1,3.00,'2026-12-12'), ($2,2,1.50,'2026-12-13')`, [productA, productB]);
  const beforeDelete = await compare(listId);
  assert.equal(beforeDelete.status, 200);
  const beforeDeleteBody = await beforeDelete.json();
  assert.equal(beforeDeleteBody.items_count, 2);
  assert.deepEqual(totalsForPair(beforeDeleteBody), [[1, 2, '10.00'], [2, 1, '4.50']]);
  const remove = (user) => fetch(`${root}/${listId}/items/${itemA}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${signAccessToken(user)}` },
  });
  assert.equal((await remove(otherOwner)).status, 404);
  const removed = await remove(owner);
  assert.equal(removed.status, 204);
  assert.equal(removed.headers.get('cache-control'), 'no-store');
  const afterDelete = await compare(listId);
  assert.equal(afterDelete.status, 200);
  assert.equal(afterDelete.headers.get('cache-control'), 'no-store');
  const afterDeleteBody = await afterDelete.json();
  assert.equal(afterDeleteBody.items_count, 1);
  assert.deepEqual(totalsForPair(afterDeleteBody), [[2, 1, '4.50'], [1, 1, '9.00']]);
  assert.ok(afterDeleteBody.supermercados.every((branch) => branch.productos_totales === 1 &&
    branch.items.length === 1 && branch.items[0].producto_id === productB && branch.items[0].cantidad === 3));
  assert.equal((await client.query('SELECT precio FROM precios WHERE producto_id = $1 AND supermercado_id = 1', [productA])).rows[0].precio, '1.00');
  assert.equal((await client.query('SELECT cantidad FROM lista_items WHERE lista_id = $1 AND producto_id = $2', [otherListId, productA])).rows[0].cantidad, 5);

  // The last removal returns no representation; only a fresh comparison can
  // establish empty state rather than reusing pre-delete stored totals.
  const siblingBefore = await compare(otherListId, otherOwner);
  assert.equal(siblingBefore.status, 200);
  const siblingBeforeBody = await siblingBefore.json();
  const lastRemoval = await fetch(`${root}/${listId}/items/${itemB}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${signAccessToken(owner)}` },
  });
  assert.equal(lastRemoval.status, 204);
  assert.equal(await lastRemoval.text(), '');
  const noLines = await compare(listId);
  assert.equal(noLines.status, 200);
  assert.equal(noLines.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await noLines.json(), { lista: afterDeleteBody.lista, supermercados: [], items_count: 0 });
  assert.equal(afterDeleteBody.items_count, 1);
  assert.ok(afterDeleteBody.supermercados.some((branch) => Number(branch.total) > 0));
  const siblingAfter = await compare(otherListId, otherOwner);
  assert.equal(siblingAfter.status, 200);
  assert.deepEqual(await siblingAfter.json(), siblingBeforeBody);

  await t.test('a failed comparison rolls back and the connection serves a new request', async (failure) => {
    const count = releases.length;
    const execute = reader.query.bind(reader);
    let knownCode = true;
    const query = failure.mock.method(reader, 'query', async (text, ...args) => {
      if (typeof text !== 'string' || !text.includes('FROM precios p')) return execute(text, ...args);
      if (!knownCode) {
        const error = new Error('Fictitious private connection detail');
        error.code = 'not a standard code: fictitious internal value';
        throw error;
      }
      try {
        return await execute('SELECT 1 / 0');
      } catch (error) {
        error.detail = 'Fictitious private list and catalogue data';
        throw error;
      }
    });
    const log = failure.mock.method(console, 'error', () => {});
    try {
      const broken = await compare(otherListId, otherOwner);
      assert.equal(broken.status, 500);
      assert.equal(broken.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await broken.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      assert.deepEqual(releases.slice(count), [false]);
      assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [['Error comparando lista:', '22012']]);
      knownCode = false;
      const anotherFailure = await compare(otherListId, otherOwner);
      assert.equal(anotherFailure.status, 500);
      assert.equal(anotherFailure.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await anotherFailure.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args),
        [['Error comparando lista:', '22012'], ['Error comparando lista:', 'ERROR_INTERNO']]);
      const { rows: [state] } = await client.query('SELECT state FROM pg_stat_activity WHERE pid = $1', [reader.processID]);
      assert.equal(state.state, 'idle');
    } finally {
      query.mock.restore();
      log.mock.restore();
    }
    const retry = await compare(otherListId, otherOwner);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), siblingBeforeBody);
    assert.deepEqual(releases.slice(count), [false, false, false]);
  });

  await t.test('a failed basket rollback discards the connection before retry', async (failure) => {
    const testPool = new Pool({ connectionString: DB, max: 1, options: `-c search_path=${schema},pg_catalog` });
    failure.after(() => testPool.end());
    const pids = [];
    const releaseModes = [];
    let rollbackFailures = 0;
    const replacement = failure.mock.method(pool, 'connect', async () => {
      const connection = await testPool.connect();
      const failFirst = pids.length === 0;
      pids.push(connection.processID);
      return {
        query(text, ...arguments_) {
          if (failFirst && typeof text === 'string' && text.includes('FROM precios p')) return connection.query('SELECT 1 / 0');
          if (failFirst && text === 'ROLLBACK') {
            rollbackFailures++;
            // Simulate that a failed connection could not be rolled back.
            throw new Error('synthetic rollback failure');
          }
          return connection.query(text, ...arguments_);
        },
        release(discard) {
          releaseModes.push(Boolean(discard));
          connection.release(discard);
        },
      };
    });
    const log = failure.mock.method(console, 'error', () => {});
    try {
      const broken = await compare(otherListId, otherOwner);
      assert.equal(broken.status, 500);
      assert.equal(broken.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await broken.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      assert.equal(rollbackFailures, 1);
      assert.deepEqual(releaseModes, [true]);
      assert.equal(testPool.totalCount, 0);
      const fresh = await compare(otherListId, otherOwner);
      assert.equal(fresh.status, 200);
      assert.deepEqual(await fresh.json(), siblingBeforeBody);
      assert.equal(pids.length, 2);
      assert.notEqual(pids[0], pids[1]);
      assert.deepEqual(releaseModes, [true, false]);
    } finally {
      replacement.mock.restore();
      log.mock.restore();
    }
  });

  await t.test('in-flight and fresh comparisons each use a coherent database snapshot', async (race) => {
    const branchResult = (value) => value.supermercados.find((branch) => branch.supermercado_id === 1);
    assert.equal(branchResult(siblingBeforeBody).items[0].precio, '1.00');
    let signalSelected;
    const selected = new Promise((resolve) => { signalSelected = resolve; });
    let resume;
    const barrier = new Promise((resolve) => { resume = resolve; });
    const execute = reader.query.bind(reader);
    const spy = race.mock.method(reader, 'query', async (...args) => {
      const result = await execute(...args);
      if (typeof args[0] === 'string' && /FROM supermercados\s+WHERE activo = TRUE/.test(args[0])) {
        signalSelected();
        await barrier;
      }
      return result;
    });
    const inFlight = compare(otherListId, otherOwner);
    let timer;
    let inSnapshot;
    try {
      await Promise.race([selected, inFlight.then(() => { throw new Error('Comparison did not pause'); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Expected branch query')), 4000); })]);
      // Both data changes are committed as one update, not a state we can observe half-applied.
      await client.query(`BEGIN;
        UPDATE supermercados SET activo = FALSE WHERE id = 1;
        UPDATE precios SET precio = 9.99 WHERE supermercado_id = 1;
        COMMIT;`);
    } finally {
      clearTimeout(timer);
      resume();
      inSnapshot = await inFlight;
      spy.mock.restore();
    }
    assert.equal(inSnapshot.status, 200);
    assert.equal(inSnapshot.headers.get('cache-control'), 'no-store');
    assert.deepEqual(branchResult(await inSnapshot.json()), branchResult(siblingBeforeBody));
    const fresh = await compare(otherListId, otherOwner);
    assert.equal(fresh.status, 200);
    assert.equal(branchResult(await fresh.json()), undefined);
  });

  await t.test('basket quantities and branch prices are read from the same committed state', async (race) => {
    await client.query('UPDATE supermercados SET activo = TRUE WHERE id = 1');
    await client.query('UPDATE lista_items SET cantidad = 2 WHERE lista_id = $1 AND producto_id = $2', [otherListId, productA]);
    await client.query('UPDATE precios SET precio = 1.20 WHERE supermercado_id = 1 AND producto_id = $1', [productA]);
    async function amount(response) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const basket = await response.json();
      assert.equal(basket.items_count, 1);
      const branch = basket.supermercados.find(({ supermercado_id }) => supermercado_id === 1);
      assert.ok(branch);
      assert.equal(branch.productos_disponibles, 1);
      const [item] = branch.items;
      assert.equal(item.producto_id, productA);
      return [item.cantidad, item.precio, item.subtotal, branch.total];
    }
    assert.deepEqual(await amount(await compare(otherListId, otherOwner)), [2, '1.20', '2.40', '2.40']);
    let signalItems;
    const itemsRead = new Promise((resolve) => { signalItems = resolve; });
    let releasePrices;
    const barrier = new Promise((resolve) => { releasePrices = resolve; });
    const execute = reader.query.bind(reader);
    let comparisonSettings;
    const spy = race.mock.method(reader, 'query', async (...args) => {
      const result = await execute(...args);
      if (typeof args[0] === 'string' && /FROM lista_items li\s+JOIN productos/.test(args[0])) {
        const settings = await execute(`SELECT current_setting('transaction_isolation') AS isolation,
          current_setting('transaction_read_only') AS read_only`);
        comparisonSettings = settings.rows[0];
        signalItems();
        await barrier;
      }
      return result;
    });
    const pending = compare(otherListId, otherOwner);
    let timer;
    let original;
    try {
      await Promise.race([itemsRead, pending.then(() => { throw new Error('Comparison did not pause'); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Expected item query')), 4000); })]);
      await client.query('BEGIN');
      try {
        await client.query('UPDATE lista_items SET cantidad = 3 WHERE lista_id = $1 AND producto_id = $2', [otherListId, productA]);
        await client.query('UPDATE precios SET precio = 1.40 WHERE supermercado_id = 1 AND producto_id = $1', [productA]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally {
      clearTimeout(timer);
      releasePrices();
      original = await pending;
      spy.mock.restore();
    }
    assert.deepEqual(comparisonSettings, { isolation: 'repeatable read', read_only: 'on' });
    // 2.80 and 3.60 would mix a quantity and price from different commits.
    assert.deepEqual(await amount(original), [2, '1.20', '2.40', '2.40']);
    assert.deepEqual(await amount(await compare(otherListId, otherOwner)), [3, '1.40', '4.20', '4.20']);
  });

});
