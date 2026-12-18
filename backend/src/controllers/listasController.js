const { toCents, fromCents } = require('../services/priceCents');
const pool = require('../db/pool');

function itemQuantity(body, { defaultIfMissing = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (!Object.hasOwn(body, 'cantidad')) return defaultIfMissing ? 1 : null;
  const input = body.cantidad;
  if (typeof input !== 'number' && typeof input !== 'string') return null;
  const quantity = Number(input);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999 ||
      (typeof input === 'string' && String(quantity) !== input)) return null;
  return quantity;
}

// GET /listas
async function list(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT
         l.id, l.nombre, l.created_at, l.updated_at,
         COUNT(li.id)::int AS num_items
       FROM listas_compra l
       LEFT JOIN lista_items li ON li.lista_id = l.id
       WHERE l.usuario_id = $1
       GROUP BY l.id
       ORDER BY l.updated_at DESC`,
      [req.userId]
    );
    return res.json({ listas: rows });
  } catch (err) {
    console.error('Error listando listas:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// POST /listas
async function create(req, res) {
  const nombre = (req.body.nombre || '').trim();
  if (nombre.length === 0 || nombre.length > 255) {
    return res.status(400).json({
      error: {
        code: 'NOMBRE_INVALIDO',
        message: 'El nombre debe tener entre 1 y 255 caracteres',
      },
    });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO listas_compra (usuario_id, nombre)
       VALUES ($1, $2)
       RETURNING id, nombre, created_at, updated_at`,
      [req.userId, nombre]
    );
    return res.status(201).json({ lista: { ...rows[0], num_items: 0 } });
  } catch (err) {
    console.error('Error creando lista:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// GET /listas/:id
async function getById(req, res) {
  const listaId = req.params.id;

  try {
    const listaResult = await pool.query(
      `SELECT id, nombre, created_at, updated_at
       FROM listas_compra
       WHERE id = $1 AND usuario_id = $2`,
      [listaId, req.userId]
    );

    if (listaResult.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Lista no encontrada' },
      });
    }

    const itemsResult = await pool.query(
      `SELECT
         li.id, li.cantidad, li.created_at,
         p.id AS producto_id, p.nombre, p.marca, p.tamano,
         p.presentacion, p.variante,
         p.cantidad_valor, p.cantidad_unidad,
         p.categoria_id
       FROM lista_items li
       JOIN productos p ON p.id = li.producto_id
       WHERE li.lista_id = $1
       ORDER BY li.created_at`,
      [listaId]
    );

    return res.json({
      lista: listaResult.rows[0],
      items: itemsResult.rows,
    });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error getById lista:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// PATCH /listas/:id
async function rename(req, res) {
  const listaId = req.params.id;
  const nombre = (req.body.nombre || '').trim();

  if (nombre.length === 0 || nombre.length > 255) {
    return res.status(400).json({
      error: {
        code: 'NOMBRE_INVALIDO',
        message: 'El nombre debe tener entre 1 y 255 caracteres',
      },
    });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE listas_compra
       SET nombre = $1, updated_at = NOW()
       WHERE id = $2 AND usuario_id = $3
       RETURNING id, nombre, created_at, updated_at`,
      [nombre, listaId, req.userId]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Lista no encontrada' },
      });
    }

    return res.json({ lista: rows[0] });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error renombrando lista:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// DELETE /listas/:id
async function remove(req, res) {
  const listaId = req.params.id;

  try {
    const { rowCount } = await pool.query(
      `DELETE FROM listas_compra
       WHERE id = $1 AND usuario_id = $2`,
      [listaId, req.userId]
    );

    if (rowCount === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Lista no encontrada' },
      });
    }

    return res.status(204).end();
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error borrando lista:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

function writeOwnedListItem(statement, params) {
  // Every item mutation locks the owned parent first and touches it only on change.
  return pool.query(
    `WITH owned AS (
       SELECT id FROM listas_compra WHERE id = $1 AND usuario_id = $2
       FOR NO KEY UPDATE
     ), changed AS (
       ${statement}
     ), touched AS (
       UPDATE listas_compra AS l SET updated_at = NOW()
       FROM changed WHERE l.id = changed.lista_id
       RETURNING l.id
     )
     SELECT changed.id, changed.cantidad FROM changed JOIN touched ON touched.id = changed.lista_id`,
    params
  );
}

// POST /listas/:id/items
async function addItem(req, res) {
  const listaId = req.params.id;
  const productoId = req.body?.producto_id;
  const cantidad = itemQuantity(req.body, { defaultIfMissing: true });

  if (!productoId) {
    return res.status(400).json({
      error: {
        code: 'DATOS_INVALIDOS',
        message: 'producto_id es obligatorio',
      },
    });
  }
  if (cantidad === null) {
    return res.status(400).json({
      error: {
        code: 'CANTIDAD_INVALIDA',
        message: 'La cantidad debe estar entre 1 y 999',
      },
    });
  }

  try {
    const { rows } = await writeOwnedListItem(
      `INSERT INTO lista_items (lista_id, producto_id, cantidad)
       SELECT id, $3, $4 FROM owned
       ON CONFLICT (lista_id, producto_id) DO UPDATE
         SET cantidad = LEAST(lista_items.cantidad + EXCLUDED.cantidad, 999)
       RETURNING id, lista_id, cantidad`,
      [listaId, req.userId, productoId, cantidad]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: { code: 'NO_ENCONTRADO', message: 'Lista no encontrada' } });
    }
    return res.status(201).json({ item: rows[0] });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    if (err.code === '23503') {
      return res.status(404).json({ error: { code: 'PRODUCTO_NO_EXISTE', message: 'El producto no existe' } });
    }
    console.error('Error añadiendo item:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// PATCH /listas/:id/items/:itemId
async function updateItem(req, res) {
  const { id: listaId, itemId } = req.params;
  const cantidad = itemQuantity(req.body);

  if (cantidad === null) {
    return res.status(400).json({
      error: {
        code: 'CANTIDAD_INVALIDA',
        message: 'La cantidad debe estar entre 1 y 999',
      },
    });
  }

  try {
    const { rows } = await writeOwnedListItem(
      `UPDATE lista_items AS i SET cantidad = $4
       FROM owned WHERE i.id = $3 AND i.lista_id = owned.id
       RETURNING i.id, i.lista_id, i.cantidad`,
      [listaId, req.userId, itemId, cantidad]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Item no encontrado' },
      });
    }

    return res.json({ item: rows[0] });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error actualizando item:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// DELETE /listas/:id/items/:itemId
async function removeItem(req, res) {
  const { id: listaId, itemId } = req.params;

  try {
    const { rowCount } = await writeOwnedListItem(
      `DELETE FROM lista_items AS i USING owned
       WHERE i.id = $3 AND i.lista_id = owned.id
       RETURNING i.id, i.lista_id, i.cantidad`,
      [listaId, req.userId, itemId]
    );

    if (rowCount === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Item no encontrado' },
      });
    }

    return res.status(204).end();
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error borrando item:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// GET /listas/:id/comparar
async function comparar(req, res) {
  const listaId = req.params.id;
  let client;
  let discardConnection = false;

  try {
    client = await pool.connect();
    // Membership, branch availability and prices must describe the same instant.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Comprobamos que la lista es del usuario
    const listaResult = await client.query(
      'SELECT id, nombre FROM listas_compra WHERE id = $1 AND usuario_id = $2',
      [listaId, req.userId]
    );

    if (listaResult.rows.length === 0) {
      await client.query('COMMIT');
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Lista no encontrada' },
      });
    }

    // Items de la lista con la info del producto
    const itemsResult = await client.query(
      `SELECT
         li.id AS item_id,
         li.cantidad,
         p.id AS producto_id,
         p.nombre,
         p.marca,
         p.tamano,
         p.presentacion,
         p.variante,
         p.cantidad_valor,
         p.cantidad_unidad
       FROM lista_items li
       JOIN productos p ON p.id = li.producto_id
       WHERE li.lista_id = $1
       ORDER BY li.created_at`,
      [listaId]
    );

    if (itemsResult.rows.length === 0) {
      await client.query('COMMIT');
      return res.json({
        lista: listaResult.rows[0],
        supermercados: [],
        items_count: 0,
      });
    }

    // Supermercados activos
    const superResult = await client.query(
      `SELECT id, nombre, cadena
       FROM supermercados
       WHERE activo = TRUE
       ORDER BY id`
    );

    // Precios de todos los productos de la lista en todos los supermercados
    // (una sola consulta para ahorrar viajes a la BD)
    const productoIds = itemsResult.rows.map((r) => r.producto_id);
    const preciosResult = await client.query(
      `SELECT
         p.producto_id,
         p.supermercado_id,
         p.precio,
         p.fecha_actualizacion
       FROM precios p
       JOIN supermercados s ON s.id = p.supermercado_id AND s.activo IS TRUE
       WHERE p.producto_id = ANY($1::uuid[])`,
      [productoIds]
    );

    await client.query('COMMIT');
    client.release();
    client = undefined;

    // Índice para búsqueda rápida: {producto_id-supermercado_id → {precio, fecha}}
    const preciosMap = new Map();
    for (const p of preciosResult.rows) {
      preciosMap.set(`${p.producto_id}-${p.supermercado_id}`, {
        precio: p.precio,
        fecha_actualizacion: p.fecha_actualizacion,
      });
    }

    // Construimos la respuesta por supermercado
    const supermercados = superResult.rows.map((s) => {
      const items = itemsResult.rows.map((item) => {
        const key = `${item.producto_id}-${s.id}`;
        const precioInfo = preciosMap.get(key);
        return {
          item_id: item.item_id,
          producto_id: item.producto_id,
          nombre: item.nombre,
          marca: item.marca,
          tamano: item.tamano,
          cantidad: item.cantidad,
          precio: precioInfo ? precioInfo.precio : null,
          fecha_actualizacion: precioInfo ? precioInfo.fecha_actualizacion : null,
          subtotal: precioInfo
            ? fromCents(toCents(precioInfo.precio) * BigInt(item.cantidad))
            : null,
        };
      });

      const disponibles = items.filter((i) => i.precio !== null);
      const total = fromCents(disponibles.reduce((sum, i) => sum + toCents(i.subtotal), 0n));

      return {
        supermercado_id: s.id,
        supermercado_nombre: s.nombre,
        supermercado_cadena: s.cadena,
        total,
        productos_disponibles: disponibles.length,
        productos_totales: items.length,
        items,
      };
    });

    // Ordenamos por total (los que tienen todo primero, luego por precio)
    supermercados.sort((a, b) => {
      // Primero: los que tienen más productos disponibles
      if (a.productos_disponibles !== b.productos_disponibles) {
        return b.productos_disponibles - a.productos_disponibles;
      }
      // Después: más barato primero
      const difference = toCents(a.total) - toCents(b.total);
      if (difference !== 0n) return difference < 0n ? -1 : 1;
      return a.supermercado_id - b.supermercado_id;
    });

    return res.json({
      lista: listaResult.rows[0],
      items_count: itemsResult.rows.length,
      supermercados,
    });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardConnection = true;
      }
    }
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    // Database error details may contain identifiers or private row content.
    const code = typeof err?.code === 'string' && /^[A-Z0-9]{5}$/.test(err.code) ? err.code : 'ERROR_INTERNO';
    console.error('Error comparando lista:', code);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  } finally {
    client?.release(discardConnection);
  }
}

module.exports = { list, create, getById, rename, remove, addItem, updateItem, removeItem, comparar };
