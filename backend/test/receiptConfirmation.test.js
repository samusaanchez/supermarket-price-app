const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');
const { confirmationInput } = require('../src/services/receiptConfirmation');
const { isReceiptCalendarDay } = require('../src/services/receiptDate');
const { parsearCabecera } = require('../src/services/receiptParsing');

const DB = process.env.RECEIPT_PHOTO_TEST_DB;
const owner = randomUUID();
const ticket = randomUUID();
const product = randomUUID();
const item = { producto_id: product, precio: 1.24, texto_ocr: 'LECHE FICTICIA' };

test('confirmation requires a priced product and accepts a real ISO purchase date', () => {
  const body = { supermercado_id: 1, fecha_compra: '2024-02-29', items: [item] };
  assert.equal(confirmationInput(body).items[0].precio, 1.24);
  assert.equal(confirmationInput({ ...body, items: [{ producto_id: null }, item] }).items.length, 1);
  assert.throws(() => confirmationInput({ ...body, fecha_compra: '2026-02-29' }), { code: 'FECHA_INVALIDA' });
  assert.throws(() => confirmationInput({ ...body, items: [{ producto_id: null }] }), { code: 'ITEMS_REQUERIDOS' });
  assert.throws(() => confirmationInput({ ...body, items: [{ ...item, precio: 1.234 }] }), { code: 'PRECIO_INVALIDO' });
  assert.throws(() => confirmationInput({ ...body, items: [{ ...item, es_peso_variable: 1 }] }), { code: 'LINEA_INVALIDA' });
});

test('literal receipt dates follow Gregorian century rules independently of the OCR cutoff', () => {
  const now = new Date('2026-12-19T04:00:00Z');
  const body = { supermercado_id: 1, items: [item] };
  assert.equal(isReceiptCalendarDay('2000-02-29'), true);
  assert.equal(confirmationInput({ ...body, fecha_compra: '2000-02-29' }).fecha_compra, '2000-02-29');
  assert.equal(parsearCabecera('FECHA: 29/02/2000', now).fecha, '2000-02-29');
  for (const date of ['1900-02-29', '2100-02-29', '0000-12-19', '2026-04-31']) {
    assert.equal(isReceiptCalendarDay(date), false);
    assert.throws(() => confirmationInput({ ...body, fecha_compra: date }), { code: 'FECHA_INVALIDA' });
    assert.equal(parsearCabecera(`FECHA: ${date}`, now).fecha, null);
  }
  // The shared helper knows calendar validity, not whether a date has arrived in Madrid.
  assert.equal(isReceiptCalendarDay('2026-12-20'), true);
  assert.equal(parsearCabecera('FECHA: 20/12/2026', now).fecha, null);
});

test('decimal strings keep their precision until receipt input is validated', () => {
  const body = { supermercado_id: 1, items: [item] };
  for (const value of ['1.240000000000000001', '1.239999999999999999', '0.0099999999999999999']) {
    assert.throws(() => confirmationInput({ ...body, items: [{ ...item, precio: value }] }), { code: 'PRECIO_INVALIDO' });
  }
  assert.throws(() => confirmationInput({ ...body, total_ticket: '1.240000000000000001' }), { code: 'TOTAL_INVALIDO' });
  assert.throws(() => confirmationInput({ ...body, items: [{ ...item, peso: '0.540000000000000001' }] }), { code: 'LINEA_INVALIDA' });
  const exact = confirmationInput({ ...body, total_ticket: '0.0000',
    items: [{ ...item, precio: ' 1.240000 ', peso: '0.54000' }] });
  assert.equal(exact.items[0].precio, 1.24);
  assert.equal(exact.items[0].peso, 0.54);
  assert.equal(exact.total_ticket, 0);
});

