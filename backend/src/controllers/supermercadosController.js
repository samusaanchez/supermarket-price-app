const pool = require('../db/pool');

function decimalQuery(value, minimum, maximum) {
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum && number <= maximum ? number : null;
}

async function list(req, res) {
  res.set('Cache-Control', 'no-store');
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
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    return res.status(400).json({
      error: { code: 'ID_INVALIDO', message: 'El id debe ser un número' },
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
    console.error('Error getById supermercado:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// POST /supermercados  (alta de un supermercado; nivel 1: entra activo)
async function crear(req, res) {
  const nombre = (req.body.nombre || '').trim();
  const cadena = (req.body.cadena || '').trim() || null;
  const direccion = (req.body.direccion || '').trim() || null;
  const horario = (req.body.horario || '').trim() || null;
  const lat = Number(req.body.lat);
  const lng = Number(req.body.lng);

  if (!nombre) {
    return res.status(400).json({
      error: { code: 'NOMBRE_REQUERIDO', message: 'El nombre es obligatorio' },
    });
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({
      error: {
        code: 'UBICACION_REQUERIDA',
        message: 'Falta la ubicación (lat/lng)',
      },
    });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO supermercados (nombre, cadena, lat, lng, direccion, horario, activo)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING id, nombre, cadena, lat, lng, direccion, horario`,
      [nombre, cadena, lat, lng, direccion, horario]
    );
    return res.status(201).json({ supermercado: rows[0] });
  } catch (err) {
    console.error('Error creando supermercado:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

module.exports = { list, getById, crear };