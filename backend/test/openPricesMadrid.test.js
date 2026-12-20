const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { preview, validGtin } = require('../scripts/previewOpenPricesMadrid');

const store = { id_local: '9101', cadena: 'Cadena ficticia', lat: 40.45, lng: -3.65 };
const location = { type: 'OSM', osm_address_city: 'Madrid', osm_brand: 'cadéna ficticia', osm_lat: 40.45001, osm_lon: -3.65001 };
const price = { id: 999, type: 'PRODUCT', currency: 'EUR', price: 1.29, date: '2026-12-01',
  price_per: null, price_is_discounted: false, product_code: '00000017', location };

test('preview returns only summary by default, and never includes proof or owner data', () => {
  assert.equal(validGtin('00000017'), true);
  assert.equal(validGtin('00000018'), false);
  assert.equal(validGtin('00000000'), false);
  const item = { ...price, owner: 'synthetic-owner', proof: { file_path: 'synthetic-attachment' } };
  const data = { items: [item], total: 10 };
  assert.deepEqual(preview(data, [store], '2026-12-17'), {
    fuente: 'Open Prices (Open Food Facts) · ODbL 1.0', fecha_informe: '2026-12-17', analizadas: 1,
    total_en_respuesta: 10, sucursales_revisadas: 1, por_motivo: { candidata_revision_manual: 1 }, escrito_en_bd: false,
  });
  const result = preview(data, [store], '2026-12-17', { includeCandidates: true });
  assert.deepEqual(result.candidatas, [{ id_observacion: 999, id_local: '9101', gtin: '00000017', fecha_observada: '2026-12-01', importe: 1.29, moneda: 'EUR' }]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-owner|synthetic-attachment/);
});

test('duplicates, different branches, discounts and future dates are held out', () => {
  const data = { items: [price, { ...price }, { ...price, id: 12, price_is_discounted: true },
    { ...price, id: 13, date: '2026-12-18' }, { ...price, id: 14, location: { ...location, osm_lon: -3.63 } },
    { ...price, id: 15, location: { ...location, osm_brand: null } },
    { ...price, id: 16, location: { ...location, osm_address_city: 'Otra ciudad' } },
    { ...price, id: 17, price_per: 'KILOGRAM' }], total: 8 };
  assert.deepEqual(preview(data, [store], '2026-12-17').por_motivo, {
    id_no_valido_o_duplicado: 2, producto_unidad_o_descuento_requiere_revision: 2,
    fecha_o_importe_no_comparable: 1, sucursal_no_univoca_entre_las_revisadas: 1,
    cadena_no_explicita: 1, ubicacion_no_verificada_en_madrid: 1,
  });
  assert.deepEqual(preview({ items: [price] }, [store, { ...store, id_local: '9102' }], '2026-12-17').por_motivo,
    { sucursal_no_univoca_entre_las_revisadas: 1 });
});


test('Open Prices does not confuse a declared duplicate with an independently dated equal price', () => {
  const items = [
    { ...price, id: 31 }, { ...price, id: 32, date: '2026-12-02' },
    { ...price, id: 33, duplicate_of: 31 }, { ...price, id: 34, duplicate_of: 9999 },
    { ...price, id: 35 }, { ...price, id: 35, price: 2.29 },
  ];
  const report = preview({ items }, [store], '2026-12-17', { includeCandidates: true });
  assert.deepEqual(report.por_motivo, { candidata_revision_manual: 2, id_no_valido_o_duplicado: 4 });
  assert.deepEqual(report.candidatas.map(({ id_observacion, fecha_observada, importe }) =>
    [id_observacion, fecha_observada, importe]), [[31, '2026-12-01', 1.29], [32, '2026-12-02', 1.29]]);
  assert.equal(report.escrito_en_bd, false);
});

test('Open Prices checks proximity within the normalized brand without picking an ambiguous branch', () => {
  const stores = [store, { ...store, cadena: 'Otra cadena', id_local: '9102' },
    { ...store, cadena: 'CADÉNA  FICTICIA', lat: 40.4506, id_local: '9103' }];
  const items = [price,
    { ...price, id: 21, location: { ...location, osm_brand: ' OTRA CADENA ' } },
    { ...price, id: 22, location: { ...location, osm_lat: 40.4503 } },
    { ...price, id: 23, location: { ...location, osm_lat: 40.45061 } },
    { ...price, id: 24, location: { ...location, osm_brand: 'Tercera cadena' } }];
  const result = preview({ items }, stores, '2026-12-17', { includeCandidates: true });
  assert.deepEqual(result.por_motivo, { candidata_revision_manual: 3, sucursal_no_univoca_entre_las_revisadas: 2 });
  assert.deepEqual(result.candidatas.map(({ id_observacion, id_local }) => [id_observacion, id_local]),
    [[999, '9101'], [21, '9102'], [23, '9103']]);
  assert.equal(result.escrito_en_bd, false);
});

