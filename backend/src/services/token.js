const jwt = require('jsonwebtoken');

const ALGORITHM = 'HS256';
const MIN_SECRET_BYTES = 32;
const DURATION_WITH_UNIT = /^[1-9]\d*(s|m|h|d)$/;
const SECRET = process.env.JWT_SECRET;
const ACCESS_EXPIRES = process.env.JWT_EXPIRES_IN || '1h';
const REFRESH_EXPIRES = process.env.REFRESH_TOKEN_EXPIRES_IN || '7d';

if (!SECRET || !SECRET.trim()) {
  throw new Error('JWT_SECRET no está definido en el .env');
}

if (process.env.NODE_ENV === 'production') {
  if (Buffer.byteLength(SECRET.trim(), 'utf8') < MIN_SECRET_BYTES) {
    throw new Error('JWT_SECRET debe tener al menos 32 bytes en producción');
  }
  for (const [name, value] of [
    ['JWT_EXPIRES_IN', ACCESS_EXPIRES],
    ['REFRESH_TOKEN_EXPIRES_IN', REFRESH_EXPIRES],
  ]) {
    if (!DURATION_WITH_UNIT.test(value) || value.length > 10) {
      throw new Error(`${name} debe ser un plazo positivo con unidad s, m, h o d`);
    }
  }
}

function signAccessToken(userId) {
  return jwt.sign({ sub: userId, type: 'access' }, SECRET, {
    algorithm: ALGORITHM,
    expiresIn: ACCESS_EXPIRES,
  });
}

function signRefreshToken(userId) {
  return jwt.sign({ sub: userId, type: 'refresh' }, SECRET, {
    algorithm: ALGORITHM,
    expiresIn: REFRESH_EXPIRES,
  });
}

function verify(token) {
  return jwt.verify(token, SECRET, { algorithms: [ALGORITHM] });
}

module.exports = { signAccessToken, signRefreshToken, verify };
