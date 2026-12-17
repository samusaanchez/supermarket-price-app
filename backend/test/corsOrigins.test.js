const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { corsOrigins } = require('../src/services/corsOrigins');
process.env.JWT_SECRET = "synthetic-only-cors-test-secret";
process.env.NODE_ENV = "test";
process.env.CORS_ALLOWED_ORIGINS = "";
const app = require('../src/index');

function allowed(policy, value) {
  let result;
  policy(value, (error, yes) => {
    assert.ifError(error);
    result = yes;
  });
  return result;
}

test('development permits random-port loopback but not a remote site', () => {
  const policy = corsOrigins({ nodeEnv: 'development', configured: '' });
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(allowed(policy, `http://${host}:52319`), true);
  }
  assert.equal(allowed(policy, 'https://web.example.invalid'), false);
  assert.equal(allowed(policy, 'null'), false);
});

test('production only permits explicit HTTPS origins with exact port', () => {
  const options = { nodeEnv: 'production', configured: ' https://web.example.invalid:8443/ , https://home.example.invalid ' };
  const policy = corsOrigins(options);
  assert.equal(allowed(policy, 'https://web.example.invalid:8443'), true);
  assert.equal(allowed(policy, 'https://web.example.invalid'), false);
  assert.equal(allowed(policy, 'https://home.example.invalid'), true);
  assert.equal(allowed(policy, 'http://localhost:52319'), false);
  assert.equal(allowed(policy, undefined), false);
  for (const configured of ['*', 'http://web.example.invalid', 'https://web.example.invalid/path', 'https://user@web.example.invalid']) {
    assert.throws(() => corsOrigins({ ...options, configured }), /CORS_ALLOWED_ORIGINS/);
  }
});

test('API responds to web preflight and works normally without Origin', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const origin = 'http://localhost:52319';
  const preflight = await fetch(`${base}/listas/1`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization,content-type' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization,Content-Type');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  const rejected = await fetch(`${base}/ping`, { headers: { Origin: 'https://remote.example.invalid' } });
  assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  assert.ok(rejected.headers.get('vary')?.includes('Origin'));
  const native = await fetch(`${base}/ping`);
  assert.deepEqual(await native.json(), { message: 'pong' });
});
