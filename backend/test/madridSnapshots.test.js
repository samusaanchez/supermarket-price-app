const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { compare } = require('../scripts/compareMadridSnapshots');
const SOURCE = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales';
const snapshot = (fecha, ...sucursales) => ({ fuente: SOURCE, crs_origen: 'EPSG:25830', crs_destino: 'EPSG:4326', fechas_carga: [fecha], filas_sin_fecha_carga: 0,
  transformados: sucursales.length, sucursales,
  por_cadena: Object.fromEntries([...new Set(sucursales.map((r) => r.cadena))]
    .map((cadena) => [cadena, sucursales.filter((r) => r.cadena === cadena).length])) });
const row = (id_local, direccion = 'Calle Ficticia 18', fields = {}) => ({ id_local, cadena: 'Cadena ficticia', direccion,
  lat: 40.45, lng: -3.66, distrito: 'Distrito ficticio', ...fields });

test('census diff distinguishes a new store, minor changes, changed number and absence', () => {
  const before = snapshot('15/12/2026', row('1001'), row('1002'), row('1004'), row('1005'));
  const after = snapshot('16/12/2026', row('1003'), row('1002', 'Calle Ficticia 81'),
    row('1001', ' CALLE FICTICIA 18 ', { lat: 40.45003 }), row('1005'));
  const result = compare(before, after);
  assert.deepEqual(result.por_estado, { sin_cambio: 1, alta_para_revision: 1, metadatos_para_revision: 1,
    identidad_o_ubicacion_para_revision: 1, ausente_no_confirmada: 1 });
  assert.deepEqual(result.avisos_cobertura, []);
  assert.equal(result.completitud_verificada, false);
  assert.equal(result.ausencias_indican_cierre, false);
  assert.equal(result.escribe_bd, false);
  assert.equal(result.cambios, undefined);
  const details = compare(before, after, { includeDetails: true }).cambios;
  assert.deepEqual(details.map((r) => [r.id_local, r.motivos]), [['1001', ['ajuste_posicion']], ['1002', ['direccion']], ['1003', []], ['1004', []]]);
  assert.doesNotMatch(JSON.stringify(details), /Calle Ficticia/i);
});

test('census diff rejects duplicated identities, an incomplete file and unordered dates', () => {
  const before = snapshot('15/12/2026', row('1001'));
  assert.throws(() => compare(before, snapshot('16/12/2026', row('1002'), row('1002'))), /repetida/);
  assert.throws(() => compare(before, { ...snapshot('16/12/2026', row('1002')), transformados: 100 }), /completa/);
  assert.throws(() => compare(before, snapshot('14/12/2026', row('1002'))), /posterior/);
});

test('census diff rejects incoherent chain counts but only flags a self-consistent drop', () => {
  const a = Array.from({ length: 8 }, (_, i) => row(String(1000 + i)));
  const b = Array.from({ length: 2 }, (_, i) => row(String(2000 + i), undefined, { cadena: 'Otra cadena' }));
  const before = snapshot('15/12/2026', ...a, ...b);
  const after = snapshot('16/12/2026', ...a);
  assert.throws(() => compare(before, { ...after, por_cadena: { 'Cadena ficticia': 10 } }), /conteos por cadena/);
  assert.throws(() => compare(before, { ...after, crs_origen: 'EPSG:4326' }), /completa/);
  assert.throws(() => compare(before, { ...after, fechas_carga: ['31/02/2026'] }), /imposible/);
  const report = compare(before, after);
  assert.deepEqual(report.avisos_cobertura, [
    'caida_total_de_al_menos_20_por_ciento', 'alguna_cadena_anterior_ya_no_aparece',
  ]);
  assert.equal(report.completitud_verificada, false);
  assert.equal(report.por_estado.ausente_no_confirmada, 2);
});


test('census diff tracks the validated November 2026 archive without trusting a mismatched date', () => {
  const archive = 'https://datos.madrid.es/dataset/209548-0-censo-locales-historico/resource/209548-881-censo-locales-historico';
  const before = { ...snapshot('09/12/2026', row('1000')), fuente: archive, filas_sin_fecha_carga: 0 };
  const after = snapshot('16/12/2026', row('1000'));
  assert.equal(compare(before, after).fuente_anterior, archive);
  assert.equal(compare(before, after).fuente_nueva, SOURCE);
  assert.throws(() => compare({ ...before, fechas_carga: ['30/11/2026'] }, after), /fecha no coincide/);
  assert.throws(() => compare({ ...before, filas_sin_fecha_carga: 1 }, after), /completa/);
  const { inputRows } = require('../scripts/importMadridStores');
  assert.throws(() => inputRows(before, []), /prepare_madrid_import/);
});


