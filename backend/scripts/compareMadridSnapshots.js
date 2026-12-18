const fs = require('node:fs');
const path = require('node:path');

const SOURCE = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales';
const HISTORICAL_SOURCE = 'https://datos.madrid.es/dataset/209548-0-censo-locales-historico/resource/209548-881-censo-locales-historico';
const HISTORICAL_LOAD = '2026-12-09';
// Same boundary as scripts/prepare_madrid_import.py. The transition day is not unambiguous.
const COORDINATE_TRANSITION = '2017-09-15';
const MAX_INPUT = 8 * 1024 * 1024;
const MAX_STORES = 5000;
const POSITION_REVIEW_METERS = 15;
const MIN_ROWS_FOR_DROP_WARNING = 10;
const DROP_WARNING_SHARE = 0.2;

function normal(value) {
  return value.trim().normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/\s+/g, ' ');
}

function censusDate(values) {
  const match = Array.isArray(values) && values.length === 1 && typeof values[0] === 'string' && /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(values[0]);
  if (!match) throw new Error('Cada versión necesita una sola fecha censal DD/MM/AAAA.');
  const [, day, month, year] = match;
  const iso = `${year}-${month}-${day}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== iso || year === '0000') {
    throw new Error('No se puede usar una fecha censal imposible.');
  }
  return iso;
}

function snapshot(value) {
  if ((value?.fuente !== SOURCE && value?.fuente !== HISTORICAL_SOURCE) ||
      value.filas_sin_fecha_carga !== 0 ||
      value.crs_origen !== 'EPSG:25830' || value?.crs_destino !== 'EPSG:4326' || !Array.isArray(value.sucursales) ||
      !value.sucursales.length || value.sucursales.length > MAX_STORES || value.transformados !== value.sucursales.length) {
    throw new Error('Usa una salida completa de prepare_madrid_import.py con --include-candidates.');
  }
  const stores = new Map();
  const exactChains = new Map();
  const chains = new Map();
  for (const row of value.sucursales) {
    if (typeof row?.id_local !== 'string' || !/^\d{4,15}$/.test(row.id_local) || stores.has(row.id_local) ||
        typeof row.cadena !== 'string' || !row.cadena.trim() || typeof row.direccion !== 'string' || !row.direccion.trim() ||
        !Number.isFinite(row.lat) || row.lat < 40.2 || row.lat > 40.7 ||
        !Number.isFinite(row.lng) || row.lng < -4 || row.lng > -3.3 ||
        (row.distrito != null && typeof row.distrito !== 'string')) {
      throw new Error('El censo contiene una fila inválida o repetida; no se comparó.');
    }
    stores.set(row.id_local, row);
    exactChains.set(row.cadena, (exactChains.get(row.cadena) ?? 0) + 1);
    const chain = normal(row.cadena);
    chains.set(chain, (chains.get(chain) ?? 0) + 1);
  }
  const declared = value.por_cadena;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared) ||
      Object.keys(declared).length !== exactChains.size ||
      [...exactChains].some(([chain, count]) => !Object.hasOwn(declared, chain) || declared[chain] !== count)) {
    throw new Error('Los conteos por cadena no coinciden con las filas del censo.');
  }
  const date = censusDate(value.fechas_carga);
  if (date <= COORDINATE_TRANSITION) {
    throw new Error('La comparación ETRS89 requiere cargas posteriores al 15/09/2017.');
  }
  if (value.fuente === HISTORICAL_SOURCE && date !== HISTORICAL_LOAD) {
    throw new Error('La fecha no coincide con este recurso del histórico de Actividades.');
  }
  return { date, source: value.fuente, stores, chains };
}

function distance(a, b) {
  const deg = Math.PI / 180;
  const dy = (b.lat - a.lat) * deg;
  const dx = (b.lng - a.lng) * deg * Math.cos((a.lat + b.lat) / 2 * deg);
  return Math.hypot(dx, dy) * 6_371_000;
}

function compare(previous, next, { includeDetails = false } = {}) {
  const older = snapshot(previous);
  const newer = snapshot(next);
  if (older.date >= newer.date) throw new Error('La segunda versión debe tener una fecha censal posterior.');
  const counts = { sin_cambio: 0, alta_para_revision: 0, metadatos_para_revision: 0,
    identidad_o_ubicacion_para_revision: 0, ausente_no_confirmada: 0 };
  const changes = [];
  function add(id_local, estado, motivos = []) {
    counts[estado]++;
    if (includeDetails && estado !== 'sin_cambio') changes.push({ id_local, estado, motivos });
  }
  for (const [id, nextRow] of newer.stores) {
    const previousRow = older.stores.get(id);
    if (!previousRow) { add(id, 'alta_para_revision'); continue; }
    const positionChanged = previousRow.lat !== nextRow.lat || previousRow.lng !== nextRow.lng;
    const bigChange = [];
    if (normal(previousRow.cadena) !== normal(nextRow.cadena)) bigChange.push('cadena');
    if (normal(previousRow.direccion) !== normal(nextRow.direccion)) bigChange.push('direccion');
    if (positionChanged && distance(previousRow, nextRow) > POSITION_REVIEW_METERS) bigChange.push('posicion');
    if (bigChange.length) { add(id, 'identidad_o_ubicacion_para_revision', bigChange); continue; }
    const minor = [];
    if (positionChanged) minor.push('ajuste_posicion');
    if (normal(previousRow.distrito ?? '') !== normal(nextRow.distrito ?? '')) minor.push('distrito');
    add(id, minor.length ? 'metadatos_para_revision' : 'sin_cambio', minor);
  }
  for (const id of older.stores.keys()) if (!newer.stores.has(id)) add(id, 'ausente_no_confirmada');
  const warnings = [];
  if (older.stores.size >= MIN_ROWS_FOR_DROP_WARNING &&
      (older.stores.size - newer.stores.size) / older.stores.size >= DROP_WARNING_SHARE) {
    warnings.push('caida_total_de_al_menos_20_por_ciento');
  }
  if ([...older.chains.keys()].some((chain) => !newer.chains.has(chain))) {
    warnings.push('alguna_cadena_anterior_ya_no_aparece');
  }
  const result = { fecha_anterior: older.date, fecha_nueva: newer.date,
    fuente_anterior: older.source, fuente_nueva: newer.source, locales_anteriores: older.stores.size,
    locales_nuevos: newer.stores.size, por_estado: counts, avisos_cobertura: warnings, completitud_verificada: false, ausencias_indican_cierre: false, escribe_bd: false };
  if (includeDetails) result.cambios = changes.sort((a, b) => a.id_local.localeCompare(b.id_local));
  return result;
}

function open(filename) {
  const stats = fs.statSync(filename);
  if (!stats.isFile() || stats.size > MAX_INPUT) throw new Error('Se necesita un JSON local de hasta 8 MiB.');
  // Fail on damaged text instead of silently changing a street or chain name.
  // Preserve the previous JSON parser's rejection of a leading BOM.
  return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(filename)));
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 && (args.length !== 3 || args[2] !== '--include-details')) {
      throw new Error(`Uso: node ${path.basename(__filename)} anterior.json nueva.json [--include-details]`);
    }
    console.log(JSON.stringify(compare(open(args[0]), open(args[1]), { includeDetails: args.length === 3 }), null, 2));
  } catch (error) {
    console.error(error.code || error instanceof SyntaxError ? 'No se pudo abrir un JSON local válido.' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { compare };
