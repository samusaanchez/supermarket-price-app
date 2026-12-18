const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { unlink, writeFile, readdir, readFile, stat } = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('pg');

const DATABASE = process.env.RECEIPT_PHOTO_TEST_DB;
const OWNER = randomUUID();
const OTHER = randomUUID();
// Synthetic pixel. No real receipt data.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lqcAAAAASUVORK5CYII=', 'base64');

test('las fotos de tickets son privadas y las de catálogo siguen visibles', {
  skip: !DATABASE && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
  timeout: 20000,
}, async (t) => {
  process.env.JWT_SECRET = 'clave-local-sintetica-de-pruebas-jwt';
  const pool = require('../src/db/pool');
  const app = require('../src/index');
  const { signAccessToken } = require('../src/services/token');
  const { PRIVATE_DIR } = require('../src/services/receiptPhotos');
  const { UPLOAD_DIR } = require('../src/middleware/upload');
  const client = new Client({ connectionString: DATABASE });
  await client.connect();
  t.after(() => client.end());

  // Temporary tables are only visible to this connection.
  await client.query(`
    CREATE TEMP TABLE tickets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), usuario_id uuid NOT NULL,
      foto_url text NOT NULL, estado text, created_at timestamptz DEFAULT now()
    );
    CREATE TEMP TABLE fotos (url text NOT NULL);
    SET search_path TO pg_temp, pg_catalog;
  `);
  let lastUpload;
  let detailFailure;
  let photoFailure;
  t.mock.method(pool, 'query', (sql, params) => {
    if (detailFailure && typeof sql === 'string' && sql.includes('t.error_mensaje')) {
      return Promise.reject(detailFailure);
    }
    if (photoFailure && typeof sql === 'string' && sql.includes('SELECT foto_url FROM tickets')) {
      return Promise.reject(photoFailure);
    }
    if (typeof sql === 'string' && sql.includes('INSERT INTO tickets')) {
      lastUpload = path.join(PRIVATE_DIR, path.basename(params[1]));
    }
    return client.query(sql, params);
  });

  const ticket = randomUUID();
  const legacyName = `test-ticket-${randomUUID()}.png`;
  const publicName = `test-catalogo-${randomUUID()}.png`;
  const unusedName = `test-sin-registro-${randomUUID()}.png`;
  for (const filename of [legacyName, publicName, unusedName]) {
    const destination = path.join(UPLOAD_DIR, filename);
    await writeFile(destination, PNG, { flag: 'wx' });
    t.after(() => unlink(destination));
  }
  await client.query('INSERT INTO tickets (id, usuario_id, foto_url) VALUES ($1, $2, $3)',
    [ticket, OWNER, `/uploads/${legacyName}`]);
  await client.query('INSERT INTO fotos (url) VALUES ($1), ($2)',
    [`/uploads/${publicName}`, `/uploads/${legacyName}`]);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const auth = (id) => ({ Authorization: `Bearer ${signAccessToken(id)}` });
  const photo = `/api/v1/tickets/${ticket}/foto`;

  let response = await fetch(root + photo, { headers: auth(OWNER) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  assert.equal((await fetch(root + photo, { headers: auth(OTHER) })).status, 404);
  assert.equal((await fetch(root + photo)).status, 401);
  assert.equal((await fetch(root + '/api/v1/tickets/no-es-uuid/foto',
    { headers: auth(OWNER) })).status, 404);
  assert.equal((await fetch(root + `/uploads/${legacyName}`)).status, 404);
  assert.equal((await fetch(root + `/uploads/${unusedName}`)).status, 404);
  response = await fetch(root + `/uploads/${publicName}`);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);

  await t.test('ticket detail failures omit raw diagnostic data from responses and logs', async (failure) => {
    const log = failure.mock.method(console, 'error', () => {});
    try {
      for (const code of ['22012', 'M4N8Z', 'not a technical code: fictitious private value']) {
        detailFailure = Object.assign(new Error('Fictitious receipt and provider text'), {
          code, detail: 'Fictitious path and OCR output',
        });
        const result = await fetch(root + `/api/v1/tickets/${ticket}`, { headers: auth(OWNER) });
        assert.equal(result.status, 500);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await result.json(), { error: { code: 'ERROR_INTERNO', message: 'Algo falló' } });
      }
      assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
        ['Error obteniendo ticket:', '22012'],
        ['Error obteniendo ticket:', 'ERROR_INTERNO'],
        ['Error obteniendo ticket:', 'ERROR_INTERNO'],
      ]);
    } finally {
      detailFailure = undefined;
    }
  });

  await t.test('receipt photo route errors only log known diagnostic codes', async (failure) => {
    const log = failure.mock.method(console, 'error', () => {});
    try {
      for (const code of ['08006', 'FICTITIOUS_PRIVATE_MARKER', undefined]) {
        photoFailure = Object.assign(new Error('Fictitious photo location'), {
          code, detail: 'Fictitious provider details',
        });
        const result = await fetch(root + photo, { headers: auth(OWNER) });
        assert.equal(result.status, 500);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await result.json(), {
          error: { code: 'ERROR_INTERNO', message: 'No se pudo completar la solicitud del ticket.' },
        });
      }
      assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
        ['Error en ruta de tickets:', '08006'],
        ['Error en ruta de tickets:', 'ERROR_INTERNO'],
        ['Error en ruta de tickets:', 'ERROR_INTERNO'],
      ]);
    } finally {
      photoFailure = undefined;
    }
    const recovered = await fetch(root + photo, { headers: auth(OWNER) });
    assert.equal(recovered.status, 200);
    assert.deepEqual(Buffer.from(await recovered.arrayBuffer()), PNG);
  });

  const beforeReject = (await readdir(PRIVATE_DIR)).sort();
  const invalidPhoto = new FormData();
  invalidPhoto.set('foto', new Blob(['synthetic text'], { type: 'image/png' }), 'sintetico.png');
  response = await fetch(root + '/api/v1/tickets', { method: 'POST', headers: auth(OWNER), body: invalidPhoto });
  assert.equal(response.status, 415);
  assert.equal((await response.json()).error.code, 'FOTO_FORMATO_INVALIDO');
  assert.deepEqual((await readdir(PRIVATE_DIR)).sort(), beforeReject);

  await client.query("ALTER TABLE tickets ADD CONSTRAINT reject_new_receipt CHECK (estado <> 'pendiente') NOT VALID");
  const rejectedInsert = new FormData();
  rejectedInsert.set('foto', new Blob([PNG], { type: 'image/png' }), 'sintetico.png');
  response = await fetch(root + '/api/v1/tickets', { method: 'POST', headers: auth(OWNER), body: rejectedInsert });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(lastUpload);
  await assert.rejects(stat(lastUpload), { code: 'ENOENT' });
  assert.equal((await client.query('SELECT id FROM tickets')).rowCount, 1);
  await client.query('ALTER TABLE tickets DROP CONSTRAINT reject_new_receipt');

  const body = new FormData();
  body.set('foto', new Blob([PNG], { type: 'image/png' }), 'sintetico.png');
  response = await fetch(root + '/api/v1/tickets', { method: 'POST', headers: auth(OWNER), body });
  assert.equal(response.status, 201);
  const created = (await response.json()).ticket;
  assert.equal(created.foto_url, `/api/v1/tickets/${created.id}/foto`);
  const { rows: [stored] } = await client.query('SELECT foto_url FROM tickets WHERE id = $1', [created.id]);
  assert.match(stored.foto_url, /^\/private-tickets\/[0-9a-f-]+\.png$/);
  const filename = path.basename(stored.foto_url);
  const privateFile = path.join(PRIVATE_DIR, filename);
  t.after(() => unlink(privateFile));
  assert.ok((await readdir(PRIVATE_DIR)).includes(filename));
  assert.ok(!(await readdir(UPLOAD_DIR)).includes(filename));
  response = await fetch(root + created.foto_url, { headers: auth(OWNER) });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  assert.equal((await fetch(root + created.foto_url, { headers: auth(OTHER) })).status, 404);
  assert.equal((await fetch(root + `/uploads/${filename}`)).status, 404);

  await t.test('private photo HEAD and GET keep the same ownership and cache rules', async () => {
    const ownedHead = await fetch(root + created.foto_url, { method: 'HEAD', headers: auth(OWNER) });
    assert.equal(ownedHead.status, 200);
    assert.equal(ownedHead.headers.get('cache-control'), 'no-store');
    assert.equal(ownedHead.headers.get('content-type'), 'image/png');
    assert.equal(ownedHead.headers.get('content-length'), String(PNG.length));
    assert.equal(ownedHead.headers.get('accept-ranges'), null);
    assert.equal((await ownedHead.arrayBuffer()).byteLength, 0);

    const unknownPhoto = `/api/v1/tickets/${randomUUID()}/foto`;
    const foreignHead = await fetch(root + created.foto_url, { method: 'HEAD', headers: auth(OTHER) });
    const absentHead = await fetch(root + unknownPhoto, { method: 'HEAD', headers: auth(OTHER) });
    for (const response of [foreignHead, absentHead]) {
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
    assert.equal(foreignHead.headers.get('content-length'), absentHead.headers.get('content-length'));

    const full = await fetch(root + created.foto_url, { headers: { ...auth(OWNER), Range: 'bytes=0-0' } });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('cache-control'), 'no-store');
    assert.equal(full.headers.get('accept-ranges'), null);
    assert.equal(full.headers.get('content-range'), null);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), PNG);
  });

  await t.test('the same uploaded filename does not mix private photos across accounts', async (subtest) => {
    const replacementBytes = await readFile(path.join(__dirname, 'ticket-synthetic.png'));
    assert.notDeepEqual(replacementBytes, PNG);
    const secondBody = new FormData();
    secondBody.set('foto', new Blob([replacementBytes], { type: 'image/png' }), 'sintetico.png');
    const createSecond = await fetch(root + '/api/v1/tickets', { method: 'POST', headers: auth(OTHER), body: secondBody });
    assert.equal(createSecond.status, 201);
    assert.equal(createSecond.headers.get('cache-control'), 'no-store');
    const { ticket: second } = await createSecond.json();
    const { rows: [secondStored] } = await client.query('SELECT usuario_id, foto_url FROM tickets WHERE id = $1', [second.id]);
    assert.equal(secondStored.usuario_id, OTHER);
    assert.match(secondStored.foto_url, /^\/private-tickets\/[0-9a-f-]+\.png$/);
    assert.notEqual(secondStored.foto_url, stored.foto_url);
    subtest.after(() => unlink(path.join(PRIVATE_DIR, path.basename(secondStored.foto_url))));
    assert.notEqual(second.id, created.id);
    assert.equal(second.foto_url, `/api/v1/tickets/${second.id}/foto`);
    for (const [entry, account, otherAccount, bytes] of [[created, OWNER, OTHER, PNG], [second, OTHER, OWNER, replacementBytes]]) {
      const owned = await fetch(root + entry.foto_url, { headers: auth(account) });
      assert.equal(owned.status, 200);
      assert.equal(owned.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Buffer.from(await owned.arrayBuffer()), bytes);
      const refused = await fetch(root + entry.foto_url, { headers: auth(otherAccount) });
      assert.equal(refused.status, 404);
      assert.equal(refused.headers.get('cache-control'), 'no-store');
    }
  });

  const ocrUrl = `${root}/api/v1/tickets/${created.id}/ocr`;
  const engine = require('../src/services/ocrWorkerClient');
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let finishJob;
  const running = new Promise((resolve) => { finishJob = resolve; });
  const mock = t.mock.method(engine, 'recognizeReceipt', (_file, { beforeStart }) => { beforeStart(); markStarted(); return running; });
  const firstRead = fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) });
  try {
    await Promise.race([started, firstRead.then(() => { throw new Error('Expected an active OCR job'); })]);
    const busy = await fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) });
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '10');
    assert.equal(busy.headers.get('cache-control'), 'no-store');
    assert.equal((await busy.json()).error.code, 'OCR_OCUPADO');
  } finally {
    finishJob('LECHE 1,29');
    assert.equal((await firstRead).status, 200);
    mock.mock.restore();
  }

  if (process.env.RECEIPT_OCR_SMOKE === '1') {
    const synthetic = await readFile(path.join(__dirname, 'ticket-synthetic.png'));
    await writeFile(privateFile, synthetic);
    assert.equal((await fetch(ocrUrl, { method: 'POST', headers: auth(OTHER) })).status, 404);
    response = await fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).lineas, [
      { texto: 'LECHE ENTERA', precio: 1.29 },
      { texto: 'ARROZ REDONDO', precio: 2.15 },
    ]);
    const { rows: [afterOcr] } = await client.query('SELECT estado FROM tickets WHERE id = $1', [created.id]);
    assert.equal(afterOcr.estado, 'pendiente');
  }

  const remaining = process.env.RECEIPT_OCR_SMOKE === '1' ? 4 : 5;
  let shouldTimeOut = true;
  t.mock.method(engine, 'recognizeReceipt', (_file, { beforeStart }) => {
    beforeStart();
    if (shouldTimeOut) {
      shouldTimeOut = false;
      const error = new Error('Detalle interno ficticio');
      error.code = 'OCR_TIEMPO_AGOTADO';
      throw error;
    }
    return 'LECHE 1,29';
  });
  // Keep the timing deterministic: a separate worker test covers a real timeout.
  const timedOut = await fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) });
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await timedOut.json(), { error: {
    code: 'OCR_TIEMPO_AGOTADO',
    message: 'La lectura tardó demasiado. Prueba otra foto o añade las líneas a mano.',
  } });
  const { rows: [afterTimeout] } = await client.query('SELECT estado, foto_url FROM tickets WHERE id = $1', [created.id]);
  assert.deepEqual(afterTimeout, { estado: 'pendiente', foto_url: stored.foto_url });
  assert.ok((await stat(privateFile)).isFile());
  // Subsequent jobs still run; the timed-out attempt counts once, not twice.
  for (let i = 1; i < remaining; i++) {
    assert.equal((await fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) })).status, 200);
  }
  const limited = await fetch(ocrUrl, { method: 'POST', headers: auth(OWNER) });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal((await limited.json()).error.code, 'OCR_LIMITE_USUARIO');

});
