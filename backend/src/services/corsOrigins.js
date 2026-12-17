const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function normalizeOrigin(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function corsOrigins({ nodeEnv = process.env.NODE_ENV, configured = process.env.CORS_ALLOWED_ORIGINS } = {}) {
  const localDevelopment = !nodeEnv || nodeEnv === 'development' || nodeEnv === 'test';
  const allowed = new Set();
  for (const raw of (configured || '').split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const url = normalizeOrigin(raw);
    if (!url || (!localDevelopment && url.protocol !== 'https:')) {
      throw new Error('CORS_ALLOWED_ORIGINS debe contener solo orígenes HTTP(S) válidos; fuera de desarrollo usa HTTPS.');
    }
    allowed.add(url.origin);
  }
  return (origin, done) => {
    const url = normalizeOrigin(origin);
    if (!url || origin !== url.origin) return done(null, false);
    const localOrigin = localDevelopment && LOOPBACK.has(url.hostname);
    return done(null, allowed.has(url.origin) || localOrigin);
  };
}

module.exports = { corsOrigins };
