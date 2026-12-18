const tokenService = require('../services/token');
const pool = require('../db/pool');
const passwordService = require('../services/password');

// Matches the bcrypt cost used for real users, without authenticating this value.
const DUMMY_PASSWORD_HASH = '$2b$10$t1EC7z7q6P0mFWHf0cFXa.wTg8hQq4BKuff5JSPOQbWmucdxtco7O';

function validEmail(value, { forRegistration = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255) return false;
  return !forRegistration || /^[^\s@]+@[^\s@]+$/.test(value.trim());
}

// Keep raw account, row and connection details out of authentication logs.
function databaseCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code)
    ? error.code : 'ERROR_INTERNO';
}

function badInput(res, message) {
  return res.status(400).json({ error: { code: 'DATOS_INVALIDOS', message } });
}

async function register(req, res) {
  const { email, password, nombre } = req.body ?? {};
  if (!validEmail(email, { forRegistration: true }) || typeof password !== 'string' ||
      (nombre != null && (typeof nombre !== 'string' || nombre.length > 255))) {
    return badInput(res, 'Indica un correo, contraseña y nombre válidos');
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return badInput(res, 'La contraseña no puede superar 72 bytes');
  }

  if (password.length < 8) {
    return res.status(400).json({
      error: {
        code: 'PASSWORD_CORTA',
        message: 'La contraseña debe tener al menos 8 caracteres',
      },
    });
  }

  try {
    const passwordHash = await passwordService.hash(password);

    const { rows } = await pool.query(
      `INSERT INTO usuarios (email, password_hash, nombre)
       VALUES ($1, $2, $3)
       RETURNING id, email, nombre, confiabilidad, created_at`,
      [email.trim().toLowerCase(), passwordHash, nombre?.trim() || null]
    );

    return res.status(201).json({ user: rows[0] });
  } catch (err) {
    // Email duplicado: la BD lo bloquea con su UNIQUE, aquí lo traducimos
    if (err.code === '23505') {
      return res.status(409).json({
        error: {
          code: 'EMAIL_YA_REGISTRADO',
          message: 'Ese email ya está en uso',
        },
      });
    }
    console.error('Error en register:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

async function login(req, res) {
  const { email, password } = req.body ?? {};
  // Allow passwords registered before the new bcrypt length check.
  if (!validEmail(email) || typeof password !== 'string' || !password) {
    return badInput(res, 'email y password son obligatorios');
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, email, nombre, confiabilidad, password_hash
       FROM usuarios
       WHERE email = $1`,
      [email.toLowerCase()]
    );

    const user = rows[0];

    // Mismo error para "no existe" y "contraseña mal": no damos pistas
    const passwordOk = await passwordService.verify(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);

    if (!user || !passwordOk) {
      return res.status(401).json({
        error: {
          code: 'CREDENCIALES_INVALIDAS',
          message: 'Email o contraseña incorrectos',
        },
      });
    }

    // Actualizamos last_login (no bloqueante, si falla no importa)
    pool.query('UPDATE usuarios SET last_login = NOW() WHERE id = $1', [user.id])
      .catch((err) => console.error('No se pudo actualizar last_login:', databaseCode(err)));

    const accessToken = tokenService.signAccessToken(user.id);
    const refreshToken = tokenService.signRefreshToken(user.id);

    return res.json({
      user: {
        id: user.id,
        email: user.email,
        nombre: user.nombre,
        confiabilidad: user.confiabilidad,
      },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error('Error en login:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}
async function refresh(req, res) {
  const { refreshToken } = req.body ?? {};

  if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 4096) {
    return res.status(400).json({
      error: {
        code: 'DATOS_INVALIDOS',
        message: 'refreshToken es obligatorio',
      },
    });
  }

  let payload;
  try {
    payload = tokenService.verify(refreshToken);
  } catch (err) {
    return res.status(401).json({
      error: {
        code: 'TOKEN_INVALIDO',
        message: 'Refresh token inválido o expirado',
      },
    });
  }

  if (payload.type !== 'refresh') {
    return res.status(401).json({
      error: {
        code: 'TOKEN_TIPO_INVALIDO',
        message: 'Se esperaba un refresh token',
      },
    });
  }

  try {
    // Verificamos que el usuario aún existe (por si lo borraron)
    const { rows } = await pool.query(
      'SELECT id FROM usuarios WHERE id = $1',
      [payload.sub]
    );
    if (rows.length === 0) {
      return res.status(401).json({
        error: { code: 'USUARIO_NO_EXISTE', message: 'Usuario no encontrado' },
      });
    }

    const accessToken = tokenService.signAccessToken(payload.sub);
    return res.json({ accessToken });
  } catch (err) {
    console.error('Error en refresh:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

async function getMe(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT id, email, nombre, confiabilidad,
              tickets_subidos, fotos_verificadas,
              created_at, last_login
       FROM usuarios
       WHERE id = $1`,
      [req.userId]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        error: { code: 'USUARIO_NO_EXISTE', message: 'Usuario no encontrado' },
      });
    }

    return res.json({ user: rows[0] });
  } catch (err) {
    console.error('Error en getMe:', databaseCode(err));
    return res.status(500).json({
      error: { code: 'ERROR_INTERNO', message: 'Algo falló' },
    });
  }
}

module.exports = { register, login, refresh, getMe };
