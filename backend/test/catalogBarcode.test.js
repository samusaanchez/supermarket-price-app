const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');

test('barcode lookup distinguishes incomplete metadata, missing records and provider errors', async (t) => {
  process.env.JWT_SECRET = 'synthetic-only-catalog-barcode-test';
  const app = require('../src/index');
  const pool = require('../src/db/pool');
  const { signAccessToken } = require('../src/services/token');
  const db = t.mock.method(pool, 'query', () => { throw new Error('barcode lookup must not use the database'); });
  const request = globalThis.fetch;
  const barcode = '123450000008';
  const normalized = '0123450000008';
  const upstream = [];
  const calls = t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(new URL(url).origin, 'https://world.openfoodfacts.org');
    assert.equal(new URL(url).pathname, `/api/v2/product/${barcode}.json`);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!options.headers.Authorization);
    assert.match(options.headers['User-Agent'], /^SupermarketPriceApp\//);
    assert.ok(upstream.length);
    return Promise.resolve(upstream.shift());
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/productos/barcode`;
  const read = (code = barcode, authorized = true) => request(`${base}/${code}`, {
    headers: authorized ? { Authorization: `Bearer ${signAccessToken(randomUUID())}` } : {},
  });
  assert.equal((await read(barcode, false)).status, 401);
  assert.equal((await read('abc123')).status, 400);
  assert.equal(calls.mock.callCount(), 0);
  for (const [body, providerStatus, expectedStatus, expectedCode] of [
    [null, 404, 404, 'NO_ENCONTRADO'],
    [{ status: 0 }, 200, 404, 'NO_ENCONTRADO'],
    [{ status: 1 }, 200, 502, 'OFF_ERROR'],
    [{ status: 1, product: { code: '123450000009', product_name: 'Distinto ficticio' } }, 200, 502, 'OFF_ERROR'],
    [{ status: 1, code: normalized, product: { product_name_es: ' ', product_name: 9 } }, 200, 422, 'METADATOS_INCOMPLETOS'],
    [{}, 302, 502, 'OFF_ERROR'],
    [{}, 503, 502, 'OFF_ERROR'],
  ]) {
    upstream.push(Response.json(body, { status: providerStatus }));
    const response = await read();
    assert.equal(response.status, expectedStatus);
    assert.equal((await response.json()).error.code, expectedCode);
  }
  upstream.push(Response.json({ status: 1, code: normalized, product: {
    code: normalized, product_name_es: '   ', product_name: ' Producto ficticio ',
    brands: ['tipo incorrecto'], quantity: 5, image_front_url: 'https://example.invalid/image.jpg',
    image_url: 'https://images.openfoodfacts.org/images/products/012/345/000/0008/front_es.1.400.jpg',
    price: 0.01,
  } }));
  const success = await read();
  assert.equal(success.status, 200);
  assert.deepEqual((await success.json()).producto, {
    codigo_barras: barcode, nombre: 'Producto ficticio', marca: '', tamano: '',
    foto: 'https://images.openfoodfacts.org/images/products/012/345/000/0008/front_es.1.400.jpg',
  });
  assert.equal(db.mock.callCount(), 0);
  assert.equal(upstream.length, 0);
});
