const pool = require('../db/pool');

const DEFAULT_PER_PAGE = 20;
const MAX_PER_PAGE = 100;

function optionalPgIntId(rawStore) {
  if (rawStore === undefined) return undefined;
  if (typeof rawStore !== 'string' || rawStore !== rawStore.trim() ||
      !/^[1-9][0-9]{0,9}$/.test(rawStore) || Number(rawStore) > 2147483647) return null;
  return Number(rawStore);
}

function invalidBranch(res) {
  return res.status(400).json({ error: { code: 'SUPERMERCADO_INVALIDO', message: 'Indica un identificador de supermercado válido.' } });
}

async function list(req, res) {
  const supermercadoId = optionalPgIntId(req.query.supermercado_id);
  if (supermercadoId === null) return invalidBranch(res);
  const tieneSuper = supermercadoId !== undefined;
  const categoriaId = parseInt(req.query.categoria_id, 10);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const perPage = Math.min(
    MAX_PER_PAGE,
    Math.max(1, parseInt(req.query.per_page, 10) || DEFAULT_PER_PAGE)
  );
  const offset = (page - 1) * perPage;

  const filtros = [];
  const params = [];

  if (!isNaN(categoriaId)) {
    params.push(categoriaId);
    filtros.push(`p.categoria_id = $${params.length}`);
  }

  if (tieneSuper) {
    params.push(supermercadoId);
    filtros.push(`EXISTS (
      SELECT 1 FROM precios pr
      JOIN supermercados s ON s.id = pr.supermercado_id AND s.activo = TRUE
      WHERE pr.producto_id = p.id AND pr.supermercado_id = $${params.length}
    )`);
  }

  const where = filtros.length > 0 ? `WHERE ${filtros.join(' AND ')}` : '';

  try {
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM productos p ${where}`,
      params
    );
    const total = countResult.rows[0].total;

    params.push(perPage);
    params.push(offset);

    // Orden (lista blanca para evitar inyección).
    let orderBy;
    switch (req.query.orden) {
      case 'valoracion':
        orderBy = 'valoracion_media DESC NULLS LAST, p.nombre';
        break;
      case 'precio_asc':
        orderBy = 'precio_actual ASC NULLS LAST, p.nombre';
        break;
      case 'precio_desc':
        orderBy = 'precio_actual DESC NULLS LAST, p.nombre';
        break;
      default:
        orderBy = 'p.nombre, p.variante';
    }

    const dataResult = await pool.query(
      `SELECT
         p.id, p.nombre, p.marca, p.tamano, p.presentacion, p.variante,
         p.cantidad_valor, p.cantidad_unidad,
         COALESCE(p.foto_url, (
           SELECT f.url FROM fotos f
            WHERE f.producto_id = p.id
            ORDER BY (f.estado = 'verificada') DESC,
                     (f.votos_positivos - f.votos_negativos) DESC,
                     f.created_at DESC
            LIMIT 1)) AS foto_url,
         (SELECT ROUND(AVG((v.calidad + v.precio) / 2.0)::numeric, 1)
            FROM valoraciones v WHERE v.producto_id = p.id) AS valoracion_media,
         (SELECT COUNT(*) FROM valoraciones v WHERE v.producto_id = p.id)
            AS valoraciones_total,
         p.confianza_promedio, p.categoria_id,
         ${tieneSuper ? `
         (SELECT pr.precio FROM precios pr
          WHERE pr.producto_id = p.id AND pr.supermercado_id = $${params.length - 2}) AS precio_actual,
         (SELECT pr.fecha_actualizacion FROM precios pr
          WHERE pr.producto_id = p.id AND pr.supermercado_id = $${params.length - 2}) AS fecha_precio
         ` : `
         NULL::numeric AS precio_actual,
         NULL::timestamptz AS fecha_precio
         `}
       FROM productos p
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return res.json({
      productos: dataResult.rows,
      paginacion: {
        page,
        per_page: perPage,
        total,
        total_paginas: Math.ceil(total / perPage),
      },
    });
  } catch (err) {
    console.error('Error listando productos:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

async function getById(req, res) {
  const id = req.params.id;

  try {
    const productoResult = await pool.query(
      `SELECT
         p.id, p.nombre, p.marca, p.tamano, p.presentacion, p.variante,
         p.cantidad_valor, p.cantidad_unidad,
         p.foto_url, p.confianza_promedio, p.categoria_id,
         c.nombre AS categoria_nombre
       FROM productos p
       LEFT JOIN categorias c ON c.id = p.categoria_id
       WHERE p.id = $1`,
      [id]
    );

    if (productoResult.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NO_ENCONTRADO', message: 'Producto no encontrado' },
      });
    }

    const producto = productoResult.rows[0];

    const preciosResult = await pool.query(
      `SELECT
         pr.id AS precio_id,
         pr.precio,
         pr.fecha_actualizacion,
         pr.confianza_usuario,
         s.id AS supermercado_id,
         s.nombre AS supermercado_nombre,
         s.cadena AS supermercado_cadena
       FROM precios pr
       JOIN supermercados s ON s.id = pr.supermercado_id
       WHERE pr.producto_id = $1 AND s.activo = TRUE
       ORDER BY pr.precio ASC`,
      [id]
    );

    // Valoración: medias de calidad y precio, total, y mi nota.
    const valResult = await pool.query(
      `SELECT
         ROUND(AVG(calidad)::numeric, 1) AS calidad_media,
         ROUND(AVG(precio)::numeric, 1)  AS precio_media,
         COUNT(*)::int AS total,
         MAX(CASE WHEN usuario_id = $2 THEN calidad END) AS mi_calidad,
         MAX(CASE WHEN usuario_id = $2 THEN precio  END) AS mi_precio
       FROM valoraciones
       WHERE producto_id = $1`,
      [id, req.userId]
    );

    return res.json({
      producto,
      precios: preciosResult.rows,
      valoracion: valResult.rows[0],
    });
  } catch (err) {
    // Si el id no es un UUID válido, PostgreSQL lanza un error
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error getById producto:', err);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

async function buscar(req, res) {
  const rawQuery = req.query.q;
  if (rawQuery !== undefined && typeof rawQuery !== 'string') {
    return res.status(400).json({ error: { code: 'QUERY_INVALIDA', message: 'Envía un único texto de búsqueda.' } });
  }
  const q = (rawQuery ?? '').trim();
  if (q.length < 2) {
    return res.status(400).json({
      error: { code: 'QUERY_CORTA', message: 'Escribe al menos 2 caracteres para buscar' },
    });
  }
  if (q.length > 200 || q.includes('\0')) {
    return res.status(400).json({ error: { code: 'QUERY_INVALIDA', message: 'Usa un texto de hasta 200 caracteres.' } });
  }

  // An invalid explicit branch must not become an unrestricted search.
  const supermercadoId = optionalPgIntId(req.query.supermercado_id);
  if (supermercadoId === null) return invalidBranch(res);
  const tieneSuper = supermercadoId !== undefined;

  try {
    const params = [q];
    // Si buscamos dentro de un supermercado, traemos su precio y
    // filtramos a productos que tengan precio en esa tienda.
    let precioSelect = `
      NULL::numeric AS precio_actual,
      NULL::timestamptz AS fecha_precio`;
    let filtroSuper = '';
    if (tieneSuper) {
      params.push(supermercadoId); // $2
      precioSelect = `
        (SELECT pr.precio FROM precios pr
          WHERE pr.producto_id = p.id AND pr.supermercado_id = $2) AS precio_actual,
        (SELECT pr.fecha_actualizacion FROM precios pr
          WHERE pr.producto_id = p.id AND pr.supermercado_id = $2) AS fecha_precio`;
      filtroSuper = `AND EXISTS (SELECT 1 FROM precios pr
                       JOIN supermercados s ON s.id = pr.supermercado_id AND s.activo = TRUE
                       WHERE pr.producto_id = p.id AND pr.supermercado_id = $2)`;
    }

    const { rows } = await pool.query(
      `SELECT
         p.id, p.nombre, p.marca, p.tamano, p.presentacion, p.variante,
         p.cantidad_valor, p.cantidad_unidad, p.categoria_id,
         (SELECT f.url FROM fotos f
            WHERE f.producto_id = p.id
            ORDER BY (f.estado = 'verificada') DESC,
                     (f.votos_positivos - f.votos_negativos) DESC,
                     f.created_at DESC
            LIMIT 1) AS foto_url,
         (SELECT ROUND(AVG((v.calidad + v.precio) / 2.0)::numeric, 1)
            FROM valoraciones v WHERE v.producto_id = p.id) AS valoracion_media,
         ${precioSelect},
         similarity(unaccent(lower(p.nombre || ' ' || p.marca)), unaccent(lower($1))) AS similitud
       FROM productos p
       WHERE unaccent(lower(p.nombre || ' ' || p.marca)) % unaccent(lower($1))
       ${filtroSuper}
       ORDER BY similitud DESC
       LIMIT 30`,
      params
    );

    return res.json({ productos: rows, query: q });
  } catch (err) {
    console.error('Error buscando productos:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

// POST /productos  (alta de producto nuevo, p.ej. desde una línea sin_match del ticket)
const UNIDADES = ['L', 'ml', 'kg', 'g', 'ud'];

function catalogInputText(value, maxLength) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length <= maxLength && !text.includes('\0') ? text : null;
}

function measuredAmount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  // Match NUMERIC(10,3) without letting the database round a supplied quantity.
  return /^\d{1,7}(?:\.\d{1,3})?$/.test(text) && Number(text) > 0 ? text : null;
}

async function crear(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: { code: 'CAMPOS_REQUERIDOS', message: 'Envía los datos del producto.' } });
  }
  const nombre = catalogInputText(body.nombre, 500);
  const marca = catalogInputText(body.marca, 255);
  const tamano = catalogInputText(body.tamano, 100);
  const presentacion = catalogInputText(body.presentacion, 100);
  const variante = catalogInputText(body.variante, 100);
  const codigoBarras = catalogInputText(body.codigo_barras, 50);
  const fotoUrl = catalogInputText(body.foto_url, 500);
  if ([nombre, marca, tamano, presentacion, variante, codigoBarras, fotoUrl].includes(null)) {
    return res.status(400).json({ error: { code: 'CAMPOS_INVALIDOS', message: 'Revisa el tipo y la longitud de los datos del producto.' } });
  }
  const rawCategory = body.categoria_id;
  const categoriaId = rawCategory == null ? null : optionalPgIntId(typeof rawCategory === 'number' ? String(rawCategory) : rawCategory);
  if (rawCategory != null && categoriaId === null) {
    return res.status(400).json({ error: { code: 'CATEGORIA_INVALIDA', message: 'Indica una categoría válida.' } });
  }
  const cantidadValor = body.cantidad_valor ?? null;
  const cantidadUnidad = body.cantidad_unidad ?? null;

  // Campos que identifican al producto (regla 1). El nombre también es obligatorio.
  if (!nombre || !marca || !tamano || !presentacion) {
    return res.status(400).json({
      error: {
        code: 'CAMPOS_REQUERIDOS',
        message: 'nombre, marca, tamano y presentacion son obligatorios',
      },
    });
  }

  // La cantidad estructurada es opcional, pero si viene una parte, vienen ambas.
  const tieneValor = cantidadValor !== null && cantidadValor !== '';
  const tieneUnidad = cantidadUnidad !== null && cantidadUnidad !== '';
  if (tieneValor !== tieneUnidad) {
    return res.status(400).json({
      error: {
        code: 'CANTIDAD_INCOMPLETA',
        message: 'cantidad_valor y cantidad_unidad deben ir juntos o ninguno',
      },
    });
  }
  if (tieneUnidad && !UNIDADES.includes(cantidadUnidad)) {
    return res.status(400).json({
      error: {
        code: 'UNIDAD_INVALIDA',
        message: `cantidad_unidad debe ser una de: ${UNIDADES.join(', ')}`,
      },
    });
  }

  const cantidad = tieneValor ? measuredAmount(cantidadValor) : null;
  if (tieneValor && cantidad === null) {
    return res.status(400).json({ error: { code: 'CANTIDAD_INVALIDA', message: 'Indica una cantidad positiva con hasta tres decimales.' } });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO productos
         (nombre, marca, tamano, presentacion, variante,
          categoria_id, cantidad_valor, cantidad_unidad, codigo_barras, foto_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, nombre, marca, tamano, presentacion, variante,
                 categoria_id, cantidad_valor, cantidad_unidad, codigo_barras, foto_url`,
      [nombre, marca, tamano, presentacion, variante,
       categoriaId, cantidad,
       tieneUnidad ? cantidadUnidad : null, codigoBarras || null, fotoUrl || null]
    );
    return res.status(201).json({ producto: rows[0], ya_existia: false });
  } catch (err) {
    // 23505 = violación de UNIQUE (marca, tamano, presentacion, variante).
    // En vez de fallar, devolvemos el producto que ya existe para que el
    // cliente lo reutilice (así el flujo de "crear desde ticket" no se corta).
    if (err.code === '23505') {
      const existing = await pool.query(
        `SELECT id, nombre, marca, tamano, presentacion, variante,
                categoria_id, cantidad_valor, cantidad_unidad
         FROM productos
         WHERE marca = $1 AND tamano = $2 AND presentacion = $3 AND variante = $4`,
        [marca, tamano, presentacion, variante]
      );
      return res.status(200).json({ producto: existing.rows[0], ya_existia: true });
    }
    if (err.code === '23503') {
      return res.status(400).json({ error: { code: 'CATEGORIA_INVALIDA', message: 'La categoría indicada no existe.' } });
    }
    console.error('Error creando producto:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

const BARCODE = /^\d{6,14}$/;

function matchingOffCode(code, expected) {
  // OFF normalizes leading zeroes for UPC and other short printed forms.
  return typeof code === 'string' && code === code.trim() && BARCODE.test(code) &&
    code.replace(/^0+/, '') === expected.replace(/^0+/, '');
}

function offLabel(value, maxLength) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return text.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(text) ? text : '';
}

function offPhoto(value) {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.origin === 'https://images.openfoodfacts.org' &&
        !url.username && !url.password && !url.search && !url.hash &&
        /^\/images\/products\/[0-9A-Za-z/_\-.]+\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname)) {
      return url.href;
    }
  } catch { /* Optional metadata is unavailable. */ }
  return null;
}

// GET /productos/barcode/:codigo  (busca el producto en Open Food Facts)
async function porCodigo(req, res) {
  const codigo = (req.params.codigo || '').trim();
  if (!BARCODE.test(codigo)) {
    return res.status(400).json({
      error: { code: 'CODIGO_INVALIDO', message: 'Código de barras inválido' },
    });
  }
  const notFound = () => res.status(404).json({
    error: { code: 'NO_ENCONTRADO', message: 'Ese código no está en Open Food Facts' },
  });
  const unavailable = () => res.status(502).json({
    error: { code: 'OFF_ERROR', message: 'No se pudo consultar Open Food Facts' },
  });

  try {
    const url =
      `https://world.openfoodfacts.org/api/v2/product/${codigo}.json` +
      `?fields=code,product_name,product_name_es,brands,quantity,image_front_url,image_url`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'SupermarketPriceApp/0.1 (dev)' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    if (resp.status === 404) return notFound();
    if (!resp.ok) return unavailable();

    const data = await resp.json();
    if (data?.status === 0) return notFound();
    const p = data?.product;
    if (!p || typeof p !== 'object' || Array.isArray(p) ||
        (data.status !== undefined && data.status !== 1)) return unavailable();
    const codes = [data.code, p.code].filter(code => code !== undefined && code !== null);
    if (codes.length === 0 || codes.some(code => !matchingOffCode(code, codigo))) return unavailable();

    const nombre = offLabel(p.product_name_es, 500) || offLabel(p.product_name, 500);
    if (!nombre) return res.status(422).json({
      error: { code: 'METADATOS_INCOMPLETOS', message: 'El producto no tiene un nombre utilizable en Open Food Facts.' },
    });
    return res.json({
      producto: {
        codigo_barras: codigo,
        nombre,
        marca: offLabel(typeof p.brands === 'string' ? p.brands.split(',')[0] : null, 255),
        tamano: offLabel(p.quantity, 100),
        foto: offPhoto(p.image_front_url) || offPhoto(p.image_url),
      },
    });
  } catch (err) {
    console.error('Error consultando Open Food Facts:', err.name);
    return unavailable();
  }
}

function ratingScore(value) {
  if (typeof value === 'string' && value.length === 1 && /^[1-5]$/.test(value)) return Number(value);
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5) return value;
  return null;
}

// POST /productos/:id/valoraciones  (calidad + precio, 1-5; una por usuario)
async function valorar(req, res) {
  const productoId = req.params.id;
  const calidad = ratingScore(req.body?.calidad);
  const precio = ratingScore(req.body?.precio);
  if (calidad === null || precio === null) {
    return res.status(400).json({
      error: {
        code: 'VALORACION_INVALIDA',
        message: 'calidad y precio deben ser enteros del 1 al 5',
      },
    });
  }

  try {
    const prod = await pool.query('SELECT id FROM productos WHERE id = $1', [
      productoId,
    ]);
    if (prod.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'PRODUCTO_NO_ENCONTRADO', message: 'Producto no existe' },
      });
    }

    await pool.query(
      `INSERT INTO valoraciones (producto_id, usuario_id, calidad, precio)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (producto_id, usuario_id)
       DO UPDATE SET calidad = EXCLUDED.calidad,
                     precio  = EXCLUDED.precio,
                     updated_at = NOW()`,
      [productoId, req.userId, calidad, precio]
    );

    const agg = await pool.query(
      `SELECT ROUND(AVG(calidad)::numeric, 1) AS calidad_media,
              ROUND(AVG(precio)::numeric, 1)  AS precio_media,
              COUNT(*)::int AS total
       FROM valoraciones WHERE producto_id = $1`,
      [productoId]
    );

    return res.json({
      valoracion: {
        ...agg.rows[0],
        mi_calidad: calidad,
        mi_precio: precio,
      },
    });
  } catch (err) {
    if (err.code === '22P02') {
      return res.status(400).json({
        error: { code: 'ID_INVALIDO', message: 'El id no es válido' },
      });
    }
    console.error('Error valorando producto:', err.code || err.name);
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

module.exports = { list, getById, buscar, crear, valorar, porCodigo };
