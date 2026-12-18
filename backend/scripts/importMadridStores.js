const fs = require('node:fs');
const { Client } = require('pg');

const SOURCE = 'madrid_actividades';
const SOURCE_URL = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales';
const REVIEW_HOST = new Map(Object.entries({
  Ahorramas: 'www.ahorramas.com', Alcampo: 'www.compraonline.alcampo.es',
  Aldi: 'www.aldi.es', 'BM Supermercados': 'www.bmsupermercados.es',
  Carrefour: 'www.carrefour.es', Dia: 'www.dia.es', Lidl: 'www.lidl.es',
  Mercadona: 'info.mercadona.es', Supercor: 'www.supercor.es',
}));
// Keep the same conservative ETRS89 cutoff as the census preparation and comparison.
const COORDINATE_TRANSITION = '2017-09-15';
const MATCH_RADIUS_M = 50;
const MAX_IMPORT = 100;

function evidenceUrl(value, chain) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || REVIEW_HOST.get(chain) !== url.hostname) {
    throw new Error('La evidencia debe enlazar a un dominio oficial de la cadena.');
  }
  return url.href;
}

function inputRows(preview, reviewed) {
  if (preview.fuente !== SOURCE_URL || preview.crs_destino !== 'EPSG:4326' || !Array.isArray(preview.sucursales)) {
    throw new Error('Usa el JSON de prepare_madrid_import.py con --include-candidates.');
  }
  if (preview.filas_sin_fecha_carga !== 0) {
    throw new Error('El censo debe indicar explícitamente cero filas sin fecha de carga.');
  }
  if (!Array.isArray(reviewed) || !reviewed.length || reviewed.length > MAX_IMPORT) {
    throw new Error('El archivo de revisión debe tener entre 1 y 100 filas aprobadas.');
  }
  const map = new Map(preview.sucursales.map((row) => [row.id_local, row]));
  if (map.size !== preview.sucursales.length) throw new Error('Identificador municipal repetido en el censo.');
  const seen = new Set();
  const dates = preview.fechas_carga;
  const date = Array.isArray(dates) && dates.length === 1 && typeof dates[0] === 'string' &&
    /^([0-9]{2})\/([0-9]{2})\/([0-9]{4})$/.exec(dates[0]);
  if (!date) throw new Error('No se pudo determinar una fecha única para el censo.');
  const iso = `${date[3]}-${date[2]}-${date[1]}`;
  const utc = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(utc.getTime()) || !utc.toISOString().startsWith(iso)) throw new Error('Fecha censal no válida.');
  if (iso <= COORDINATE_TRANSITION) {
    throw new Error('El censo debe tener una carga posterior al 15/09/2017 para usar coordenadas ETRS89.');
  }
  return reviewed.map((review) => {
    const key = review.id_local;
    if (review.aprobado !== true || typeof key !== 'string' || !/^\d{4,15}$/.test(key) || seen.has(key)) {
      throw new Error('Cada fila requiere un id_local único y aprobado: true.');
    }
    seen.add(key);
    const raw = map.get(key);
    if (!raw || typeof raw.cadena !== 'string' || !raw.cadena.trim() || raw.cadena.length > 80 ||
        typeof raw.direccion !== 'string' || !raw.direccion.trim() || raw.direccion.length > 150 ||
        !Number.isFinite(raw.lat) || raw.lat < 40.2 || raw.lat > 40.7 ||
        !Number.isFinite(raw.lng) || raw.lng < -4.0 || raw.lng > -3.3) {
      throw new Error(`Fila del censo no válida: ${key}.`);
    }
    // The review selects a census row; it cannot silently change its address or coordinates.
    return { id_local: key, cadena: raw.cadena, direccion: raw.direccion, lat: raw.lat, lng: raw.lng,
             evidencia_url: evidenceUrl(review.evidencia_url, raw.cadena), observado_el: iso };
  });
}

function nearby(a, b) {
  const rad = Math.PI / 180;
  const dx = (a.lng - b.lng) * rad * Math.cos((a.lat + b.lat) / 2 * rad);
  const dy = (a.lat - b.lat) * rad;
  return Math.hypot(dx, dy) * 6_371_000 <= MATCH_RADIUS_M;
}

