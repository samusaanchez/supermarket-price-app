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

module.exports = { BUSY, createOcrGate };
