const pool = require('../db/pool');

function decimalQuery(value, minimum, maximum) {
  if (typeof value !== 'string' || value !== value.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum && number <= maximum ? number : null;
}

async function list(req, res) {
  const hasCoords = req.query.lat !== undefined || req.query.lng !== undefined;
  const lat = decimalQuery(req.query.lat, -90, 90);
  const lng = decimalQuery(req.query.lng, -180, 180);
  const radioKm = req.query.radio === undefined ? 10 : decimalQuery(req.query.radio, 0, 100);
  if (hasCoords && (lat === null || lng === null) || radioKm === null || (!hasCoords && req.query.radio !== undefined)) {
    return res.status(400).json({ error: {
      code: 'UBICACION_INVALIDA', message: 'Indica latitud y longitud válidas, con un radio opcional de 0 a 100 km.',
    } });
  }

  try {
    let sql;
    let params;

    if (hasCoords) {
      // Haversine en SQL: 6371 = radio de la Tierra en km
      sql = `
        SELECT * FROM (
          SELECT
            id, nombre, cadena, lat, lng, direccion, horario,
            2 * 6371 * asin(sqrt(least(1, greatest(0,
              power(sin((radians(lat) - radians($1)) / 2), 2) +
              cos(radians($1)) * cos(radians(lat)) * power(sin((radians(lng) - radians($2)) / 2), 2)
            )))) AS distancia_km
          FROM supermercados
          WHERE activo = TRUE
        ) sub
        WHERE distancia_km <= $3
        ORDER BY distancia_km ASC, id ASC
      `;
      params = [lat, lng, radioKm];
    } else {
      sql = `
        SELECT id, nombre, cadena, lat, lng, direccion, horario
        FROM supermercados
        WHERE activo = TRUE
        ORDER BY nombre ASC, id ASC
      `;
      params = [];
    }

    const { rows } = await pool.query(sql, params);
    return res.json({ supermercados: rows });
  } catch (err) {
    console.error('Error listando supermercados:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

async function getById(req, res) {
  const rawId = req.params.id;
  const id = /^[1-9][0-9]{0,9}$/.test(rawId) && rawId === rawId.trim() ? Number(rawId) : null;
  if (id === null || id > 2147483647) {
    return res.status(400).json({
      error: { code: 'ID_INVALIDO', message: 'El id debe ser un entero positivo válido' },
    });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, nombre, cadena, lat, lng, direccion, horario
       FROM supermercados
       WHERE id = $1 AND activo = TRUE`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Supermercado no encontrado' },
      });
    }

    return res.json({ supermercado: rows[0] });
  } catch (err) {
    console.error('Error getById supermercado:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

function submittedCoordinate(value, minimum, maximum) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= minimum && value <= maximum ? value : null;
  }
  return typeof value === 'string' ? decimalQuery(value.trim(), minimum, maximum) : null;
}

function submittedText(value, maximum) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length <= maximum && !text.includes('\0') ? text : null;
}

// POST /supermercados: preserve the existing community submission flow.
async function crear(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: { code: 'DATOS_INVALIDOS', message: 'Envía los datos del supermercado.' } });
  }
  const nombre = submittedText(body.nombre, 255);
  const cadena = submittedText(body.cadena, 100);
  const direccion = submittedText(body.direccion, 500);
  const horario = submittedText(body.horario, 255);
  if ([nombre, cadena, direccion, horario].includes(null)) {
    return res.status(400).json({ error: { code: 'DATOS_INVALIDOS', message: 'Revisa el tipo y la longitud de los datos.' } });
  }
  if (!nombre) {
    return res.status(400).json({ error: { code: 'NOMBRE_REQUERIDO', message: 'El nombre es obligatorio.' } });
  }

  const lat = submittedCoordinate(body.lat, -90, 90);
  const lng = submittedCoordinate(body.lng, -180, 180);
  if (lat === null || lng === null) {
    return res.status(400).json({ error: {
      code: 'UBICACION_INVALIDA',
      message: 'Indica latitud de -90 a 90 y longitud de -180 a 180.',
    } });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO supermercados (nombre, cadena, lat, lng, direccion, horario, activo)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING id, nombre, cadena, lat, lng, direccion, horario`,
      [nombre, cadena || null, lat, lng, direccion || null, horario || null]
    );
    return res.status(201).json({ supermercado: rows[0] });
  } catch (err) {
    console.error('Error creando supermercado:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

module.exports = { list, getById, crear };
