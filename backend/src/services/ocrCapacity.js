const { performance } = require('node:perf_hooks');

const BUSY = Symbol('OCR_BUSY');

// Each process runs at most one recognition job. There is no background queue.
function createOcrGate() {
  let occupied = false;
  return async function tryRun(job) {
    if (occupied) return BUSY;
    occupied = true;
    try {
      return await job();
    } finally {
      occupied = false;
    }
  };
}

function createOcrBudget({ limit = 6, windowMs = 60_000, maxKeys = 2048, clock = () => performance.now() } = {}) {
  const starts = new Map();
  let nextCleanup = 0;
  // The window measures elapsed time, independent of changes to the calendar clock.
  return (userId, now = clock()) => {
    if (now >= nextCleanup) {
      for (const [id, times] of starts) if (times.at(-1) <= now - windowMs) starts.delete(id);
      nextCleanup = now + windowMs;
    }
    const recent = (starts.get(userId) ?? []).filter((at) => at > now - windowMs);
    if (recent.length >= limit) {
      const error = new Error('Se alcanzó el límite temporal de lecturas OCR');
      error.code = 'OCR_LIMITE_USUARIO';
      error.retryAfter = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      throw error;
    }
    if (!starts.has(userId) && starts.size >= maxKeys) return;
    starts.set(userId, [...recent, now]);
  };
}

module.exports = { BUSY, createOcrGate, createOcrBudget };
