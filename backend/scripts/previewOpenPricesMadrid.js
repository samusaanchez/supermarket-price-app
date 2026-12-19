const fs = require('node:fs');
const { inputRows } = require('./importMadridStores');

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 500;
const MAX_DISTANCE_M = 50;
const SOURCE = 'Open Prices (Open Food Facts) · ODbL 1.0';

const validId = (id) => Number.isSafeInteger(id) && id > 0;
const fold = (value) => typeof value === 'string'
  ? value.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ')
  : '';

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validGtin(value) {
  if (typeof value !== 'string' || !/^(?:\d{8}|\d{12,14})$/.test(value) || /^0+$/.test(value)) return false;
  const check = Number(value.slice(-1));
  const checksum = [...value.slice(0, -1)].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - checksum % 10) % 10 === check;
}

function near(lat, lng, store) {
  const radians = Math.PI / 180;
  const dx = (lng - store.lng) * radians * Math.cos((lat + store.lat) * radians / 2);
  const dy = (lat - store.lat) * radians;
  return Math.hypot(dx, dy) * 6_371_000 <= MAX_DISTANCE_M;
}

function preview(snapshot, stores, asOf, { includeCandidates = false } = {}) {
  const { items, total } = snapshot ?? {};
  if (!validDate(asOf)) throw new Error('Indica la fecha del informe en formato AAAA-MM-DD.');
  if (!Array.isArray(items) || items.length > MAX_ROWS) throw new Error('Se necesita una respuesta JSON de Open Prices con hasta 500 observaciones.');
  const seen = new Map();
  for (const row of items) if (validId(row?.id)) seen.set(row.id, (seen.get(row.id) ?? 0) + 1);
  const reasons = {};
  const candidates = [];
  let storesByBrand;
  const bump = (reason) => { reasons[reason] = (reasons[reason] ?? 0) + 1; };
  for (const row of items) {
    if (!validId(row?.id) || seen.get(row.id) !== 1 || row.duplicate_of != null) {
      bump('id_no_valido_o_duplicado'); continue;
    }
    if (!validDate(row.date) || row.date > asOf || row.currency !== 'EUR' ||
        typeof row.price !== 'number' || !Number.isFinite(row.price) || row.price <= 0 ||
        row.price >= 10000 || Number(row.price.toFixed(2)) !== row.price) {
      bump('fecha_o_importe_no_comparable'); continue;
    }
    // Open Prices PRODUCT observations with a barcode must leave price_per null.
    if (row.type !== 'PRODUCT' || !validGtin(row.product_code) || row.price_per != null ||
        row.price_is_discounted !== false || row.discount_type != null) {
      bump('producto_unidad_o_descuento_requiere_revision'); continue;
    }
    const location = row.location;
    if (location?.type !== 'OSM' || fold(location.osm_address_city) !== 'madrid' ||
        !Number.isFinite(location.osm_lat) || !Number.isFinite(location.osm_lon)) {
      bump('ubicacion_no_verificada_en_madrid'); continue;
    }
    const brand = fold(location.osm_brand);
    if (!brand) { bump('cadena_no_explicita'); continue; }
    // Group the reviewed stores once, only if a comparable observation needs them.
    if (!storesByBrand) {
      storesByBrand = new Map();
      for (const store of stores) {
        const key = fold(store.cadena);
        if (!storesByBrand.has(key)) storesByBrand.set(key, []);
        storesByBrand.get(key).push(store);
      }
    }
    const confirmed = (storesByBrand.get(brand) ?? []).filter((store) => near(location.osm_lat, location.osm_lon, store));
    if (confirmed.length !== 1) { bump('sucursal_no_univoca_entre_las_revisadas'); continue; }
    bump('candidata_revision_manual');
    if (includeCandidates) candidates.push({
      id_observacion: row.id, id_local: confirmed[0].id_local,
      gtin: row.product_code, fecha_observada: row.date, importe: row.price, moneda: 'EUR',
    });
  }
  const result = { fuente: SOURCE, fecha_informe: asOf, analizadas: items.length,
    total_en_respuesta: Number.isSafeInteger(total) && total >= items.length ? total : null,
    sucursales_revisadas: stores.length, por_motivo: reasons, escrito_en_bd: false };
  if (includeCandidates) result.candidatas = candidates;
  return result;
}

function load(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Usa un archivo JSON local de hasta 8 MiB.');
  // Reject malformed bytes instead of changing the evidence before comparison.
  // Keep rejecting a leading BOM, as with ordinary JSON.parse.
  return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file)));
}

function main(args) {
  if (args.length !== 4 && (args.length !== 5 || args[4] !== '--include-candidates')) {
    throw new Error('Uso: node scripts/previewOpenPricesMadrid.js observaciones.json candidatos.json revisados.json AAAA-MM-DD [--include-candidates]');
  }
  const [observations, census, reviewed, asOf] = args;
  const stores = inputRows(load(census), load(reviewed));
  const result = preview(load(observations), stores, asOf, { includeCandidates: args.length === 5 });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.code || error instanceof SyntaxError ? 'No se pudo leer un JSON local válido.' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { preview, validGtin };
