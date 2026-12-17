const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const FAKE_SECRET = 'solo-pruebas-secreto-local-que-nunca-se-debe-usar';
const SUBJECT = '6e9d52f4-a36f-42dc-a51e-af2d00d09f30';

function inProduction(code, overrides = {}) {
  const env = { ...process.env };
  delete env.JWT_EXPIRES_IN;
  delete env.REFRESH_TOKEN_EXPIRES_IN;
  return spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const jwt = require('jsonwebtoken');
    const tokens = require('./src/services/token');
    const subject = ${JSON.stringify(SUBJECT)};
    ${code}
  `], {
    cwd: __dirname + '/..',
    env: { ...env, NODE_ENV: 'production', JWT_SECRET: FAKE_SECRET, ...overrides },
    encoding: 'utf8',
    timeout: 5000,
  });
}

test('emite tokens de acceso y renovación HS256 con sus plazos', () => {
  const child = inProduction(`
    for (const [token, type, ttl] of [
      [tokens.signAccessToken(subject), 'access', 3600],
      [tokens.signRefreshToken(subject), 'refresh', 604800],
    ]) {
      assert.equal(jwt.decode(token, { complete: true }).header.alg, 'HS256');
      const claims = tokens.verify(token);
      assert.equal(claims.sub, subject);
      assert.equal(claims.type, type);
      assert.equal(claims.exp - claims.iat, ttl);
    }
  `);
  assert.equal(child.status, 0, child.stderr);
});

test('mantiene compatibilidad con tokens válidos previos; rechaza expirados y otra firma', () => {
  const child = inProduction(`
    assert.equal(tokens.verify(jwt.sign({ sub: subject, type: 'access' },
      process.env.JWT_SECRET, { expiresIn: '1h' })).sub, subject);
    assert.throws(() => tokens.verify(jwt.sign({ sub: subject },
      process.env.JWT_SECRET, { expiresIn: -60 })), { name: 'TokenExpiredError' });
    assert.throws(() => tokens.verify(jwt.sign({ sub: subject }, 'otra-clave-de-prueba')),
      { name: 'JsonWebTokenError' });
    assert.throws(() => tokens.verify(jwt.sign({ sub: subject },
      process.env.JWT_SECRET, { algorithm: 'HS384' })), { message: 'invalid algorithm' });
  `);
  assert.equal(child.status, 0, child.stderr);
});

for (const [name, value, error] of [
  ['JWT_SECRET', '', 'JWT_SECRET no está definido'],
  ['JWT_SECRET', 'demasiado-corto', 'JWT_SECRET debe tener al menos 32 bytes'],
  ['JWT_EXPIRES_IN', '3600', 'JWT_EXPIRES_IN debe ser un plazo positivo'],
  ['REFRESH_TOKEN_EXPIRES_IN', '0d', 'REFRESH_TOKEN_EXPIRES_IN debe ser un plazo positivo'],
]) {
  test(`producción rechaza una configuración inválida de ${name}: ${value || '(vacía)'}`, () => {
    const child = inProduction('', { [name]: value });
    assert.equal(child.status, 1, child.stderr);
    assert.ok(child.stderr.includes(error), child.stderr);
  });
}