test('receipt confirmation validates the entire bounded selection without dropping the last price', () => {
  const items = Array.from({ length: 250 }, (_, index) => ({
    producto_id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`,
    precio: index === 249 ? '9999.990' : '0.01',
  }));
  const body = { supermercado_id: 1, items };
  const checked = confirmationInput(body);
  assert.deepEqual(checked.items.map(({ producto_id, precio }) => [producto_id, precio]),
    items.map(({ producto_id, precio }) => [producto_id, Number(precio)]));
  assert.throws(() => confirmationInput({ ...body, items: [...items, { producto_id: null }] }),
    { code: 'ITEMS_REQUERIDOS' });
  for (const precio of ['0', '0.009', '9999.991', '10000.00']) {
    assert.throws(() => confirmationInput({ ...body, items: [...items.slice(0, -1), { ...items.at(-1), precio }] }),
      { code: 'PRECIO_INVALIDO' });
  }
});

test('only a confirmed active branch receives a price and history entry', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-ticket-confirmation-test';
  const pool = require('../src/db/pool');
  const app = require('../src/index');
  const { signAccessToken } = require('../src/services/token');
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`
    CREATE TEMP TABLE tickets (id uuid, usuario_id uuid, estado text, supermercado_id int, fecha_compra date, total_ticket numeric(10,2), updated_at timestamptz);
    CREATE TEMP TABLE supermercados (id int, activo boolean);
    CREATE TEMP TABLE productos (id uuid);
    CREATE TEMP TABLE usuarios (id uuid, confiabilidad numeric, tickets_subidos int);
    CREATE TEMP TABLE precios (producto_id uuid, supermercado_id int, precio numeric(10,2), usuario_id uuid, confianza_usuario numeric, fuente text, fecha_actualizacion timestamptz, PRIMARY KEY (producto_id, supermercado_id));
    CREATE TEMP TABLE precios_historico (producto_id uuid, supermercado_id int, precio numeric, usuario_id uuid);
    CREATE TEMP TABLE ticket_items (ticket_id uuid, texto_ocr text, producto_id uuid, precio_confirmado numeric(10,2), peso numeric(10,3), es_peso_variable boolean, estado text);
    SET search_path TO pg_temp, pg_catalog;
    INSERT INTO supermercados VALUES (1, true), (2, false);`);
  await client.query('INSERT INTO tickets (id, usuario_id, estado) VALUES ($1, $2, $3)', [ticket, owner, 'pendiente']);
  await client.query('INSERT INTO productos VALUES ($1)', [product]);
  await client.query('INSERT INTO usuarios VALUES ($1, 0.5, 0)', [owner]);
  const connect = t.mock.method(pool, 'connect', async () => ({ query: (...args) => client.query(...args), release() {} }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/tickets`;
  async function confirm(body, user = owner) {
    const response = await fetch(`${root}/${ticket}/confirmar`, {
      method: 'POST', headers: { Authorization: `Bearer ${signAccessToken(user)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  }
  const base = { supermercado_id: 1, items: [{ ...item, precio: '1.2400', peso: '0.540', es_peso_variable: true }],
    fecha_compra: '2024-02-29', total_ticket: '6.70' };
  const [noItems, invalid] = await confirm({ ...base, items: [{ producto_id: null }] });
  assert.equal(noItems, 400);
  assert.equal(invalid.error.code, 'ITEMS_REQUERIDOS');
  const [extraPrecision, precisionError] = await confirm({ ...base, items: [{ ...item, precio: '1.240000000000000001' }] });
  assert.equal(extraPrecision, 400);
  assert.equal(precisionError.error.code, 'PRECIO_INVALIDO');
  assert.equal(connect.mock.callCount(), 0);
  assert.equal((await confirm(base, randomUUID()))[0], 404);
  assert.equal((await confirm({ ...base, supermercado_id: 2 }))[0], 400);
  assert.equal((await confirm({ ...base, items: [{ ...item, producto_id: randomUUID() }] }))[0], 400);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM precios_historico')).rows[0].n, 0);
  assert.equal((await client.query('SELECT estado FROM tickets')).rows[0].estado, 'pendiente');
  const [status, reply] = await confirm(base);
  assert.equal(status, 200);
  assert.equal(reply.precios_actualizados, 1);
  assert.equal((await confirm(base))[0], 409);
  assert.deepEqual((await client.query('SELECT supermercado_id, precio::float FROM precios_historico')).rows,
    [{ supermercado_id: 1, precio: 1.24 }]);
  assert.deepEqual((await client.query('SELECT supermercado_id, precio::text, fuente FROM precios')).rows,
    [{ supermercado_id: 1, precio: '1.24', fuente: 'ticket' }]);
  assert.deepEqual((await client.query(`SELECT producto_id, precio_confirmado::text, peso::text, es_peso_variable, texto_ocr
    FROM ticket_items WHERE ticket_id = $1`, [ticket])).rows,
    [{ producto_id: product, precio_confirmado: '1.24', peso: '0.540', es_peso_variable: true, texto_ocr: item.texto_ocr }]);
  assert.deepEqual((await client.query('SELECT fecha_compra::text, total_ticket::text FROM tickets')).rows,
    [{ fecha_compra: '2024-02-29', total_ticket: '6.70' }]);
  assert.equal((await client.query('SELECT tickets_subidos FROM usuarios')).rows[0].tickets_subidos, 1);
});
