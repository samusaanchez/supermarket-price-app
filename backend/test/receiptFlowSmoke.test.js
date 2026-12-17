const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFile, unlink } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { test } = require('node:test');
const { Client } = require('pg');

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

test('real HTTP cycle: upload a synthetic receipt, review it and publish a branch price', {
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

  const branch = await conn.query(`INSERT INTO supermercados (nombre, cadena, lat, lng, activo)
    VALUES ('Sucursal sintética A', 'Cadena ficticia', 40.45, -3.65, true),
           ('Sucursal sintética B', 'Cadena ficticia', 40.46, -3.67, true) RETURNING id`);
  const [{ id: branchId }, { id: otherBranchId }] = branch.rows;
  const product = await conn.query(`INSERT INTO productos (nombre, marca, tamano, presentacion)
    VALUES ('LECHE', 'ENTERA', 'Formato sintético', 'BRIK') RETURNING id`);
  const productId = product.rows[0].id;
  const image = await readFile(path.join(__dirname, 'ticket-synthetic.png'));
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

  const configuredModel = process.env.OCR_LANG_DIR;
  process.env.OCR_LANG_DIR = 'test-invalid-relative-model-path';
  try {
    const unavailable = await request(`/tickets/${ticket.id}/ocr`, { method: 'POST', bearer });
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).error.code, 'OCR_IDIOMA_NO_DISPONIBLE');
  } finally {
    if (configuredModel == null) delete process.env.OCR_LANG_DIR;
    else process.env.OCR_LANG_DIR = configuredModel;
  }
  const ocr = await request(`/tickets/${ticket.id}/ocr`, { method: 'POST', bearer });
  assert.equal(ocr.status, 200);
  const { lineas } = await ocr.json();
  assert.deepEqual(lineas.map(({ texto, precio }) => [texto, precio]), [['LECHE ENTERA', 1.29], ['ARROZ REDONDO', 2.15]]);
  assert.equal((await conn.query('SELECT count(*)::int AS n FROM precios WHERE producto_id = $1', [productId])).rows[0].n, 0);
  const matches = await request('/tickets/emparejar', { method: 'POST', body: { lineas }, bearer });
  assert.equal(matches.status, 200);
  const { resultados } = await matches.json();
  const milk = resultados.find(({ texto }) => texto === 'LECHE ENTERA');
  assert.deepEqual(resultados.map((row) => row.texto), lineas.map((row) => row.texto));
  assert.ok(milk.candidatos.some(({ id }) => id === productId));
  const body = { supermercado_id: branchId, items: [{ producto_id: productId, precio: milk.precio }] };
  const confirm = await request(`/tickets/${ticket.id}/confirmar`, { method: 'POST', body, bearer });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.headers.get('cache-control'), 'no-store');
  assert.equal((await confirm.json()).precios_actualizados, 1);
  const price = await request(`/productos/${productId}`, { bearer });
  assert.equal(price.status, 200);
  const details = await price.json();
  assert.deepEqual(details.precios.map((row) => [row.supermercado_id, Number(row.precio)]), [[branchId, 1.29]]);
  assert.ok(details.precios.every((row) => row.supermercado_id !== otherBranchId));
  assert.equal((await request(`/tickets/${ticket.id}/confirmar`, { method: 'POST', body, bearer })).status, 409);
  assert.equal((await conn.query('SELECT count(*)::int AS n FROM precios_historico WHERE producto_id = $1', [productId])).rows[0].n, 1);
});
