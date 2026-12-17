const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');

process.env.JWT_SECRET = 'synthetic-only-secret-auth-input-test';
const app = require('../src/index');
const pool = require('../src/db/pool');

async function startTestApp(t) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
  return (path, body) => fetch(root + path, {
    method: 'POST',
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body }),
  });
}

test('auth rejects missing, wrongly typed and malformed bodies as JSON', async (t) => {
  const request = await startTestApp(t);
  const unexpectedQuery = t.mock.method(pool, 'query', () => { throw new Error('unexpected DB query'); });
  const invalid = [
    ['/register', undefined], ['/register', JSON.stringify({ email: 1, password: 'synthetic-example' })],
    ['/register', JSON.stringify({ email: 'nobody@example.invalid', password: 'á'.repeat(37) })],
    ['/login', JSON.stringify({ email: 'nobody@example.invalid', password: {} })],
    ['/refresh', JSON.stringify({ refreshToken: [] })],
    ['/login', '{'],
  ];
  for (const [path, body] of invalid) {
    const res = await request(path, body);
    assert.equal(res.status, 400, path);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const response = await res.json();
    assert.equal(response.error.code, 'DATOS_INVALIDOS');
  }
  assert.equal(unexpectedQuery.mock.callCount(), 0);
});

test('auth does not cache tokens and returns the same message for failed login', async (t) => {
  const request = await startTestApp(t);
  const passwordService = require('../src/services/password');
  const hash = await passwordService.hash('synthetic-long-pass');
  t.mock.method(pool, 'query', (sql, values) => Promise.resolve({
    rows: sql.startsWith('SELECT') && values[0] === 'sample@example.invalid' ? [{
      id: '7cf17698-fea6-4ba1-9f5c-9b8b5fbacf77', email: values[0], password_hash: hash,
    }] : [],
  }));
  const unseen = await request('/login', JSON.stringify({ email: 'unknown@example.invalid', password: 'wrong-password' }));
  const wrong = await request('/login', JSON.stringify({ email: 'sample@example.invalid', password: 'wrong-password' }));
  assert.equal(unseen.status, 401);
  assert.equal(wrong.status, 401);
  assert.deepEqual(await unseen.json(), await wrong.json());
  const ok = await request('/login', JSON.stringify({ email: 'sample@example.invalid', password: 'synthetic-long-pass' }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.ok((await ok.json()).accessToken);
});

test('attempt counters recover after expiry and cap memory per process', () => {
  const { createCounter } = require('../src/middleware/authAttempts');
  const counter = createCounter({ limit: 2, windowMs: 5000, maxKeys: 2 });
  assert.equal(counter('source-a', 1000), 0);
  assert.equal(counter('source-a', 1000), 0);
  assert.equal(counter('source-a', 1000), 5);
  assert.equal(counter('source-b', 1000), 0);
  assert.equal(counter('source-c', 1000), 5);
  assert.equal(counter('source-c', 6000), 0);
});
