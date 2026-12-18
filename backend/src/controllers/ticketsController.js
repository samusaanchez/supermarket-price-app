const pool = require('../db/pool');
const path = require('path');
const ocrWorker = require('../services/ocrWorkerClient');
const { unlink } = require('node:fs/promises');
const { PRIVATE_PREFIX, locateReceiptPhoto, publicTicket } = require('../services/receiptPhotos');

const { analizarLineas, parsearCabecera } = require('../services/receiptParsing');
const { BUSY, createOcrGate, createOcrBudget } = require('../services/ocrCapacity');
const { UUID, confirmationInput, ReceiptInputError } = require('../services/receiptConfirmation');
const { matchingRows, matchRows, MAX_LINES } = require('../services/receiptMatching');
const { validateImagePrefix } = require('../services/receiptImageType');

const recognizeOneReceipt = createOcrGate();
const reserveOcrAttempt = createOcrBudget();

const RECEIPT_ERROR_CODES = new Set([
  'EACCES', 'EIO', 'ENOENT', 'ENOSPC', 'EPERM', 'ERROR_OCR',
  '08006', '22012', '23502', '23503', '23505', '23514', '40001', '40P01', '57014',
]);

function receiptLogCode(error) {
  const code = error?.code;
  // Retain stable diagnostic categories, never provider error detail or file paths.
  return RECEIPT_ERROR_CODES.has(code) ? code : 'ERROR_INTERNO';
}

// POST /tickets/:id/ocr  (lee la foto del ticket con Tesseract y devuelve líneas)
async function ocr(req, res) {
  res.set('Cache-Control', 'no-store');
  const ticketId = req.params.id;
  let imageExtension;
  try {
    const t = await pool.query(
      'SELECT id, foto_url FROM tickets WHERE id = $1 AND usuario_id = $2',
      [ticketId, req.userId]
    );
    if (t.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Ticket no encontrado' },
      });
    }

    const foto = locateReceiptPhoto(t.rows[0].foto_url);
    if (!foto) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Foto no encontrada' },
      });
    }
    imageExtension = path.extname(foto.filename).toLowerCase();
    const filePath = path.join(foto.directory, foto.filename);

    // OCR uses the bundled Spanish model or an explicitly configured local model.
    const result = await recognizeOneReceipt(() => ocrWorker.recognizeReceipt(filePath, {
      // This callback runs only after ownership, capacity, file and language checks pass.
      beforeStart: () => reserveOcrAttempt(req.userId),
    }));
    if (result === BUSY) {
      return res.set('Retry-After', '10').status(503).json({
        error: { code: 'OCR_OCUPADO', message: 'El lector de tickets está ocupado. Vuelve a intentarlo en unos segundos.' },
      });
    }
    const texto = result;
    const { lineas, revision } = analizarLineas(texto);
    const cabecera = parsearCabecera(texto);

    return res.json({ lineas, cabecera, revision });
  } catch (err) {
    if (err.code === 'OCR_FOTO_NO_ENCONTRADA') {
      return res.status(404).json({ error: { code: 'NO_ENCONTRADO', message: 'Foto no encontrada' } });
    }
    if (err.code === 'OCR_LIMITE_USUARIO') {
      return res.set('Retry-After', String(err.retryAfter)).status(429).json({ error: {
        code: err.code,
        message: 'Has hecho varias lecturas seguidas. Espera un momento o añade las líneas a mano.',
      } });
    }
    if (err.code === 'OCR_IDIOMA_NO_DISPONIBLE') {
      return res.status(503).json({ error: {
        code: err.code,
        message: 'El lector de tickets no está disponible. Puedes añadir las líneas a mano.',
      } });
    }
    if (err.code === 'OCR_TIEMPO_AGOTADO') {
      return res.status(504).json({
        error: { code: err.code, message: 'La lectura tardó demasiado. Prueba otra foto o añade las líneas a mano.' },
      });
    }
    if (err.code === 'ERROR_OCR' && ['.heic', '.heif'].includes(imageExtension)) {
      return res.status(415).json({ error: {
        code: 'OCR_FORMATO_NO_COMPATIBLE',
        message: 'No se pudo leer este HEIC o HEIF. Usa una foto en JPEG o PNG, o añade las líneas a mano.',
      } });
    }
    console.error('Error en OCR del ticket:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_OCR', message: 'No se pudo leer el ticket' },
    });
  }
}

