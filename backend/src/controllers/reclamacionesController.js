const pool = require('../db/pool');
const { UUID } = require('../services/receiptConfirmation');

function databaseCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code)
    ? error.code : 'ERROR_INTERNO';
}

// POST /reclamaciones  (reportar un precio o una foto incorrectos)
async function crear(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: { code: 'DATOS_INVALIDOS', message: 'Envía los datos de la reclamación.' } });
  }
  const { tipo, precio_id: precioId, foto_id: fotoId, motivo: text } = body;
  if (tipo !== 'precio' && tipo !== 'foto') {
    return res.status(400).json({
      error: { code: 'TIPO_INVALIDO', message: 'tipo debe ser "precio" o "foto"' },
    });
  }
  const [target, field, other] = tipo === 'precio'
    ? [precioId, 'precio_id', fotoId] : [fotoId, 'foto_id', precioId];
  if (target == null || target === '') {
    return res.status(400).json({
      error: { code: 'OBJETIVO_REQUERIDO', message: `Falta ${field}` },
    });
  }
  if (other != null || typeof target !== 'string' || !UUID.test(target)) {
    return res.status(400).json({
      error: { code: 'ID_INVALIDO', message: `Envía solo un ${field} válido.` },
    });
  }
  if (text != null && (typeof text !== 'string' || text.includes('\0'))) {
    return res.status(400).json({ error: { code: 'MOTIVO_INVALIDO', message: 'El motivo debe ser texto.' } });
  }
  const motivo = text?.trim() || null;

  try {
    // El objetivo debe existir.
    if (tipo === 'precio') {
      const p = await pool.query('SELECT id FROM precios WHERE id = $1', [precioId]);
      if (p.rows.length === 0) {
        return res.status(404).json({
          error: { code: 'NO_ENCONTRADO', message: 'Ese precio no existe' },
        });
      }
    } else {
      const f = await pool.query('SELECT id FROM fotos WHERE id = $1', [fotoId]);
      if (f.rows.length === 0) {
        return res.status(404).json({
          error: { code: 'NO_ENCONTRADO', message: 'Esa foto no existe' },
        });
      }
    }

    const { rows } = await pool.query(
      `INSERT INTO reclamaciones (usuario_id, tipo, precio_id, foto_id, motivo)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, tipo, estado, created_at`,
      [
        req.userId,
        tipo,
        tipo === 'precio' ? precioId : null,
        tipo === 'foto' ? fotoId : null,
        motivo,
      ]
    );
    return res.status(201).json({ reclamacion: rows[0] });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error creando reclamación:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// GET /reclamaciones  (las mías)
async function listMias(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT id, tipo, precio_id, foto_id, motivo, estado, created_at, resolved_at
       FROM reclamaciones
       WHERE usuario_id = $1
       ORDER BY created_at DESC`,
      [req.userId]
    );
    return res.json({ reclamaciones: rows });
  } catch (err) {
    console.error('Error listando reclamaciones:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

module.exports = { crear, listMias };
