const assert = require('node:assert/strict');
const { test } = require('node:test');

// Prototype routing only; not part of the API, OCR, or catalogue lookup.
// GS1 check digit: https://www.gs1.org/services/how-calculate-check-digit-manually
// Restricted circulation: https://www.gs1.org/standards/id-keys/company-prefix
function validCheckDigit(code) {
  if (typeof code !== 'string' || !/^[0-9]+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  const body = [...code.slice(0, -1)].reverse();
  const sum = body.reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 3 : 1), 0);
  return Number(code.at(-1)) === (10 - sum % 10) % 10;
}

function evidenceRoute(origin, code) {
  const pending = (route) => ({ route, productId: null, needsConfirmation: true });
  if (origin === 'merchant-receipt') {
    if (typeof code !== 'string' || !/^[a-z0-9.-]+$/i.test(code)) return pending('review');
    return { ...pending('verified-branch-mapping-required'), code };
  }
  if (origin !== 'package-scan' || !validCheckDigit(code)) return pending('review');
  // Only classify explicitly listed restricted ranges in a raw 13-digit value.
  // Other lengths/representations still need a trusted lookup, never global identity by default.
  const restricted = code.length === 13 && /^(?:0000000|02[0-9]|04[0-9]|2[0-9]{2})/.test(code);
  return { ...pending(restricted ? 'restricted-code-review' : 'trusted-lookup-required'), code };
}

test('the same typed digits have separate package and merchant evidence routes', () => {
  const demonstration = '9520000000011'; // GS1 demonstration prefix; fixture is not looked up.
  assert.deepEqual(evidenceRoute('package-scan', demonstration),
    { route: 'trusted-lookup-required', code: demonstration, productId: null, needsConfirmation: true });
  assert.deepEqual(evidenceRoute('merchant-receipt', demonstration),
    { route: 'verified-branch-mapping-required', code: demonstration, productId: null, needsConfirmation: true });
  assert.equal(evidenceRoute('merchant-receipt', '00024').code, '00024');
  assert.notEqual(evidenceRoute('merchant-receipt', '00024').code, evidenceRoute('merchant-receipt', '24').code);
  assert.equal(evidenceRoute('unknown', demonstration).route, 'review');
});

test('all supported check digit lengths are structural checks only', () => {
  for (const code of ['95212340', '952012345672', '9520000000011', '19520000000018']) {
    assert.equal(validCheckDigit(code), true, code);
    assert.equal(evidenceRoute('package-scan', code).productId, null, code);
    const corrupt = code.slice(0, -1) + (Number(code.at(-1)) + 1) % 10;
    assert.equal(evidenceRoute('package-scan', corrupt).route, 'review', corrupt);
  }
  assert.equal(evidenceRoute('package-scan', 9520000000011).route, 'review');
  assert.equal(evidenceRoute('package-scan', '952000000001I').route, 'review');
  assert.equal(evidenceRoute('package-scan', ' 9520000000011').route, 'review');
});

test('restricted circulation examples do not take the general product lookup path', () => {
  for (const code of ['0200000012342', '0400000056784', '2000000098760', '0000000234566']) {
    assert.equal(validCheckDigit(code), true, code);
    assert.deepEqual(evidenceRoute('package-scan', code),
      { route: 'restricted-code-review', code, productId: null, needsConfirmation: true }, code);
  }
});