test('Open Prices preserves the distance cutoff for latitude and longitude offsets', () => {
  // At this latitude these offsets are about 49.82 m and 50.26 m north,
  // 49.92 m and 50.35 m east. Neither point depends on a rounding tie.
  const deltas = [[0.000448, 0], [0.000452, 0], [0, 0.000590], [0, 0.000595]];
  const items = deltas.map(([dLat, dLng], index) => ({ ...price, id: index + 1,
    location: { ...location, osm_lat: store.lat + dLat, osm_lon: store.lng + dLng } }));
  const result = preview({ items }, [store], '2026-12-17', { includeCandidates: true });
  assert.deepEqual(result.por_motivo, { candidata_revision_manual: 2, sucursal_no_univoca_entre_las_revisadas: 2 });
  assert.deepEqual(result.candidatas.map(({ id_observacion, id_local }) => [id_observacion, id_local]),
    [[1, store.id_local], [3, store.id_local]]);
  assert.equal(result.escrito_en_bd, false);
});

test('Open Prices evidence dates must be literal calendar days with a nonzero year', () => {
  const rows = ['0000-01-01', '1900-02-29', '2000-02-29', '2026-12-01'].map((date, index) =>
    ({ ...price, id: index + 1, date }));
  for (const date of rows.slice(0, 2).map((row) => row.date)) {
    assert.throws(() => preview({ items: [] }, [store], date), /fecha del informe/);
  }
  const report = preview({ items: rows }, [store], '2026-12-17', { includeCandidates: true });
  assert.deepEqual(report.por_motivo, { fecha_o_importe_no_comparable: 2, candidata_revision_manual: 2 });
  assert.deepEqual(report.candidatas.map(({ fecha_observada }) => fecha_observada), ['2000-02-29', '2026-12-01']);
  assert.equal(report.escrito_en_bd, false);
});

test('Open Prices separates analyzed observations from the optional response total', () => {
  const items = Array.from({ length: 500 }, (_, index) => ({ ...price, id: index + 1 }));
  for (const total of [undefined, 499, '500', 500.5, Number.MAX_SAFE_INTEGER + 1, 500, 501]) {
    const report = preview({ items, total }, [store], '2026-12-17');
    assert.equal(report.analizadas, 500);
    assert.equal(report.total_en_respuesta, [500, 501].includes(total) ? total : null);
    assert.deepEqual(report.por_motivo, { candidata_revision_manual: 500 });
    assert.equal(report.candidatas, undefined);
    assert.equal(report.escrito_en_bd, false);
  }
  assert.throws(() => preview({ items: [...items, { ...price, id: 501 }], total: 501 }, [store], '2026-12-17'), /hasta 500/);
});

test('Open Prices CLI rejects damaged local text without emitting a partial comparison', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-prices-encoding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const observations = path.join(dir, 'observations.json');
  const census = path.join(dir, 'census.json');
  const reviewed = path.join(dir, 'reviewed.json');
  const named = { ...store, cadena: 'Dia', direccion: 'Calle Ficticia 12' };
  const response = { items: [{ ...price, location: { ...location, osm_brand: 'Día' } }] };
  writeFileSync(census, JSON.stringify({
    fuente: 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales',
    crs_destino: 'EPSG:4326', fechas_carga: ['16/12/2026'], filas_sin_fecha_carga: 0, sucursales: [named],
  }));
  writeFileSync(reviewed, JSON.stringify([{ id_local: named.id_local, aprobado: true, evidencia_url: 'https://www.dia.es/' }]));
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '../scripts/previewOpenPricesMadrid.js'),
    observations, census, reviewed, '2026-12-17', '--include-candidates'], { encoding: 'utf8', timeout: 5000 });
  const original = Buffer.from(JSON.stringify(response));
  writeFileSync(observations, original);
  const intact = run();
  assert.equal(intact.status, 0, intact.stderr);
  assert.equal(JSON.parse(intact.stdout).candidatas[0].id_local, named.id_local);
  const accentAt = original.indexOf(Buffer.from('í'));
  assert.ok(accentAt >= 0);
  const damaged = Buffer.from(original);
  damaged[accentAt + 1] = 0x28;
  for (const input of [damaged, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), original])]) {
    writeFileSync(observations, input);
    const invalid = run();
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    assert.match(invalid.stderr, /No se pudo leer un JSON local válido/);
  }
});
