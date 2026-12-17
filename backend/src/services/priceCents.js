// pg returns NUMERIC prices as decimal strings. Keep arithmetic exact until JSON.
function toCents(value) {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!parts) throw new Error('Unexpected decimal price');
  return BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0'));
}

function fromCents(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

module.exports = { toCents, fromCents };
