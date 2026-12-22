const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { readFile, unlink } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { test } = require('node:test');
const { Client, Pool } = require('pg');

const DB = process.env.RECEIPT_FLOW_SMOKE_DB;

function testConnection(value) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/receipt_smoke_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('Usa PostgreSQL local y una BD vacía desechable llamada receipt_smoke_*.');
  }
  return url;
}

test('receipt smoke database must be explicitly named and local', () => {
  assert.equal(testConnection('postgresql://test@127.0.0.1:5454/receipt_smoke_local').pathname, '/receipt_smoke_local');
  for (const url of [
    'postgresql://test@127.0.0.1/production', 'postgresql://test@db.example.invalid/receipt_smoke_local',
    'postgresql://test@localhost/receipt_smoke_local?host=db.example.invalid',
  ]) assert.throws(() => testConnection(url), /BD vacía desechable/);
});

test('real HTTP cycle: confirm a synthetic receipt and refresh the exact branch price in a basket', {
  skip: !DB && 'Configura RECEIPT_FLOW_SMOKE_DB con una BD local vacía receipt_smoke_*',
  timeout: 35_000,
}, async (t) => {
  const url = testConnection(DB);
  const { resolveOcrLanguage } = require('../src/services/ocrLanguage');
  await resolveOcrLanguage();
  const conn = new Client({ connectionString: url.href, connectionTimeoutMillis: 2000 });
  await conn.connect();
  t.after(() => conn.end());
  const guard = await conn.query(`SELECT 1 FROM pg_catalog.pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema') LIMIT 1`);
  assert.equal(guard.rowCount, 0, 'La BD de este smoke test debe estar vacía, no se sobrescribe ni se borra.');
  await conn.query('CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS unaccent;');
  process.env.DATABASE_URL = url.href;
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  process.env.NODE_ENV = 'test';
  process.env.CORS_ALLOWED_ORIGINS = '';
  const migrate = promisify(execFile);
  await migrate(process.execPath, [path.join(__dirname, '../src/db/migrate.js')], {
    env: { ...process.env }, timeout: 12_000,
  });

  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { locateReceiptPhoto } = require('../src/services/receiptPhotos');
  t.after(() => pool.end());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function request(route, { method = 'GET', body, bearer } = {}) {
    const headers = bearer ? { Authorization: `Bearer ${bearer}` } : {};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    return fetch(root + route, { method, headers, body });
  }
  const credentials = { email: 'receipt-smoke@example.invalid', password: randomUUID() };
  assert.equal((await request('/auth/register', { method: 'POST', body: credentials })).status, 201);
  const login = await request('/auth/login', { method: 'POST', body: credentials });
  assert.equal(login.status, 200);
  const { accessToken: bearer } = await login.json();

  const branch = await conn.query(`INSERT INTO supermercados (nombre, cadena, direccion, lat, lng, activo)
    VALUES ('Sucursal sintética A', 'Lidl', 'CALLE CIRCUITO FICTICIO 28', 40.45, -3.65, true),
           ('Sucursal sintética B', 'Lidl', 'CALLE CIRCUITO FICTICIO 32', 40.46, -3.67, true)
    RETURNING id, cadena, direccion`);
  const [{ id: branchId }, { id: otherBranchId }] = branch.rows;
  const product = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
    VALUES ('LECHE', 'ENTERA', 'Formato sintético', 'BRIK'),
           ('ARROZ', 'REDONDO', '500 g', 'BOLSA'),
           ('ARROZ', 'REDONDO', '1 kg', 'BOLSA') RETURNING id`);
  const [{ id: productId }, { id: riceA }, { id: riceB }] = product.rows;
  await conn.query(`INSERT INTO precios (producto_id, supermercado_id, precio, fuente) VALUES
    ($1,$4,1.95,'manual'), ($1,$5,1.75,'manual'), ($2,$4,2.50,'manual'), ($3,$4,3.60,'manual')`,
    [productId, riceA, riceB, branchId, otherBranchId]);
  const snapshot = async () => (await conn.query(`SELECT producto_id, supermercado_id, precio, fuente, fecha_actualizacion
    FROM precios ORDER BY producto_id, supermercado_id`)).rows;
  const before = await snapshot();
  const listResponse = await request('/listas', { method: 'POST', bearer, body: { nombre: 'Cesta sintética del ticket' } });
  assert.equal(listResponse.status, 201);
  const { lista } = await listResponse.json();
  const added = await request(`/listas/${lista.id}/items`, { method: 'POST', bearer,
    body: { producto_id: productId, cantidad: 2 } });
  assert.equal(added.status, 201);
  async function comparedMilks() {
    const response = await request(`/listas/${lista.id}/comparar`, { bearer });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const basket = await response.json();
    assert.equal(basket.items_count, 1);
    const stores = basket.supermercados.filter(({ supermercado_id }) => [branchId, otherBranchId].includes(supermercado_id));
    assert.equal(stores.length, 2);
    return stores.map(({ supermercado_id, productos_disponibles, total, items }) => {
      assert.equal(productos_disponibles, 1);
      assert.equal(items.length, 1);
      assert.equal(items[0].producto_id, productId);
      assert.equal(items[0].cantidad, 2);
      return [supermercado_id, items[0].precio, items[0].subtotal, total];
    });
  }
  const basketBefore = [[otherBranchId, '1.75', '3.50', '3.50'], [branchId, '1.95', '3.90', '3.90']];
  assert.deepEqual(await comparedMilks(), basketBefore);
  const image = await readFile(path.join(__dirname, 'ticket-branch-synthetic.png'));
  const payload = new FormData();
  payload.set('foto', new Blob([image], { type: 'image/png' }), 'ticket-sintetico.png');
  const uploaded = await request('/tickets', { method: 'POST', bearer, body: payload });
  assert.equal(uploaded.status, 201);
  const { ticket } = await uploaded.json();
  const stored = await conn.query('SELECT foto_url FROM tickets WHERE id = $1', [ticket.id]);
  const file = locateReceiptPhoto(stored.rows[0].foto_url);
  assert.ok(file);
  t.after(() => unlink(path.join(file.directory, file.filename)));
  for (const route of ['/tickets', `/tickets/${ticket.id}`, `/tickets/${ticket.id}/foto`]) {
    const unauthenticated = await request(route);
    assert.equal(unauthenticated.status, 401);
    assert.equal(unauthenticated.headers.get('cache-control'), 'no-store');
  }
  const detail = await request(`/tickets/${ticket.id}`, { bearer });
  assert.equal(detail.status, 200);
  assert.equal(detail.headers.get('cache-control'), 'no-store');
  const absent = await request(`/tickets/${randomUUID()}`, { bearer });
  assert.equal(absent.status, 404);
  assert.equal(absent.headers.get('cache-control'), 'no-store');
  assert.equal((await request(`/tickets/${ticket.id}/foto`, { bearer })).status, 200);

  const storedImagePath = path.join(file.directory, file.filename);
  const pendingTicket = async () => (await conn.query(`SELECT estado, supermercado_id, fecha_compra, total_ticket, updated_at
    FROM tickets WHERE id = $1`, [ticket.id])).rows;
  const pendingBeforePreview = await pendingTicket();
  assert.equal(pendingBeforePreview.length, 1);
  assert.equal(pendingBeforePreview[0].supermercado_id, null);
  assert.equal(pendingBeforePreview[0].fecha_compra, null);
  assert.deepEqual(await readFile(storedImagePath), image);

  const configuredModel = process.env.OCR_LANG_DIR;
  process.env.OCR_LANG_DIR = 'test-invalid-relative-model-path';
  try {
    const unavailable = await request(`/tickets/${ticket.id}/ocr`, { method: 'POST', bearer });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await unavailable.json(), { error: {
      code: 'OCR_IDIOMA_NO_DISPONIBLE',
      message: 'El lector de tickets no está disponible. Puedes añadir las líneas a mano.',
    } });
  } finally {
    if (configuredModel == null) delete process.env.OCR_LANG_DIR;
    else process.env.OCR_LANG_DIR = configuredModel;
  }
  assert.deepEqual(await pendingTicket(), pendingBeforePreview);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await readFile(storedImagePath), image);
  const ocr = await request(`/tickets/${ticket.id}/ocr`, { method: 'POST', bearer });
  assert.equal(ocr.status, 200);
  assert.equal(ocr.headers.get('cache-control'), 'no-store');
  const ocrPayload = await ocr.json();
  assert.deepEqual(Object.keys(ocrPayload).sort(), ['cabecera', 'lineas', 'revision']);
  const { lineas, cabecera, revision } = ocrPayload;
  assert.deepEqual(Object.keys(revision).sort(), ['dudas', 'omitidas']);
  assert.deepEqual(revision.dudas, []);
  assert.ok(revision.omitidas.some(({ motivo }) => motivo === 'pago_impuesto_o_cabecera'));
  for (const entry of revision.omitidas) {
    assert.deepEqual(Object.keys(entry).sort(), ['linea', 'motivo']);
    assert.ok(Number.isSafeInteger(entry.linea) && entry.linea > 0);
    assert.ok(['pago_impuesto_o_cabecera', 'importe_final_no_claro'].includes(entry.motivo));
  }
  assert.deepEqual(cabecera, { cadena: 'Lidl', direccion: 'CALLE CIRCUITO FICTICIO 28', fecha: '2026-08-12' });
  const possibleBranches = branch.rows.filter(({ cadena, direccion }) =>
    cadena === cabecera.cadena && direccion === cabecera.direccion);
  assert.deepEqual(possibleBranches.map(({ id }) => id), [branchId]);
  assert.deepEqual(lineas, [{ texto: 'LECHE ENTERA', precio: 1.29 }, { texto: 'ARROZ REDONDO', precio: 2.15 }]);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await pendingTicket(), pendingBeforePreview);
  assert.deepEqual(await readFile(storedImagePath), image);
  const matches = await request('/tickets/emparejar', { method: 'POST', body: { lineas }, bearer });
  assert.equal(matches.status, 200);
  const { resultados } = await matches.json();
  const milk = resultados.find(({ texto }) => texto === 'LECHE ENTERA');
  assert.deepEqual(resultados.map((row) => row.texto), lineas.map((row) => row.texto));
  assert.equal(milk.clasificacion, 'auto');
  assert.equal(milk.candidatos[0].id, productId);
  const rice = resultados.find(({ texto }) => texto === 'ARROZ REDONDO');
  assert.equal(rice.clasificacion, 'revisar');
  assert.deepEqual(rice.candidatos.map(({ id }) => id).sort(), [riceA, riceB].sort());
  assert.deepEqual(await snapshot(), before);
  const body = { supermercado_id: possibleBranches[0].id, fecha_compra: cabecera.fecha, items: [
    { producto_id: productId, texto_ocr: milk.texto, precio: milk.precio },
    { producto_id: null, texto_ocr: rice.texto, precio: rice.precio },
  ] };
  await t.test('another account cannot list, read or confirm the owner pending receipt', async () => {
    const otherCredentials = { email: 'receipt-smoke-other@example.invalid', password: randomUUID() };
    assert.equal((await request('/auth/register', { method: 'POST', body: otherCredentials })).status, 201);
    const otherLogin = await request('/auth/login', { method: 'POST', body: otherCredentials });
    assert.equal(otherLogin.status, 200);
    const { accessToken: otherBearer } = await otherLogin.json();
    const ownList = await request('/tickets', { bearer });
    assert.equal(ownList.status, 200);
    assert.equal(ownList.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await ownList.json()).tickets.map(({ id }) => id), [ticket.id]);
    const otherList = await request('/tickets', { bearer: otherBearer });
    assert.equal(otherList.status, 200);
    assert.equal(otherList.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await otherList.json(), { tickets: [] });

    const ticketState = async () => (await conn.query(`SELECT estado, supermercado_id, fecha_compra, updated_at
      FROM tickets WHERE id = $1`, [ticket.id])).rows;
    const priceHistory = async () => (await conn.query('SELECT count(*)::int AS count FROM precios_historico')).rows;
    const uploadCounters = async () => (await conn.query(`SELECT id, tickets_subidos FROM usuarios
      WHERE email IN ($1, $2) ORDER BY id`, [credentials.email, otherCredentials.email])).rows;
    const stateBefore = await ticketState();
    const historyBefore = await priceHistory();
    const countersBefore = await uploadCounters();
    assert.equal(countersBefore.length, 2);
    const missingId = randomUUID();
    for (const [suffix, params] of [['', {}], ['/confirmar', { method: 'POST', body }]]) {
      const options = { ...params, bearer: otherBearer };
      const ownedByAnother = await request(`/tickets/${ticket.id}${suffix}`, options);
      const doesNotExist = await request(`/tickets/${missingId}${suffix}`, options);
      for (const response of [ownedByAnother, doesNotExist]) {
        assert.equal(response.status, 404);
        assert.equal(response.headers.get('cache-control'), 'no-store');
      }
      assert.deepEqual(await ownedByAnother.json(), await doesNotExist.json());
    }
    assert.deepEqual(await ticketState(), stateBefore);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await priceHistory(), historyBefore);
    assert.deepEqual(await uploadCounters(), countersBefore);
    assert.equal((await conn.query('SELECT 1 FROM ticket_items WHERE ticket_id = $1', [ticket.id])).rowCount, 0);
  });
  // Upload, OCR and match suggestions cannot affect a shopper's comparison.
  assert.deepEqual(await comparedMilks(), basketBefore);
  await t.test('a receipt detail reads its header and lines from one snapshot', { timeout: 5000 }, async (race) => {
    let capture;
    const captured = new Promise((resolve) => { capture = resolve; });
    let resume;
    const resumed = new Promise((resolve) => { resume = resolve; });
    const query = pool.query.bind(pool);
    let paused = false;
    race.mock.method(pool, 'query', async (...args) => {
      const result = await query(...args);
      if (!paused && typeof args[0] === 'string' && args[0].includes('t.error_mensaje') && args[1]?.[0] === ticket.id) {
        paused = true;
        capture();
        await resumed;
      }
      return result;
    });
    const pendingRead = request(`/tickets/${ticket.id}`, { bearer });
    try {
      await Promise.race([captured, delay(1300).then(() => { throw new Error('Receipt detail did not reach the read checkpoint'); })]);
      const confirm = await request(`/tickets/${ticket.id}/confirmar`, { method: 'POST', body, bearer });
      assert.equal(confirm.status, 200);
      assert.equal(confirm.headers.get('cache-control'), 'no-store');
      assert.equal((await confirm.json()).precios_actualizados, 1);
    } finally {
      resume();
    }
    const previous = await pendingRead;
    assert.equal(previous.status, 200);
    assert.equal(previous.headers.get('cache-control'), 'no-store');
    const { ticket: previousTicket } = await previous.json();
    assert.equal(previousTicket.estado, 'pendiente');
    assert.equal(previousTicket.supermercado_id, null);
    assert.deepEqual(previousTicket.items, []);

    const fresh = await request(`/tickets/${ticket.id}`, { bearer });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get('cache-control'), 'no-store');
    const { ticket: freshTicket } = await fresh.json();
    assert.equal(freshTicket.estado, 'completado');
    assert.equal(freshTicket.supermercado_id, branchId);
    assert.equal(freshTicket.items.length, 1);
    assert.deepEqual(freshTicket.items[0], {
      id: freshTicket.items[0].id, texto_ocr: 'LECHE ENTERA', producto_id: productId,
      producto_nombre: 'LECHE', producto_marca: 'ENTERA', precio_ocr: null,
      precio_confirmado: '1.29', peso: null, es_peso_variable: false, cantidad: 1,
      estado: 'confirmado', orden: 0,
    });
  });
  assert.deepEqual(await comparedMilks(), [[branchId, '1.29', '2.58', '2.58'], [otherBranchId, '1.75', '3.50', '3.50']]);
  const price = await request(`/productos/${productId}`, { bearer });
  assert.equal(price.status, 200);
  const details = await price.json();
  assert.deepEqual(details.precios.map((row) => [row.supermercado_id, Number(row.precio)]).sort(),
    [[branchId, 1.29], [otherBranchId, 1.75]].sort());
  const after = await snapshot();
  const changed = (row) => row.producto_id === productId && row.supermercado_id === branchId;
  assert.deepEqual(after.filter((row) => !changed(row)), before.filter((row) => !changed(row)));
  assert.equal(after.find(changed).fuente, 'ticket');
  const confirmed = await conn.query('SELECT supermercado_id, fecha_compra::text, estado FROM tickets WHERE id = $1', [ticket.id]);
  assert.deepEqual(confirmed.rows, [{ supermercado_id: branchId, fecha_compra: '2026-08-12', estado: 'completado' }]);
  const items = await conn.query('SELECT producto_id, precio_confirmado FROM ticket_items WHERE ticket_id = $1', [ticket.id]);
  assert.deepEqual(items.rows, [{ producto_id: productId, precio_confirmado: '1.29' }]);
  assert.equal((await request(`/tickets/${ticket.id}/confirmar`, { method: 'POST', body, bearer })).status, 409);
  const history = await conn.query('SELECT producto_id, supermercado_id, precio FROM precios_historico WHERE producto_id = ANY($1::uuid[])', [product.rows.map(({ id }) => id)]);
  assert.deepEqual(history.rows, [{ producto_id: productId, supermercado_id: branchId, precio: '1.29' }]);

  await t.test('confirmed same-name products retain their own current and historical price', async () => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    const { rows: [{ id: small }, { id: large }] } = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
      VALUES ('AVENA', 'LAGO', '250 g', 'BOLSA'), ('AVENA', 'LAGO', '500 g', 'BOLSA') RETURNING id`);
    await conn.query(`INSERT INTO precios (producto_id, supermercado_id, precio, fuente) VALUES
      ($1,$3,1.09,'manual'), ($2,$3,2.05,'manual'), ($1,$4,1.11,'manual'), ($2,$4,2.10,'manual')`,
    [small, large, branchId, otherBranchId]);
    const prior = await snapshot();
    const confirmed = await request(`/tickets/${pending}/confirmar`, { method: 'POST', bearer, body: { supermercado_id: branchId,
      items: [{ producto_id: large, texto_ocr: 'AVENA LAGO', precio: 1.81 }, { producto_id: small, texto_ocr: 'AVENA LAGO', precio: 0.91 }],
    } });
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).precios_actualizados, 2);
    const ids = new Set([small, large]);
    const affected = ({ producto_id, supermercado_id }) => ids.has(producto_id) && supermercado_id === branchId;
    const after = await snapshot();
    assert.deepEqual(after.filter((row) => !affected(row)), prior.filter((row) => !affected(row)));
    const perId = (rows) => Object.fromEntries(rows.map(({ producto_id, precio }) => [producto_id, precio]));
    const expected = { [small]: '0.91', [large]: '1.81' };
    assert.deepEqual(perId(after.filter(affected)), expected);
    const history = await conn.query('SELECT producto_id, supermercado_id, precio FROM precios_historico WHERE producto_id = ANY($1::uuid[])', [[small, large]]);
    assert.equal(history.rowCount, 2);
    assert.ok(history.rows.every(({ supermercado_id }) => supermercado_id === branchId));
    assert.deepEqual(perId(history.rows), expected);
    assert.deepEqual((await conn.query('SELECT producto_id, precio_confirmado FROM ticket_items WHERE ticket_id = $1 ORDER BY orden', [pending])).rows,
      [{ producto_id: large, precio_confirmado: '1.81' }, { producto_id: small, precio_confirmado: '0.91' }]);
  });

  await t.test('receipt detail preserves line ordering, decimal strings and missing product labels', async () => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    await conn.query(`INSERT INTO ticket_items (ticket_id, texto_ocr, producto_id, precio_ocr, peso,
      orden, created_at, es_peso_variable) VALUES
      ($1, 'Third', $2, NULL, NULL, 8, '2026-08-12T10:00:00Z', false),
      ($1, 'Second', $2, 1.20, 0.540, 1, '2026-08-12T11:00:00Z', true),
      ($1, 'First', NULL, NULL, NULL, 1, '2026-08-12T09:00:00Z', false)`, [pending, productId]);
    const response = await request(`/tickets/${pending}`, { bearer });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { ticket: read } = await response.json();
    assert.deepEqual(read.items.map((line) => [line.texto_ocr, line.precio_ocr, line.peso,
      line.es_peso_variable, line.producto_nombre, line.producto_marca]), [
      ['First', null, null, false, null, null],
      ['Second', '1.20', '0.540', true, 'LECHE', 'ENTERA'],
      ['Third', null, null, false, 'LECHE', 'ENTERA'],
    ]);
  });

  await t.test('contradictory purchase dates stay unset without blocking a branch-local confirmation', async () => {
    const { rows: [{ id: juice }] } = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
      VALUES ('ZUMO', 'LUNA', 'Formato sintético', 'BRIK') RETURNING id`);
    await conn.query(`INSERT INTO precios (producto_id, supermercado_id, precio, fuente) VALUES
      ($1,$2,1.49,'manual'), ($1,$3,1.59,'manual')`, [juice, branchId, otherBranchId]);
    const initial = await snapshot();
    const secondImage = await readFile(path.join(__dirname, 'ticket-date-conflict-synthetic.png'));
    const secondPayload = new FormData();
    secondPayload.set('foto', new Blob([secondImage], { type: 'image/png' }), 'ticket-fecha-dudosa.png');
    const secondUpload = await request('/tickets', { method: 'POST', body: secondPayload, bearer });
    assert.equal(secondUpload.status, 201);
    const { ticket: second } = await secondUpload.json();
    const secondLocation = await conn.query('SELECT foto_url FROM tickets WHERE id = $1', [second.id]);
    const secondFile = locateReceiptPhoto(secondLocation.rows[0].foto_url);
    assert.ok(secondFile);
    t.after(() => unlink(path.join(secondFile.directory, secondFile.filename)));
    const read = await request(`/tickets/${second.id}/ocr`, { method: 'POST', bearer });
    assert.equal(read.status, 200);
    const result = await read.json();
    assert.deepEqual(result.cabecera, { cadena: 'Lidl', direccion: 'CALLE CIRCUITO FICTICIO 28', fecha: null });
    assert.deepEqual(result.lineas, [{ texto: 'ZUMO LUNA', precio: 1.39 }]);
    assert.deepEqual(await snapshot(), initial);
    // A human can confirm the product and branch independently of the missing date.
    const confirmedWithoutDate = await request(`/tickets/${second.id}/confirmar`, { method: 'POST', bearer, body: {
      supermercado_id: branchId, items: [{ producto_id: juice, texto_ocr: result.lineas[0].texto, precio: 1.39 }],
    } });
    assert.equal(confirmedWithoutDate.status, 200);
    assert.equal((await confirmedWithoutDate.json()).precios_actualizados, 1);
    assert.deepEqual((await conn.query('SELECT supermercado_id, fecha_compra, estado FROM tickets WHERE id = $1', [second.id])).rows,
      [{ supermercado_id: branchId, fecha_compra: null, estado: 'completado' }]);
    const branchChanged = (row) => row.producto_id === juice && row.supermercado_id === branchId;
    const updated = await snapshot();
    assert.deepEqual(updated.filter((row) => !branchChanged(row)), initial.filter((row) => !branchChanged(row)));
    assert.equal(updated.find(branchChanged).precio, '1.39');
  });

  await t.test('competing confirmations for one receipt can write only one branch', async (race) => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    const { rows: [{ id: newProduct }] } = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
      VALUES ('CAFÉ', 'NUBE', 'Formato sintético', 'BOLSA') RETURNING id`);
    const { rows: [{ tickets_subidos: countBefore }] } = await conn.query('SELECT tickets_subidos FROM usuarios WHERE id = $1', [owner]);
    const proposals = [[branchId, 1.35], [otherBranchId, 1.52]];
    const originalConnect = pool.connect.bind(pool);
    let markBoth;
    const bothSubmitted = new Promise((resolve) => { markBoth = resolve; });
    let submitted = 0;
    const capture = race.mock.method(pool, 'connect', async () => {
      const real = await originalConnect();
      return {
        query(...args) {
          const result = real.query(...args);
          if (typeof args[0] === 'string' && args[0].includes('FOR UPDATE') && args[1]?.[0] === pending) {
            if (++submitted === proposals.length) markBoth();
          }
          return result;
        },
        release: real.release.bind(real),
      };
    });
    await conn.query('BEGIN');
    let inFlight;
    let pauseTimer;
    let settled;
    try {
      await conn.query('SELECT id FROM tickets WHERE id = $1 FOR UPDATE', [pending]);
      inFlight = Promise.allSettled(proposals.map(([supermercado_id, precio]) => request(`/tickets/${pending}/confirmar`, {
        method: 'POST', bearer, body: { supermercado_id, items: [{ producto_id: newProduct, precio }] },
      })));
      await Promise.race([bothSubmitted, new Promise((_, reject) => {
        pauseTimer = setTimeout(() => reject(new Error('No llegaron ambas confirmaciones al bloqueo de prueba')), 5000);
      })]);
    } finally {
      clearTimeout(pauseTimer);
      await conn.query('ROLLBACK');
      if (inFlight) settled = await inFlight;
      capture.mock.restore();
    }
    const responses = settled.map((response) => {
      assert.equal(response.status, 'fulfilled');
      return response.value;
    });
    assert.equal(submitted, 2);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
    assert.equal((await responses.find(({ status }) => status === 409).json()).error.code, 'TICKET_YA_CONFIRMADO');
    assert.equal((await responses.find(({ status }) => status === 200).json()).precios_actualizados, 1);
    const [winner, amount] = proposals[responses.findIndex(({ status }) => status === 200)];
    const expected = [{ supermercado_id: winner, precio: amount.toFixed(2) }];
    assert.deepEqual((await conn.query('SELECT supermercado_id, precio FROM precios WHERE producto_id = $1', [newProduct])).rows, expected);
    assert.deepEqual((await conn.query('SELECT supermercado_id, precio FROM precios_historico WHERE producto_id = $1', [newProduct])).rows, expected);
    assert.deepEqual((await conn.query('SELECT supermercado_id, estado FROM tickets WHERE id = $1', [pending])).rows,
      [{ supermercado_id: winner, estado: 'completado' }]);
    assert.deepEqual((await conn.query('SELECT precio_confirmado FROM ticket_items WHERE ticket_id = $1', [pending])).rows,
      [{ precio_confirmado: amount.toFixed(2) }]);
    const { rows: [{ tickets_subidos: countAfter }] } = await conn.query('SELECT tickets_subidos FROM usuarios WHERE id = $1', [owner]);
    assert.equal(Number(countAfter), Number(countBefore) + 1);
  });

  await t.test('a confirmation waits for a concurrent branch deactivation', async (race) => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    const attempt = () => request(`/tickets/${pending}/confirmar`, { method: 'POST', bearer, body: {
      supermercado_id: otherBranchId, items: [{ producto_id: productId, precio: 1.52 }],
    } });
    const beforePrices = await snapshot();
    const beforeUser = (await conn.query('SELECT tickets_subidos FROM usuarios WHERE id = $1', [owner])).rows;
    const beforeHistory = (await conn.query('SELECT count(*) FROM precios_historico')).rows;
    const originalConnect = pool.connect.bind(pool);
    let waitingPid;
    const capture = race.mock.method(pool, 'connect', async () => {
      const real = await originalConnect();
      return {
        query(...args) {
          const result = real.query(...args);
          if (typeof args[0] === 'string' && args[0].includes('FROM supermercados') && args[1]?.[0] === otherBranchId) {
            waitingPid = real.processID;
          }
          return result;
        },
        release: real.release.bind(real),
      };
    });
    await conn.query('BEGIN');
    let inFlight;
    let response;
    let committed = false;
    try {
      await conn.query('UPDATE supermercados SET activo = FALSE WHERE id = $1', [otherBranchId]);
      inFlight = attempt().then((value) => { response = value; return value; });
      const deadline = performance.now() + 5000;
      let locked = false;
      while (!locked && !response && performance.now() < deadline) {
        if (waitingPid) {
          const { rows: [row] } = await conn.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked', [waitingPid]);
          locked = row.blocked;
        }
        if (!locked && !response) await delay(10);
      }
      assert.equal(locked, true, 'La confirmación debe esperar al cambio de la sucursal en PostgreSQL');
      await conn.query('COMMIT');
      committed = true;
    } finally {
      if (!committed) await conn.query('ROLLBACK');
      if (inFlight) await inFlight;
      capture.mock.restore();
    }
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).error.code, 'SUPERMERCADO_NO_EXISTE');
    assert.deepEqual(await snapshot(), beforePrices);
    assert.deepEqual((await conn.query('SELECT count(*) FROM precios_historico')).rows, beforeHistory);
    assert.deepEqual((await conn.query('SELECT tickets_subidos FROM usuarios WHERE id = $1', [owner])).rows, beforeUser);
    assert.deepEqual((await conn.query('SELECT estado, supermercado_id FROM tickets WHERE id = $1', [pending])).rows,
      [{ estado: 'pendiente', supermercado_id: null }]);
    assert.equal((await conn.query('SELECT 1 FROM ticket_items WHERE ticket_id = $1', [pending])).rowCount, 0);
  });

  await t.test('a failed receipt rollback discards the connection before retry', async (failure) => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    const { rows: [{ id: spare }] } = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
      VALUES ('PASTA', 'PRUEBA', 'Formato sintético', 'BOLSA') RETURNING id`);
    const testPool = new Pool({ connectionString: url.href, max: 1 });
    failure.after(() => testPool.end());
    const pids = [];
    const releases = [];
    let rollbackFailures = 0;
    const replacement = failure.mock.method(pool, 'connect', async () => {
      const client = await testPool.connect();
      const first = pids.length === 0;
      pids.push(client.processID);
      return {
        query(sql, ...args) {
          if (first && typeof sql === 'string' && sql.includes('INSERT INTO precios_historico')) {
            return client.query('SELECT 1 / 0');
          }
          if (first && sql === 'ROLLBACK') {
            rollbackFailures++;
            return Promise.reject(new Error('synthetic rollback error'));
          }
          return client.query(sql, ...args);
        },
        release(discard) {
          releases.push(Boolean(discard));
          client.release(discard);
        },
      };
    });
    const log = failure.mock.method(console, 'error', () => {});
    const attempt = () => request(`/tickets/${pending}/confirmar`, { method: 'POST', bearer, body: {
      supermercado_id: branchId, items: [{ producto_id: spare, precio: 1.26 }],
    } });
    const state = async () => (await conn.query('SELECT estado, supermercado_id FROM tickets WHERE id = $1', [pending])).rows;
    const prices = async () => (await conn.query('SELECT supermercado_id, precio FROM precios WHERE producto_id = $1', [spare])).rows;
    try {
      const broken = await attempt();
      assert.equal(broken.status, 500);
      assert.equal(broken.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await broken.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      assert.equal(rollbackFailures, 1);
      assert.deepEqual(releases, [true]);
      assert.equal(testPool.totalCount, 0);
      assert.deepEqual(await state(), [{ estado: 'pendiente', supermercado_id: null }]);
      assert.deepEqual(await prices(), []);
      assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [['Error confirmando ticket:', '22012']]);

      const retried = await attempt();
      assert.equal(retried.status, 200);
      assert.equal((await retried.json()).precios_actualizados, 1);
      assert.deepEqual(await state(), [{ estado: 'completado', supermercado_id: branchId }]);
      assert.deepEqual(await prices(), [{ supermercado_id: branchId, precio: '1.26' }]);
      assert.deepEqual(releases, [true, false]);
      assert.equal(pids.length, 2);
      assert.notEqual(pids[0], pids[1]);
    } finally {
      replacement.mock.restore();
      log.mock.restore();
    }
  });

  await t.test('a failure in the second history insert rolls back the entire confirmation', async () => {
    const { rows: [{ usuario_id: owner }] } = await conn.query('SELECT usuario_id FROM tickets WHERE id = $1', [ticket.id]);
    const { rows: [{ id: pending }] } = await conn.query(`INSERT INTO tickets (usuario_id, foto_url, estado)
      VALUES ($1, $2, 'pendiente') RETURNING id`, [owner, `/private-tickets/${randomUUID()}.png`]);
    const payload = { supermercado_id: branchId, items: [
      { producto_id: productId, precio: 1.65 }, { producto_id: riceA, precio: 2.61 },
    ] };
    const attempt = () => request(`/tickets/${pending}/confirmar`, { method: 'POST', body: payload, bearer });
    const pricesBefore = await snapshot();
    const historyCount = () => conn.query('SELECT count(*)::int AS total FROM precios_historico');
    const ownerCount = () => conn.query('SELECT tickets_subidos FROM usuarios WHERE id = $1', [owner]);
    const beforeHistory = (await historyCount()).rows[0].total;
    const beforeOwner = (await ownerCount()).rows[0].tickets_subidos;
    await conn.query('ALTER TABLE precios_historico ADD CONSTRAINT synthetic_reject_second_history CHECK (precio <> 2.61) NOT VALID');
    try {
      const failed = await attempt();
      assert.equal(failed.status, 500);
      assert.equal(failed.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await failed.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      assert.deepEqual(await snapshot(), pricesBefore);
      assert.equal((await historyCount()).rows[0].total, beforeHistory);
      assert.equal((await ownerCount()).rows[0].tickets_subidos, beforeOwner);
      assert.equal((await conn.query('SELECT 1 FROM ticket_items WHERE ticket_id = $1', [pending])).rowCount, 0);
      assert.deepEqual((await conn.query('SELECT supermercado_id, estado FROM tickets WHERE id = $1', [pending])).rows,
        [{ supermercado_id: null, estado: 'pendiente' }]);
    } finally {
      await conn.query('ALTER TABLE precios_historico DROP CONSTRAINT synthetic_reject_second_history');
    }
    const retried = await attempt();
    assert.equal(retried.status, 200);
    assert.equal((await retried.json()).precios_actualizados, 2);
    assert.equal((await historyCount()).rows[0].total, beforeHistory + 2);
    assert.equal(Number((await ownerCount()).rows[0].tickets_subidos), Number(beforeOwner) + 1);
    const changed = (row) => row.supermercado_id === branchId && [productId, riceA].includes(row.producto_id);
    const pricesAfter = await snapshot();
    assert.deepEqual(pricesAfter.filter((row) => !changed(row)), pricesBefore.filter((row) => !changed(row)));
    assert.deepEqual(new Map(pricesAfter.filter(changed).map((row) => [row.producto_id, row.precio])),
      new Map([[productId, '1.65'], [riceA, '2.61']]));
  });
  await t.test('a tagged sideways JPEG is corrected for review; only explicit confirmation writes the selected branch price', async () => {
    const sharp = require('sharp');
    const base = await sharp(image).rotate(270).jpeg({ quality: 85 }).toBuffer();
    const exif6 = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
    const bytes = Buffer.concat([base.subarray(0, 2), exif6, base.subarray(2)]);
    assert.equal((await sharp(bytes).metadata()).orientation, 6);
    const before = await snapshot();
    const historiesBefore = (await conn.query('SELECT count(*) FROM precios_historico')).rows[0].count;
    const upload = new FormData();
    upload.set('foto', new Blob([bytes], { type: 'image/jpeg' }), 'rotado-ficticio.jpg');
    const creation = await request('/tickets', { method: 'POST', bearer, body: upload });
    assert.equal(creation.status, 201);
    const { ticket: pending } = await creation.json();
    const stored = (await conn.query('SELECT foto_url, estado, supermercado_id, fecha_compra FROM tickets WHERE id=$1', [pending.id])).rows;
    const location = locateReceiptPhoto(stored[0].foto_url);
    const file = path.join(location.directory, location.filename);
    t.after(() => unlink(file));
    assert.deepEqual(await readFile(file), bytes);
    const analysis = await request(`/tickets/${pending.id}/ocr`, { method: 'POST', bearer });
    assert.equal(analysis.status, 200);
    assert.equal(analysis.headers.get('cache-control'), 'no-store');
    const suggestion = await analysis.json();
    assert.deepEqual(suggestion.lineas, [{ texto: 'LECHE ENTERA', precio: 1.29 }, { texto: 'ARROZ REDONDO', precio: 2.15 }]);
    assert.deepEqual(suggestion.cabecera, { cadena: 'Lidl', direccion: 'CALLE CIRCUITO FICTICIO 28', fecha: '2026-08-12' });
    assert.deepEqual((await conn.query('SELECT foto_url, estado, supermercado_id, fecha_compra FROM tickets WHERE id=$1', [pending.id])).rows, stored);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await conn.query('SELECT count(*) FROM precios_historico')).rows[0].count, historiesBefore);
    const original = await request(`/tickets/${pending.id}/foto`, { bearer });
    assert.equal(original.status, 200);
    assert.equal(original.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);
    const confirmed=await request(`/tickets/${pending.id}/confirmar`,{method:'POST',bearer,body:{supermercado_id:branchId,fecha_compra:suggestion.cabecera.fecha,items:[{producto_id:productId,precio:suggestion.lineas[0].precio,texto_ocr:suggestion.lineas[0].texto}]}});
    assert.equal(confirmed.status,200);
    assert.equal((await confirmed.json()).precios_actualizados,1);
    const current=await snapshot();
    const isTarget=(r)=>r.producto_id===productId && r.supermercado_id===branchId;
    assert.deepEqual(current.filter(r=>!isTarget(r)),before.filter(r=>!isTarget(r)));
    assert.equal(current.find(isTarget).precio,'1.29');
    assert.equal(Number((await conn.query('SELECT count(*) FROM precios_historico')).rows[0].count),Number(historiesBefore)+1);
    assert.deepEqual((await conn.query('SELECT producto_id, precio_confirmado FROM ticket_items WHERE ticket_id=$1',[pending.id])).rows,[{producto_id:productId,precio_confirmado:'1.29'}]);
    assert.deepEqual(await readFile(file),bytes);
  });
});
