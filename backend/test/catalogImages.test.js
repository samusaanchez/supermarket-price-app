const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFile, stat, unlink } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const sharp = require('sharp');
const { Client } = require('pg');
const { sanitizeCatalogImage } = require('../src/services/catalogImage');
const DB = process.env.RECEIPT_PHOTO_TEST_DB;
const marker = 'SYNTHETIC_PRIVATE_CATALOG_FIELD';
const colors = { create: { width: 1800, height: 1000, channels: 3, background: '#fd4831' } };

async function originalPhoto() {
  return sharp(colors).withMetadata({ orientation: 6 })
    .withExifMerge({ IFD0: { ImageDescription: marker } }).jpeg().toBuffer();
}

async function checkJPEG(bytes) {
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.height, 1600);
  assert.ok(meta.width < meta.height);
  for (const field of ['orientation', 'exif', 'xmp', 'iptc', 'icc']) assert.equal(meta[field], undefined, field);
  assert.equal(bytes.includes(Buffer.from(marker)), false);
}

test('a catalog image preserves orientation in the pixels and drops original metadata', async () => {
  const original = await originalPhoto();
  const metadata = await sharp(original).metadata();
  assert.equal(metadata.orientation, 6);
  assert.ok(metadata.exif.includes(Buffer.from(marker)));
  await checkJPEG(await sanitizeCatalogImage(original, 'image/jpeg'));
  const png = await sharp({ create: { width: 40, height: 20, channels: 4, background: '#00000000' } }).png().toBuffer();
  const webp = await sharp(colors).resize({ width: 40 }).webp().toBuffer();
  for (const [imageBytes, mime] of [[png, 'image/png'], [webp, 'image/webp']]) {
    const clean = await sanitizeCatalogImage(imageBytes, mime);
    const info = await sharp(clean).metadata();
    assert.equal(info.format, 'jpeg');
    assert.equal(info.width, 40);
    assert.equal(info.hasAlpha, false);
  }
  await assert.rejects(sanitizeCatalogImage(png, 'image/jpeg'), { status: 415, code: 'FORMATO_FOTO' });
  const corrupted = original.subarray(0, Math.round(original.length / 2));
  await assert.rejects(sanitizeCatalogImage(corrupted, 'image/jpeg'), { status: 422 });
});

test('the catalog route publishes only the clean derived image', {
  skip: !DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  process.env.JWT_SECRET = 'synthetic-catalog-photos-only';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { UPLOAD_DIR } = require('../src/middleware/upload');
  const { signAccessToken } = require('../src/services/token');
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE productos (id uuid); CREATE TEMP TABLE tickets (foto_url text);
    CREATE TEMP TABLE fotos (id uuid DEFAULT gen_random_uuid(), producto_id uuid, usuario_id uuid,
      url text, estado text, votos_positivos int DEFAULT 0, votos_negativos int DEFAULT 0, created_at timestamptz DEFAULT now());
    SET search_path TO pg_temp, pg_catalog;`);
  const product = randomUUID();
  await client.query('INSERT INTO productos VALUES ($1)', [product]);
  let lastDerivative;
  t.mock.method(pool, 'query', (sql, params) => {
    if (typeof sql === 'string' && sql.includes('INSERT INTO fotos')) {
      lastDerivative = path.join(UPLOAD_DIR, path.basename(params[2]));
    }
    return client.query(sql, params);
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const owner = randomUUID();
  const headers = { Authorization: `Bearer ${signAccessToken(owner)}` };
  const source = await originalPhoto();
  function uploadImage(type = 'image/jpeg', productId = product) {
    const body = new FormData();
    body.set('foto', new Blob([source], { type }), 'fixture.jpg');
    if (productId) body.set('producto_id', productId);
    return fetch(root + '/api/v1/fotos', { headers, method: 'POST', body });
  }
  assert.equal((await uploadImage('image/png')).status, 415);
  assert.equal((await uploadImage('image/jpeg', null)).status, 400);
  assert.equal((await uploadImage('image/jpeg', randomUUID())).status, 404);
  assert.equal((await client.query('SELECT * FROM fotos')).rowCount, 0);
  await client.query("ALTER TABLE fotos ADD CONSTRAINT reject_new_photo CHECK (estado <> 'pendiente') NOT VALID");
  const rejected = await uploadImage();
  assert.equal(rejected.status, 500);
  assert.equal(rejected.headers.get('cache-control'), 'no-store');
  assert.ok(lastDerivative);
  await assert.rejects(stat(lastDerivative), { code: 'ENOENT' });
  assert.equal((await client.query('SELECT * FROM fotos')).rowCount, 0);
  await client.query('ALTER TABLE fotos DROP CONSTRAINT reject_new_photo');
  const response = await uploadImage();
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { foto } = await response.json();
  assert.match(foto.url, /^\/uploads\/[a-f0-9-]{36}\.jpg$/);
  const stored = path.join(UPLOAD_DIR, path.basename(foto.url));
  t.after(() => unlink(stored).catch((error) => { if (error.code !== 'ENOENT') throw error; }));
  const publicPhoto = await fetch(root + foto.url);
  assert.equal(publicPhoto.status, 200);
  assert.equal(publicPhoto.headers.get('content-type'), 'image/jpeg');
  assert.equal(publicPhoto.headers.get('x-content-type-options'), 'nosniff');
  const served = Buffer.from(await publicPhoto.arrayBuffer());
  assert.deepEqual(served, await readFile(stored));
  await checkJPEG(served);
  assert.equal((await client.query('SELECT * FROM fotos')).rowCount, 1);
  const listUrl = root + '/api/v1/fotos?producto_id=' + product;
  const signedOut = await fetch(listUrl);
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.headers.get('cache-control'), 'no-store');
  const other = randomUUID();
  for (const [viewer, ownsPhoto] of [[owner, true], [other, false]]) {
    const result = await fetch(listUrl, { headers: { Authorization: `Bearer ${signAccessToken(viewer)}` } });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const { fotos: [view] } = await result.json();
    assert.equal(view.id, foto.id);
    assert.equal(view.es_mia, ownsPhoto);
    assert.equal(Object.hasOwn(view, 'usuario_id'), false);
    assert.doesNotMatch(JSON.stringify(view), new RegExp(owner));
  }

  // An ordinary catalog contribution can only be removed by its owner.
  const photoUrl = root + '/api/v1/fotos/' + foto.id;
  const unrelated = await fetch(photoUrl, {
    method: 'DELETE', headers: { Authorization: `Bearer ${signAccessToken(other)}` },
  });
  assert.equal(unrelated.status, 403);
  assert.equal(unrelated.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await readFile(stored), served);
  assert.equal((await client.query('SELECT id FROM fotos')).rowCount, 1);
  const removed = await fetch(photoUrl, { method: 'DELETE', headers });
  assert.equal(removed.status, 204);
  assert.equal(removed.headers.get('cache-control'), 'no-store');
  await assert.rejects(stat(stored), { code: 'ENOENT' });
  assert.equal((await client.query('SELECT id FROM fotos')).rowCount, 0);
  const refreshed = await fetch(listUrl, { headers });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(await refreshed.json(), { fotos: [] });
  assert.equal((await fetch(root + foto.url)).status, 404);
});
