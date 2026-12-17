// Per-process fixed windows, with bounded memory and no trust in proxy headers.
function createCounter({ limit, windowMs, maxKeys }) {
  const counters = new Map();
  let nextCleanup = 0;
  return function count(key, now = Date.now()) {
    if (now >= nextCleanup) {
      for (const [id, bucket] of counters) if (bucket.reset <= now) counters.delete(id);
      nextCleanup = now + windowMs;
    }
    let bucket = counters.get(key);
    if (bucket && bucket.reset <= now) {
      counters.delete(key);
      bucket = undefined;
    }
    if (!bucket && counters.size >= maxKeys) return Math.max(1, Math.ceil((nextCleanup - now) / 1000));
    if (!bucket) {
      bucket = { reset: now + windowMs, count: 0 };
      counters.set(key, bucket);
    }
    if (bucket.count >= limit) return Math.max(1, Math.ceil((bucket.reset - now) / 1000));
    bucket.count++;
    return 0;
  };
}

function authAttempts({ limit, windowMs = 60_000, maxKeys = 2048 }) {
  const count = createCounter({ limit, windowMs, maxKeys });
  return (req, res, next) => {
    const retry = count(req.ip ?? req.socket.remoteAddress ?? 'unknown');
    if (!retry) return next();
    return res.set('Retry-After', String(retry)).status(429).json({
      error: { code: 'DEMASIADOS_INTENTOS', message: 'Demasiados intentos. Espera un momento y vuelve a probar.' },
    });
  };
}

module.exports = { authAttempts, createCounter };