test('census diff requires both ETRS89 loads after the coordinate transition', () => {
  const earlier = snapshot('16/09/2017', row('1001'));
  const later = snapshot('17/09/2017', row('1001'));
  assert.equal(compare(earlier, later).por_estado.sin_cambio, 1);
  for (const date of ['14/09/2017', '15/09/2017']) {
    const ambiguous = snapshot(date, row('1001'));
    assert.throws(() => compare(ambiguous, later), /posteriores al 15\/09\/2017/);
    assert.throws(() => compare(earlier, ambiguous), /posteriores al 15\/09\/2017/);
  }
});


test('census diff requires explicit coverage of load dates on both current files', () => {
  const previous = snapshot('15/12/2026', row('1001'));
  const next = snapshot('16/12/2026', row('1001'));
  for (const value of [undefined, null, '0', 1]) {
    assert.throws(() => compare({ ...previous, filas_sin_fecha_carga: value }, next), /completa/);
    assert.throws(() => compare(previous, { ...next, filas_sin_fecha_carga: value }), /completa/);
  }
  assert.equal(compare(previous, next).por_estado.sin_cambio, 1);
});


test('census diff does not coerce load-date containers into text', () => {
  const previous = snapshot('15/12/2026', row('1001'));
  const latest = snapshot('16/12/2026', row('1001'));
  for (const dates of [[['16/12/2026']], { 0: '16/12/2026', length: 1 }, '16/12/2026', [null], []]) {
    assert.throws(() => compare(previous, { ...latest, fechas_carga: dates }), /una sola fecha/);
  }
  assert.equal(compare(previous, latest).fecha_nueva, '2026-12-16');
});

test('census diff separates small coordinate changes from moves in either direction', () => {
  const before = snapshot('15/12/2026', row('1001'), row('1002'), row('1003'), row('1004'));
  // Approximate movement at 40.45°N: north 14.5/15.6 m, east 14.4/15.2 m.
  const after = snapshot('16/12/2026', row('1001', undefined, { lat: 40.45013 }),
    row('1002', undefined, { lat: 40.45014 }), row('1003', undefined, { lng: -3.65983 }),
    row('1004', undefined, { lng: -3.65982 }));
  const report = compare(before, after, { includeDetails: true });
  assert.equal(report.por_estado.metadatos_para_revision, 2);
  assert.equal(report.por_estado.identidad_o_ubicacion_para_revision, 2);
  assert.deepEqual(report.cambios.map(({ id_local, motivos }) => [id_local, motivos]), [
    ['1001', ['ajuste_posicion']], ['1002', ['posicion']],
    ['1003', ['ajuste_posicion']], ['1004', ['posicion']],
  ]);
  assert.equal(report.escribe_bd, false);
});

test('census diff CLI requires intact UTF-8 and does not report a replacement address', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'census-encoding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const anterior = path.join(dir, 'anterior.json');
  const nueva = path.join(dir, 'nueva.json');
  const first = snapshot('15/12/2026', row('1001', 'Calle Ficción 18'));
  const second = snapshot('16/12/2026', row('1001', 'Calle Ficción 18'));
  writeFileSync(anterior, JSON.stringify(first));
  const bytes = Buffer.from(JSON.stringify(second));
  const compareFiles = () => spawnSync(process.execPath,
    [path.join(__dirname, '../scripts/compareMadridSnapshots.js'), anterior, nueva], { encoding: 'utf8' });
  writeFileSync(nueva, bytes);
  const valid = compareFiles();
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).por_estado.sin_cambio, 1);
  const accentAt = bytes.indexOf(Buffer.from('ó'));
  assert.ok(accentAt >= 0);
  const broken = Buffer.from(bytes);
  broken[accentAt + 1] = 0x28;
  for (const invalid of [broken, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes])]) {
    writeFileSync(nueva, invalid);
    const result = compareFiles();
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /No se pudo abrir un JSON local válido/);
    assert.doesNotMatch(result.stderr, /Ficción|nueva\.json/);
  }
});

test('census coverage flags the existing 20 percent boundary without declaring closure', () => {
  const identicalChain = Array.from({ length: 12 }, (_, i) => row(String(1600 + i)));
  const before = (count) => snapshot('15/12/2026', ...identicalChain.slice(0, count));
  const next = (kept) => snapshot('16/12/2026', ...identicalChain.slice(0, kept)
    .map((r) => ({ ...r, cadena: '  CADENA FICTÍCIA ' })));
  const drop = ['caida_total_de_al_menos_20_por_ciento'];
  for (const [count, kept, warnings] of [[9, 7, []], [11, 9, []], [10, 8, drop], [12, 8, drop]]) {
    const result = compare(before(count), next(kept));
    assert.deepEqual(result.avisos_cobertura, warnings);
    assert.equal(result.por_estado.ausente_no_confirmada, count - kept);
    assert.equal(result.por_estado.sin_cambio, kept);
    assert.equal(result.ausencias_indican_cierre, false);
    assert.equal(result.completitud_verificada, false);
  }
  assert.throws(() => compare(before(10), { ...next(8), fechas_carga: ['15/12/2026'] }), /posterior/);
});