// POST /tickets  (multipart, campo de archivo "foto")
async function create(req, res) {
  if (!req.file) {
    return res.status(400).json({
      error: {
        code: 'FOTO_FALTA',
        message: 'Debes adjuntar una imagen del ticket en el campo "foto"',
      },
    });
  }

  const fotoUrl = PRIVATE_PREFIX + req.file.filename;
  let ticket;

  try {
    if (!await validateImagePrefix(req.file.path, req.file.mimetype)) {
      await unlink(req.file.path);
      return res.status(415).json({
        error: { code: 'FOTO_FORMATO_INVALIDO', message: 'El contenido no coincide con el formato de imagen indicado.' },
      });
    }
    const { rows } = await pool.query(
      `INSERT INTO tickets (usuario_id, foto_url, estado)
       VALUES ($1, $2, 'pendiente')
       RETURNING id, estado, foto_url, created_at`,
      [req.userId, fotoUrl]
    );
    ticket = rows[0];
    if (!ticket) throw new Error('Missing saved ticket');
  } catch (err) {
    await unlink(req.file.path).catch((cleanupError) => {
      if (cleanupError.code !== 'ENOENT') console.error('No se pudo limpiar la foto del ticket:', receiptLogCode(cleanupError));
    });
    console.error('Error creando ticket:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }

  // A response failure after a successful insert must not remove the saved photo.
  return res.status(201).json({ ticket: publicTicket(ticket) });
}

// GET /tickets  (lista de mis tickets)
async function list(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.estado, t.foto_url,
              t.supermercado_id, s.nombre AS supermercado_nombre,
              t.total_ticket, t.fecha_compra, t.created_at,
              COUNT(ti.id)::int AS num_items
       FROM tickets t
       LEFT JOIN supermercados s ON s.id = t.supermercado_id
       LEFT JOIN ticket_items ti ON ti.ticket_id = t.id
       WHERE t.usuario_id = $1
       GROUP BY t.id, s.nombre
       ORDER BY t.created_at DESC`,
      [req.userId]
    );
    return res.json({ tickets: rows.map(publicTicket) });
  } catch (err) {
    console.error('Error listando tickets:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// GET /tickets/:id  (ticket + sus líneas, con nombre de producto)
async function getById(req, res) {
  const ticketId = req.params.id;

  try {
    // Read the owned header and lines in one statement so a simultaneous
    // confirmation cannot mix a pending header with confirmed lines.
    const { rows: [ticket] } = await pool.query(
      `SELECT t.id, t.supermercado_id, s.nombre AS supermercado_nombre,
              t.foto_url, t.estado, t.total_ticket, t.fecha_compra,
              t.error_mensaje, t.created_at, t.updated_at,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', ti.id, 'texto_ocr', ti.texto_ocr, 'producto_id', ti.producto_id,
                  'producto_nombre', p.nombre, 'producto_marca', p.marca,
                  'precio_ocr', ti.precio_ocr::text, 'precio_confirmado', ti.precio_confirmado::text,
                  'peso', ti.peso::text, 'es_peso_variable', ti.es_peso_variable,
                  'cantidad', ti.cantidad, 'estado', ti.estado, 'orden', ti.orden
                ) ORDER BY ti.orden, ti.created_at)
                FROM ticket_items ti
                LEFT JOIN productos p ON p.id = ti.producto_id
                WHERE ti.ticket_id = t.id
              ), '[]'::json) AS items
       FROM tickets t
       LEFT JOIN supermercados s ON s.id = t.supermercado_id
       WHERE t.id = $1 AND t.usuario_id = $2`,
      [ticketId, req.userId]
    );

    if (!ticket) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Ticket no encontrado' },
      });
    }

    return res.json({ ticket: publicTicket(ticket) });
  } catch (err) {
    console.error('Error obteniendo ticket:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// POST /tickets/emparejar
// Recibe líneas de texto (del OCR) y propone productos + clasificación de confianza.
// Umbrales: >=0.8 auto, >=0.4 revisar, resto sin_match. (Regla 5 -> híbrido)
async function emparejar(req, res) {
  res.set('Cache-Control', 'no-store');
  const lineas = matchingRows(req.body);
  if (!lineas) {
    return res.status(400).json({
      error: { code: 'LINEAS_INVALIDAS', message: `Envía entre 1 y ${MAX_LINES} líneas de texto válidas.` },
    });
  }

  try {
    const resultados = await matchRows(pool, lineas);
    const resumen = {
      total: resultados.length,
      auto: resultados.filter((r) => r.clasificacion === 'auto').length,
      revisar: resultados.filter((r) => r.clasificacion === 'revisar').length,
      sin_match: resultados.filter((r) => r.clasificacion === 'sin_match').length,
    };

    return res.json({ resultados, resumen });
  } catch (err) {
    console.error('Error emparejando líneas:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// POST /tickets/:id/confirmar
// Recibe la lista de líneas ya revisadas y escribe los precios en una transacción.
async function confirmar(req, res) {
  const ticketId = req.params.id;
  if (!UUID.test(ticketId)) {
    return res.status(404).json({ error: { code: 'NO_ENCONTRADO', message: 'Ticket no encontrado' } });
  }
  let input;
  try {
    input = confirmationInput(req.body);
  } catch (err) {
    if (!(err instanceof ReceiptInputError)) throw err;
    return res.status(400).json({ error: { code: err.code, message: err.message } });
  }
  const { supermercado_id, fecha_compra, total_ticket, items } = input;

  let client;
  let discardConnection = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // 1. El ticket es del usuario y no está ya confirmado. FOR UPDATE lo bloquea
    //    para que dos confirmaciones a la vez no se pisen.
    const t = await client.query(
      `SELECT id, estado FROM tickets
       WHERE id = $1 AND usuario_id = $2
       FOR UPDATE`,
      [ticketId, req.userId]
    );
    if (t.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Ticket no encontrado' },
      });
    }
    if (t.rows[0].estado === 'completado') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: { code: 'TICKET_YA_CONFIRMADO', message: 'Este ticket ya fue confirmado' },
      });
    }

    // 2. Solo una sucursal activa puede recibir precios. FOR SHARE keeps this check stable until commit.
    const s = await client.query('SELECT id FROM supermercados WHERE id = $1 AND activo IS TRUE FOR SHARE', [supermercado_id]);
    if (s.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: { code: 'SUPERMERCADO_NO_EXISTE', message: 'Esa sucursal no existe o todavía no está activa' },
      });
    }

    const productIds = [...new Set(items.map((item) => item.producto_id))];
    const products = await client.query('SELECT id FROM productos WHERE id = ANY($1::uuid[]) FOR KEY SHARE', [productIds]);
    if (products.rows.length !== productIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: { code: 'PRODUCTO_INVALIDO', message: 'Algún producto ya no está en el catálogo.' } });
    }

    // 3. Confianza del usuario, congelada en este momento (regla 3).
    const u = await client.query('SELECT confiabilidad FROM usuarios WHERE id = $1', [req.userId]);
    const confianza = u.rows[0].confiabilidad;

    // 4. Una línea a la vez: upsert en precios + copia en histórico + registro.
    let preciosActualizados = 0;
    for (const item of items) {
      const { precio } = item;

      // Upsert: si ya existe precio para (producto, sucursal) lo sobrescribe.
      await client.query(
        `INSERT INTO precios
           (producto_id, supermercado_id, precio, usuario_id, confianza_usuario, fuente, fecha_actualizacion)
         VALUES ($1, $2, $3, $4, $5, 'ticket', NOW())
         ON CONFLICT (producto_id, supermercado_id)
         DO UPDATE SET
           precio              = EXCLUDED.precio,
           usuario_id          = EXCLUDED.usuario_id,
           confianza_usuario   = EXCLUDED.confianza_usuario,
           fuente              = 'ticket',
           fecha_actualizacion = NOW()`,
        [item.producto_id, supermercado_id, precio, req.userId, confianza]
      );

      // Histórico: siempre se añade una fila (append-only).
      await client.query(
        `INSERT INTO precios_historico (producto_id, supermercado_id, precio, usuario_id)
         VALUES ($1, $2, $3, $4)`,
        [item.producto_id, supermercado_id, precio, req.userId]
      );

      // Registro de la línea confirmada (guarda el peso de esta compra).
      await client.query(
        `INSERT INTO ticket_items
           (ticket_id, texto_ocr, producto_id, precio_confirmado, peso, es_peso_variable, estado)
         VALUES ($1, $2, $3, $4, $5, $6, 'confirmado')`,
        [
          ticketId,
          item.texto_ocr || '',
          item.producto_id,
          precio,
          item.peso ?? null,
          item.es_peso_variable ?? false,
        ]
      );

      preciosActualizados++;
    }

    // 5. El ticket queda cerrado.
    await client.query(
      `UPDATE tickets
       SET estado = 'completado', supermercado_id = $1, fecha_compra = $2,
           total_ticket = $3, updated_at = NOW()
       WHERE id = $4`,
      [supermercado_id, fecha_compra ?? null, total_ticket ?? null, ticketId]
    );

    // 6. Contador del usuario.
    await client.query(
      'UPDATE usuarios SET tickets_subidos = tickets_subidos + 1 WHERE id = $1',
      [req.userId]
    );

    await client.query('COMMIT');
    return res.status(200).json({
      ticket_id: ticketId,
      estado: 'completado',
      precios_actualizados: preciosActualizados,
    });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // A client with unknown transaction state cannot return to the pool.
        discardConnection = true;
      }
    }
    console.error('Error confirmando ticket:', receiptLogCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  } finally {
    client?.release(discardConnection);
  }
}

module.exports = { create, list, getById, ocr, emparejar, confirmar, receiptLogCode };
