const MAX_LINES = 250;
const MAX_LINE_CHARS = 1000;

function matchingRows(body) {
  if (!Array.isArray(body?.lineas) || !body.lineas.length || body.lineas.length > MAX_LINES) return null;
  const lineas = [];
  for (const row of body.lineas) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const { texto, precio } = row;
    if (typeof texto !== 'string' || texto.length > MAX_LINE_CHARS || texto.includes('\0')) return null;
    if (precio != null && (typeof precio !== 'number' || !Number.isFinite(precio))) return null;
    lineas.push({ texto: texto.trim(), precio: precio ?? null });
  }
  return lineas;
}

async function matchRows(pool, lineas) {
  const keys = [...new Set(lineas.map(({ texto }) => texto).filter((texto) => texto.length >= 2))];
  const matches = new Map();
  if (keys.length) {
    // PostgreSQL decides which inputs share a search key using the same
    // normalization as the ranking. Keep each original text and price.
    const { rows } = await pool.query(`
      WITH inputs AS MATERIALIZED (
        SELECT texto, unaccent(lower(texto)) AS search_key
        FROM unnest($1::text[]) AS entries(texto)
      ), distinct_keys AS (
        SELECT DISTINCT search_key FROM inputs
      ), candidates AS MATERIALIZED (
        SELECT distinct_keys.search_key, result.*
        FROM distinct_keys
        CROSS JOIN LATERAL (
          SELECT p.id, p.nombre, p.marca, p.tamano, p.presentacion, p.variante,
                 similarity(unaccent(lower(p.nombre || ' ' || p.marca)), distinct_keys.search_key) AS similitud
          FROM productos p
          WHERE unaccent(lower(p.nombre || ' ' || p.marca)) % distinct_keys.search_key
          ORDER BY similitud DESC, p.id ASC
          LIMIT 3
        ) result
      )
      SELECT inputs.texto, candidates.id, candidates.nombre, candidates.marca, candidates.tamano,
             candidates.presentacion, candidates.variante, candidates.similitud
      FROM inputs JOIN candidates USING (search_key)
      ORDER BY inputs.texto, candidates.similitud DESC, candidates.id ASC`, [keys]);
    for (const { texto, ...candidate } of rows) {
      const list = matches.get(texto);
      if (list) list.push(candidate);
      else matches.set(texto, [candidate]);
    }
  }
  return lineas.map(({ texto, precio }) => {
    const candidatos = matches.get(texto) ?? [];
    const top = Number(candidatos[0]?.similitud ?? 0);
    const tie = candidatos.length > 1 && top === Number(candidatos[1].similitud);
    const clasificacion = top >= 0.8 && !tie ? 'auto' : top >= 0.4 ? 'revisar' : 'sin_match';
    return { texto, precio, clasificacion, similitud_top: top, candidatos };
  });
}

module.exports = { matchingRows, matchRows, MAX_LINES };