test('unchanged total count does not hide a chain that is missing from the new census cut', () => {
  const retained = Array.from({ length: 8 }, (_, i) => row(String(6400 + i)));
  const vanished = [row('6500', undefined, { cadena: 'Cadena ausente' }), row('6501', undefined, { cadena: 'Cadena ausente' })];
  const added = [row('6600'), row('6601')];
  const report = compare(snapshot('15/12/2026', ...retained, ...vanished),
    snapshot('16/12/2026', ...added, ...retained), { includeDetails: true });
  assert.equal(report.locales_anteriores, 10);
  assert.equal(report.locales_nuevos, 10);
  assert.deepEqual(report.avisos_cobertura, ['alguna_cadena_anterior_ya_no_aparece']);
  assert.deepEqual(report.cambios.map(({ id_local, estado }) => [id_local, estado]), [
    ['6500', 'ausente_no_confirmada'], ['6501', 'ausente_no_confirmada'],
    ['6600', 'alta_para_revision'], ['6601', 'alta_para_revision'],
  ]);
  assert.equal(report.completitud_verificada, false);
  assert.equal(report.ausencias_indican_cierre, false);
  assert.equal(report.escribe_bd, false);
});

test('a district missing from one census cut does not prove closures or later openings', () => {
  const retained = Array.from({ length: 8 }, (_, i) => row(String(4100 + i), undefined,
    { distrito: 'Distrito Sierra de Prueba' }));
  const temporarilyAbsent = Array.from({ length: 2 }, (_, i) => row(String(4200 + i), undefined,
    { distrito: 'Distrito Lago de Prueba' }));
  const original = snapshot('14/12/2026', ...retained, ...temporarilyAbsent);
  const partial = snapshot('15/12/2026', ...retained);
  const restored = snapshot('16/12/2026', ...temporarilyAbsent, ...retained);

  const gap = compare(original, partial, { includeDetails: true });
  assert.deepEqual(gap.avisos_cobertura, ['caida_total_de_al_menos_20_por_ciento']);
  assert.deepEqual(gap.cambios, temporarilyAbsent.map(({ id_local }) =>
    ({ id_local, estado: 'ausente_no_confirmada', motivos: [] })));

  const recovery = compare(partial, restored, { includeDetails: true });
  assert.deepEqual(recovery.avisos_cobertura, []);
  assert.deepEqual(recovery.cambios, temporarilyAbsent.map(({ id_local }) =>
    ({ id_local, estado: 'alta_para_revision', motivos: [] })));

  const acrossGap = compare(original, restored, { includeDetails: true });
  assert.equal(acrossGap.por_estado.sin_cambio, 10);
  assert.deepEqual(acrossGap.cambios, []);
  for (const report of [gap, recovery, acrossGap]) {
    assert.equal(report.completitud_verificada, false);
    assert.equal(report.ausencias_indican_cierre, false);
    assert.equal(report.escribe_bd, false);
  }
});

test('the same local ID keeps spelling, district and street-number changes distinct', () => {
  const previous = snapshot('15/12/2026',
    row('5100', 'Calle Ejemplo 28', { distrito: 'Distrito Ficción' }),
    row('5101', 'Calle Ejemplo 28', { distrito: 'Distrito Ficción' }),
    row('5102', 'Calle Ejemplo 28', { distrito: 'Distrito Ficción' }));
  const next = snapshot('16/12/2026',
    row('5100', ' CALLE EJEMPLO 28 ', { distrito: 'DISTRITO FICCION' }),
    row('5101', 'Calle Ejemplo 28', { distrito: 'Distrito Ficticio Nuevo' }),
    row('5102', 'Calle Ejemplo 30', { distrito: 'Distrito Ficticio Nuevo' }));
  const report = compare(previous, next, { includeDetails: true });
  assert.deepEqual(report.por_estado, { sin_cambio: 1, alta_para_revision: 0,
    metadatos_para_revision: 1, identidad_o_ubicacion_para_revision: 1, ausente_no_confirmada: 0 });
  assert.deepEqual(report.cambios, [
    { id_local: '5101', estado: 'metadatos_para_revision', motivos: ['distrito'] },
    { id_local: '5102', estado: 'identidad_o_ubicacion_para_revision', motivos: ['direccion'] },
  ]);
  assert.equal(report.escribe_bd, false);
});
