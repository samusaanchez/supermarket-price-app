const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');

// Shadow prototype. This file is not called by the API or the app. Inputs
// stand in for evidence vetted upstream; text scores and prices prove no identity.
// Observation rows are the current non-revoked snapshot, with original observation
// dates. Mapping rows are an event stream and may carry revocations. Include all
// referenced products in candidates before cutting a text-only shortlist.
const DAY = 86400000;
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) ? ms / DAY : null;
}

function propose({ branchId, asOf, purchaseDate, purchaseDateConfirmed, code, size, candidates,
  observations = [], mappings = [], maxObservationAgeDays, maxMappingAgeDays }) {
  const until = day(asOf);
  const eligibleDate = (date) => date !== null && until !== null && date <= until;
  const fresh = (date, maxAge) => eligibleDate(date) && Number.isInteger(maxAge) && maxAge >= 0 && until - date <= maxAge;
  const dateByProduct = new Map();
  for (const row of observations) {
    const date = day(row.date);
    if (branchId == null || row.branchId !== branchId || row.state !== 'verified' || !fresh(date, maxObservationAgeDays)) continue;
    dateByProduct.set(row.productId, Math.max(dateByProduct.get(row.productId) ?? -Infinity, date));
  }

  // Resolve the evidence lifecycle before age filtering: a newer correction
  // must not reveal an older mapping again. On the same day, revocation wins.
  const newestByPeriod = new Map();
  const purchased = purchaseDateConfirmed === true ? day(purchaseDate) : null;
  for (const row of mappings) {
    const date = day(row.date);
    const starts = day(row.validFrom);
    const ends = day(row.validThrough);
    if (branchId == null || row.branchId !== branchId || !code || row.code !== code ||
        !eligibleDate(purchased) || !['verified', 'revoked'].includes(row.state) || !eligibleDate(date) ||
        starts === null || ends === null || starts > purchased || purchased > ends) continue;
    const scope = JSON.stringify([row.productId, starts, ends]);
    const previous = newestByPeriod.get(scope);
    if (!previous || date > previous.date || (date === previous.date && row.state === 'revoked')) {
      newestByPeriod.set(scope, { productId: row.productId, date, state: row.state });
    }
  }
  // An overlapping older mapping is an unresolved conflict, even if only the
  // newer one has recent verification. Do not let age alone choose an identity.
  const applicable = [...newestByPeriod.values()].filter((row) => row.state === 'verified');
  const distinct = new Set(applicable.map(({ productId }) => productId));
  const mapped = distinct.size === 1 ? [...distinct].filter((productId) => applicable.some((row) =>
    row.productId === productId && fresh(row.date, maxMappingAgeDays))) : [];
  const exact = mapped.length === 1 ? candidates.find(({ id }) => id === mapped[0]) : null;
  const codeHint = exact && (!size || size === exact.size) ? exact.id : null;
  const rank = (entry) => [Number(entry.id === codeHint), !size || !entry.size ? 0 : size === entry.size ? 1 : -1,
    dateByProduct.get(entry.id) ?? -Infinity, Number.isFinite(entry.textScore) ? entry.textScore : 0];
  const ordered = [...candidates].sort((left, right) => {
    const a = rank(left);
    const b = rank(right);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? -1 : 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return { ordered: ordered.map(({ id }) => id), codeHint, needsConfirmation: true };
}

// Alternate presentation in the experiment only. A unique high text match
// from today's matcher is a comparison signal, never confirmation. Both
// candidates remain visible in a disagreement, with no strong code hint.
function showDisagreement(text, shadow) {
  const textLead = text.candidatos[0]?.id;
  const evidenceLead = shadow.ordered[0];
  if (text.clasificacion !== 'auto' || !textLead || !evidenceLead || textLead === evidenceLead ||
      !shadow.ordered.includes(textLead)) return { ...shadow, conflict: null };
  return { ...shadow, ordered: [textLead, ...shadow.ordered.filter((id) => id !== textLead)],
    codeHint: null, conflict: { textLead, evidenceLead } };
}

// A snapshot comparison key, not a signed token. A real caller would bind it
// to the account and recompute the same scope before saving in one transaction.
function scopedRevision({ lineId, branchId, asOf, purchaseDate, purchaseDateConfirmed, code, size, candidates, observations = [], mappings = [],
  maxObservationAgeDays, maxMappingAgeDays }) {
  if (!lineId || !branchId || day(asOf) === null) return null;
  const ids = new Set(candidates.map(({ id }) => id));
  const sorted = (rows) => [...new Set(rows.map((row) => JSON.stringify(row)))].sort();
  const payload = [lineId, branchId, asOf, purchaseDate, purchaseDateConfirmed, code, size, maxObservationAgeDays, maxMappingAgeDays,
    sorted(candidates.map(({ id, size, revision, textScore }) => [id, size, revision, textScore])),
    sorted(observations.filter((row) => row.branchId === branchId && ids.has(row.productId) && row.state === 'verified')
      .map(({ productId, date, evidenceId, revision }) => [productId, date, evidenceId, revision])),
    sorted(mappings.filter((row) => code && row.branchId === branchId && row.code === code &&
      ['verified', 'revoked'].includes(row.state) && day(row.date) !== null && day(row.date) <= day(asOf))
      .map(({ productId, date, state, validFrom, validThrough, evidenceId, revision }) =>
        [productId, date, state, validFrom, validThrough, evidenceId, revision])),
  ];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

// A review choice must refer to this line and to the same evidence revision.
// No return value from propose constitutes a confirmation or a price write.
function reviewedChoice({ proposal, lineId, revision, selection, currentRevision }) {
  if (!lineId || revision == null || revision !== currentRevision || lineId !== selection?.lineId ||
      !proposal.ordered.includes(selection?.productId)) return null;
  return selection.productId;
}

const context = { branchId: 'branch-a', asOf: '2026-08-15', purchaseDate: '2026-08-13', purchaseDateConfirmed: true, maxObservationAgeDays: 10, maxMappingAgeDays: 20 };
const small = { id: 'small', size: '250 g', textScore: 0.99 };
const large = { id: 'large', size: '500 g', textScore: 0.40 };
const observation = (productId, branchId, date, state = 'verified') => ({ productId, branchId, date, state });
const mapping = (productId, date, state = 'verified', branchId = 'branch-a') =>
  ({ productId, branchId, date, state, code: '00024', validFrom: '2026-01-01', validThrough: '2026-12-31' });

test('shadow ranking uses only recent verified evidence at the exact branch', () => {
  const result = propose({ ...context, candidates: [small, large], observations: [
    observation('small', 'branch-b', '2026-08-15'), observation('small', 'branch-a', '2026-08-04'),
    observation('small', 'branch-a', '2026-08-15', 'unverified'), observation('small', 'branch-a', '2026-08-16'),
    observation('large', 'branch-a', '2026-08-13'),
  ] });
  assert.deepEqual(result, { ordered: ['large', 'small'], codeHint: null, needsConfirmation: true });
  assert.deepEqual(propose({ ...context, candidates: [{ ...small, price: 1.33 }], printedPrice: 1.33 }),
    { ordered: ['small'], codeHint: null, needsConfirmation: true });
});

test('same-branch article codes can suggest a candidate but do not confirm it', () => {
  const input = { ...context, code: '00024', candidates: [small, large], mappings: [mapping('large', '2026-08-05')] };
  assert.deepEqual(propose(input), { ordered: ['large', 'small'], codeHint: 'large', needsConfirmation: true });
  assert.equal(propose({ ...input, candidates: [small,
    { id: 'second', textScore: 0.9 }, { id: 'third', textScore: 0.8 }, large],
  }).ordered[0], 'large'); // The verified code finds a match outside the text-only top three.
  assert.equal(propose({ ...input, code: '24' }).codeHint, null);
  assert.deepEqual(propose({ ...input, size: '250 g' }), { ordered: ['small', 'large'], codeHint: null, needsConfirmation: true });
  assert.equal(propose({ ...input, branchId: 'branch-b' }).codeHint, null);
  assert.equal(propose({ ...input, asOf: undefined }).codeHint, null);
});

test('conflicting, stale, revoked or replaced codes do not silently resolve identity', () => {
  const input = { ...context, code: '00024', candidates: [small, large] };
  const first = mapping('large', '2026-08-05');
  const second = mapping('small', '2026-08-13');
  const withdrawn = mapping('large', '2026-08-05', 'revoked');
  assert.equal(propose({ ...input, mappings: [first, second] }).codeHint, null);
  assert.equal(propose({ ...input, candidates: [small], mappings: [first, second] }).codeHint, null);
  assert.equal(propose({ ...input, mappings: [withdrawn, first] }).codeHint, null);
  assert.equal(propose({ ...input, mappings: [mapping('large', '2026-07-10')] }).codeHint, null);
  assert.equal(propose({ ...input, mappings: [first, mapping('large', '2026-08-08', 'revoked'), second] }).codeHint, 'small');
  assert.equal(propose({ ...input, mappings: [first, mapping('small', '2026-08-16')] }).codeHint, 'large');
});

test('a package-size conflict ranks below unknown size and a correction invalidates old review', () => {
  const proposal = propose({ ...context, size: '250 g', candidates: [large, { id: 'unknown', textScore: 0.15 }, small],
    observations: [observation('large', 'branch-a', '2026-08-15')] });
  assert.deepEqual(proposal.ordered, ['small', 'unknown', 'large']);
  const review = { proposal, lineId: 'line-1', revision: 2, currentRevision: 2 };
  const selection = { lineId: 'line-1', productId: 'small' };
  assert.equal(reviewedChoice(review), null);
  assert.equal(reviewedChoice({ ...review, selection }), 'small');
  assert.equal(reviewedChoice({ ...review, selection, currentRevision: 3 }), null);
  assert.equal(reviewedChoice({ ...review, selection: { ...selection, lineId: 'line-2' } }), null);
  assert.equal(reviewedChoice({ ...review, selection: { ...selection, productId: 'other' } }), null);
});


test('shadow revalidation ignores unrelated branches and prices but detects relevant corrections', () => {
  const lineId = 'line-1';
  const verified = { ...observation('small', 'branch-a', '2026-08-13'), evidenceId: 'o1', revision: '1', price: 1.20 };
  const original = { ...context, lineId, code: '00024', candidates: [small, large], observations: [verified],
    mappings: [mapping('small', '2026-08-13')] };
  const revision = scopedRevision(original);
  const proposal = propose(original);
  const selection = { lineId, productId: 'small' };
  const apply = (updated) => reviewedChoice({ proposal, lineId, revision, selection, currentRevision: scopedRevision(updated) });
  assert.equal(apply({ ...original, candidates: [large, small],
    observations: [{ ...verified, price: 1.50 }, observation('small', 'branch-b', '2026-08-14')],
    mappings: [...original.mappings, mapping('large', '2026-08-14', 'revoked', 'branch-b')],
  }), 'small');
  assert.equal(apply({ ...original, mappings: [...original.mappings, mapping('small', '2026-08-14', 'revoked')] }), null);
  assert.equal(apply({ ...original, mappings: [...original.mappings, mapping('outside-shortlist', '2026-08-14')] }), null);
  assert.equal(apply({ ...original, candidates: [{ ...small, size: '300 g' }, large] }), null);
  assert.equal(apply({ ...original, observations: [{ ...verified, revision: '2' }] }), null);
  assert.equal(apply({ ...original, observations: [{ ...verified, state: 'revoked' }] }), null);
  assert.equal(apply({ ...original, lineId: 'line-2' }), null);
});


test('reused article codes depend on a confirmed purchase date and current evidence', () => {
  const older = { ...mapping('small', '2026-08-05'), validFrom: '2025-01-01', validThrough: '2025-12-31' };
  const current = mapping('large', '2026-08-08');
  const input = { ...context, code: '00024', candidates: [small, large], mappings: [older, current] };
  const hint = (change = {}) => propose({ ...input, ...change }).codeHint;
  assert.equal(hint(), 'large');
  assert.equal(hint({ purchaseDate: '2025-12-31' }), 'small');
  assert.equal(hint({ purchaseDateConfirmed: false }), null);
  assert.equal(hint({ purchaseDate: null }), null);
  assert.equal(hint({ purchaseDate: '2026-08-16' }), null);
  const overlappingStale = { ...older, date: '2026-06-01', validThrough: '2026-08-13' };
  assert.equal(hint({ mappings: [current, overlappingStale] }), null);
  const revoked = { ...older, state: 'revoked', date: '2026-08-12' };
  assert.equal(hint({ purchaseDate: '2025-12-31', mappings: [older, revoked, current] }), null);
  assert.equal(hint({ mappings: [{ ...current, validThrough: null }] }), null);
  assert.notEqual(scopedRevision({ ...input, lineId: 'line-1' }),
    scopedRevision({ ...input, lineId: 'line-1', purchaseDate: '2025-12-31' }));
});

// Intentionally selected synthetic cases. Counts measure these scenarios, not
// accuracy on photographed receipts, production catalogue coverage or users.
test('compare current PostgreSQL text candidates with the shadow evidence matrix', {
  skip: !process.env.RECEIPT_PHOTO_TEST_DB && 'Configura RECEIPT_PHOTO_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  const { Client } = require('pg');
  const { matchRows } = require('../src/services/receiptMatching');
  const client = new Client({ connectionString: process.env.RECEIPT_PHOTO_TEST_DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE productos (
    id text, nombre text, marca text, tamano text, presentacion text, variante text
  ); INSERT INTO productos VALUES
    ('a250','SEMILLAS','TOSTADAS','250 g','BOLSA',NULL),
    ('b500','SEMILLAS','TOSTADAS','500 g','BOLSA',NULL),
    ('c750','SEMILLAS','TOSTADAS','750 g','BOLSA',NULL),
    ('d1000','SEMILLAS','TOSTADAS','1 kg','BOLSA',NULL),
    ('tea','TÉ','NEGRO','20 bolsas','CAJA',NULL),
    ('juice-red','ZUMO','NUBE ROJO','1 L','ENVASE',NULL),
    ('juice-original','ZUMO','NUBE','1 L','ENVASE',NULL),
    ('milk-prado','LECHE','PRADO','1 L','ENVASE',NULL);`);
  const [seeds, tea, juice] = await matchRows(client, [
    { texto: 'SEMILLAS TOSTADAS', precio: 2.75 }, { texto: 'TÉ NEGRO', precio: 1.50 },
    { texto: 'ZUMO NUBE ROJO', precio: 1.25 },
  ]);
  assert.equal(seeds.clasificacion, 'revisar');
  assert.equal(tea.clasificacion, 'auto');
  const toCandidates = ({ candidatos }) => candidatos.map(({ id, tamano, similitud }) =>
    ({ id, size: tamano, textScore: Number(similitud) }));
  const base = toCandidates(seeds);
  assert.deepEqual(base.map(({ id }) => id), ['a250', 'b500', 'c750']);
  const extraFromVerifiedMapping = { id: 'd1000', size: '1 kg' };
  const juiceCandidates = toCandidates(juice);
  assert.equal(juiceCandidates[0].id, 'juice-red');
  assert.ok(juiceCandidates.some(({ id }) => id === 'juice-original'));
  assert.ok(!juiceCandidates.some(({ id }) => id === 'milk-prado'));
  const misleadingCodeCandidate = { id: 'milk-prado', size: '1 L' };
  const scenarios = [
    ['same-branch observation', base, { observations: [observation('b500', 'branch-a', '2026-08-14')] }, 'b500', 'b500'],
    ['visible size', base, { size: '750 g' }, 'c750', 'c750'],
    ['valid code outside text shortlist', [...base, extraFromVerifiedMapping], { code: '00024', mappings: [mapping('d1000', '2026-08-12')] }, 'd1000', 'd1000'],
    ['same chain is not same branch', base, { observations: [observation('b500', 'branch-b', '2026-08-14')] }, 'b500', 'a250'],
    ['ambiguous without evidence', base, {}, null, 'a250'],
    ['price similarity is not identity', base, { printedPrice: 2.75 }, null, 'a250'],
    ['text already correct', toCandidates(tea), {}, 'tea', 'tea', null, tea],
    ['frequent lookalike observed in branch', juiceCandidates, {
      size: '1 L', observations: [observation('juice-original', 'branch-a', '2026-08-14')],
    }, 'juice-red', 'juice-original', null, juice],
    ['OCR code error matches an unrelated verified product', [...juiceCandidates, misleadingCodeCandidate], {
      size: '1 L', code: '00024', mappings: [mapping('milk-prado', '2026-08-14')],
    }, 'juice-red', 'milk-prado', 'milk-prado', juice],
    ['verified code is right despite misleading text', [...juiceCandidates, misleadingCodeCandidate], {
      size: '1 L', code: '00024', mappings: [mapping('milk-prado', '2026-08-14')],
    }, 'milk-prado', 'milk-prado', 'milk-prado', juice],
    ['correct item absent from catalogue', base, { printedPrice: 2.75 }, 'not-in-catalogue', 'a250'],
  ];
  let labelled = 0;
  const outcomes = { improved: 0, same: 0, worse: 0 };
  let notInCatalogue = 0;
  let before = 0;
  let after = 0;
  let withGuard = 0;
  let conflicts = 0;
  const guardOutcomes = { improved: 0, same: 0, worse: 0 };
  for (const [name, candidates, signal, expected, top, expectedCodeHint, text = seeds] of scenarios) {
    const shadow = propose({ ...context, ...signal, candidates });
    assert.equal(shadow.ordered[0], top, name);
    assert.equal(shadow.needsConfirmation, true, name);
    const guarded = showDisagreement(text, shadow);
    assert.equal(guarded.needsConfirmation, true, name);
    assert.equal(reviewedChoice({ proposal: guarded, lineId: 'line-1', revision: 'r1', currentRevision: 'r1' }), null, name);
    if (guarded.conflict) {
      conflicts++;
      assert.deepEqual(guarded.ordered.slice(0, 2), [guarded.conflict.textLead, guarded.conflict.evidenceLead], name);
      assert.equal(guarded.codeHint, null, name);
    } else assert.deepEqual(guarded.ordered, shadow.ordered, name);
    assert.equal(shadow.codeHint, expectedCodeHint ?? (name === 'valid code outside text shortlist' ? 'd1000' : null), name);
    assert.equal(reviewedChoice({ proposal: shadow, lineId: 'line-1', revision: 'r1', currentRevision: 'r1' }), null, name);
    if (expected === 'not-in-catalogue') {
      assert.ok(!shadow.ordered.includes(expected));
      notInCatalogue++;
    } else if (expected !== null) {
      assert.ok(shadow.ordered.includes(expected), name);
      labelled++;
      const plainCorrect = Number(candidates[0].id === expected);
      const shadowCorrect = Number(shadow.ordered[0] === expected);
      before += plainCorrect;
      after += shadowCorrect;
      const guardedCorrect = Number(guarded.ordered[0] === expected);
      withGuard += guardedCorrect;
      guardOutcomes[guardedCorrect > plainCorrect ? 'improved' : guardedCorrect < plainCorrect ? 'worse' : 'same']++;
      outcomes[shadowCorrect > plainCorrect ? 'improved' : shadowCorrect < plainCorrect ? 'worse' : 'same']++;
    }
  }
  assert.deepEqual({ labelled, before, after, withGuard, conflicts, notInCatalogue },
    { labelled: 8, before: 3, after: 5, withGuard: 6, conflicts: 3, notInCatalogue: 1 });
  assert.deepEqual(outcomes, { improved: 4, same: 2, worse: 2 });
  assert.deepEqual(guardOutcomes, { improved: 3, same: 5, worse: 0 });
});
