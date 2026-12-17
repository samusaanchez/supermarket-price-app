const assert = require('node:assert/strict');
const { test } = require('node:test');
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