async function importStores(client, preview, reviews, { apply = false } = {}) {
  const rows = inputRows(preview, reviews);
  const census = new Map(preview.sucursales.map((store) => [store.id_local, store]));
  const decisions = [];
  await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
  try {
    // The pilot never overwrites an existing row. Serialize competing imports and app inserts.
    if (apply) await client.query('LOCK TABLE supermercados IN SHARE ROW EXCLUSIVE MODE');
    const { rows: known } = await client.query(
      'SELECT id, cadena, lat::float8 AS lat, lng::float8 AS lng FROM supermercados WHERE lat BETWEEN 40.19 AND 40.71 AND lng BETWEEN -4.01 AND -3.29',
    );
    for (const row of rows) {
      const { rows: linked } = await client.query(
        'SELECT supermercado_id FROM supermercado_fuentes WHERE fuente = $1 AND identificador = $2',
        [SOURCE, row.id_local],
      );
      if (linked.length) {
        decisions.push({ id_local: row.id_local, estado: 'ya_vinculado', supermercado_id: linked[0].supermercado_id });
        continue;
      }
      const sameChain = (store) => store.cadena?.trim().toLowerCase() === row.cadena.trim().toLowerCase();
      // Reviewing only one of two candidates does not remove the census conflict.
      const source = census.get(row.id_local);
      const flagged = new Set(Array.isArray(source.posibles_duplicados_censo)
        ? source.posibles_duplicados_censo.filter((id) => typeof id === 'string' && census.has(id)) : []);
      const censusMatches = [...census.values()].filter((other) => other.id_local !== row.id_local &&
        typeof other.cadena === 'string' && sameChain(other) && (flagged.has(other.id_local) ||
        (Number.isFinite(other.lat) && Number.isFinite(other.lng) && nearby(other, row))));
      const near = known.filter((store) => nearby(store, row) && (!store.cadena || sameChain(store)));
      const matches = [...near.map((store) => store.id), ...censusMatches.map((store) => store.id_local)];
      if (matches.length) {
        decisions.push({ id_local: row.id_local, estado: 'revision_por_proximidad', coincidencias: matches });
        continue;
      }
      let appId;
      if (apply) {
        const { rows: created } = await client.query(
          'INSERT INTO supermercados (nombre, cadena, lat, lng, direccion, activo) VALUES ($1, $2, $3, $4, $5, false) RETURNING id',
          [`${row.cadena} · ${row.direccion}`, row.cadena, row.lat, row.lng, row.direccion],
        );
        appId = created[0].id;
        await client.query(`INSERT INTO supermercado_fuentes
          (fuente, identificador, supermercado_id, fuente_url, evidencia_url, observado_el)
          VALUES ($1, $2, $3, $4, $5, $6)`, [SOURCE, row.id_local, appId, SOURCE_URL, row.evidencia_url, row.observado_el]);
      }
      decisions.push({ id_local: row.id_local, estado: apply ? 'insertado_inactivo' : 'se_insertaria_inactivo', supermercado_id: appId });
    }
    await client.query('COMMIT');
    return { simulation: !apply, decisions };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

function loadJson(path) {
  if (!fs.statSync(path).isFile() || fs.statSync(path).size > 4 * 1024 * 1024) throw new Error('Archivo JSON no válido o mayor de 4 MiB.');
  const bytes = fs.readFileSync(path);
  try {
    // Keep rejecting a leading BOM as before, and do not replace malformed bytes.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw new Error('Archivo JSON local no válido.');
  }
}

async function main(args) {
  if (args.length < 2 || args.length > 3 || (args.length === 3 && args[2] !== '--apply')) {
    throw new Error('Uso: node scripts/importMadridStores.js candidatos.json revisados.json [--apply]');
  }
  const conn = new URL(process.env.MADRID_IMPORT_DB || '');
  if (!['postgres:', 'postgresql:'].includes(conn.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(conn.hostname) || conn.search) {
    throw new Error('MADRID_IMPORT_DB debe apuntar a un PostgreSQL local de pruebas.');
  }
  const preview = loadJson(args[0]);
  const reviews = loadJson(args[1]);
  const client = new Client({ connectionString: conn.href, connectionTimeoutMillis: 3000, statement_timeout: 8000 });
  try {
    await client.connect();
    console.log(JSON.stringify(await importStores(client, preview, reviews, { apply: args.includes('--apply') }), null, 2));
  } finally {
    await client.end();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(error.code ? 'No se completó la importación local; no se guardaron cambios parciales.' : error.message);
  process.exitCode = 1;
});

module.exports = { importStores, inputRows };
