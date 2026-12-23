'use strict';

// ============================================================
//  auth.js — Entrada a la app
//
//  Sin cuentas: el dueño crea una clave en su PC la primera vez y
//  listo. No hace falta internet ni que nadie active nada.
//
//  · La primera configuración solo se puede hacer desde la propia PC.
//  · La clave se comprueba siempre contra la guardada en la PC.
//  · Si la olvida: código de recuperación (se muestra una sola vez) o,
//    para quienes ya tenían cuenta con email, su clave de esa cuenta.
// ============================================================

const crypto    = require('crypto');
const bcrypt    = require('bcrypt');
const rateLimit = require('express-rate-limit');
const logger    = require('./logger');
const { db, saveLocalSession, getLocalSession, clearLocalSession, safeLower, safeStr } = require('./db');
const {
  isLocalRequest, resolveSession, createToken, setSessionCookie, clearSessionCookie,
  readSetting, writeSetting,
} = require('./middleware/session');

const MIN_PASSWORD = 6;
const MAX_PASSWORD = 128;
const RECOVERY_KEY = 'auth.recovery_hash';
// Sin 0/O ni 1/I/L para que se pueda copiar a mano sin errores.
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const isBcrypt = (value) => /^\$2[aby]\$/.test(String(value || ''));

/** El frontend manda la clave en Base64 (UTF-8). */
function decodePassword(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  return Buffer.from(raw, 'base64').toString('utf8').trim();
}

function matchesStored(password, stored) {
  if (!password || !stored) return false;
  return isBcrypt(stored) ? bcrypt.compareSync(password, stored) : stored === password;
}

/**
 * Compara la clave y reconoce dos formatos que dejaron versiones viejas:
 * la clave guardada en Base64, y la clave con ñ o acentos mal codificados.
 * Devuelve { ok, rehash }.
 */
function checkPassword(password, stored) {
  if (matchesStored(password, stored)) return { ok: true, rehash: !isBcrypt(stored) };
  const variants = [
    Buffer.from(password, 'utf8').toString('base64'),
    Buffer.from(password, 'latin1').toString('utf8'),
  ];
  // La variante con acentos perdidos se acepta solo si de verdad tenía
  // caracteres especiales; si no, sería idéntica a la clave ya probada.
  for (const variant of variants) {
    if (variant !== password && matchesStored(variant, stored)) return { ok: true, rehash: true };
  }
  return { ok: false, rehash: false };
}

function passwordProblem(password) {
  if (password.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`;
  if (password.length > MAX_PASSWORD) return 'La contraseña es demasiado larga';
  return null;
}

function generateRecoveryCode() {
  let code = '';
  for (let i = 0; i < 16; i++) code += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return code.match(/.{4}/g).join('-');
}

const normalizeCode = (code) => safeStr(code).toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Comprueba email + clave en la cuenta online que usaban las versiones
 * anteriores. Solo sirve para recuperar el acceso: nunca bloquea la entrada.
 */
async function verifyLegacyAccount(email, password) {
  const apiKey = String(process.env.FIREBASE_API_KEY || '').trim();
  if (!apiKey || !email || !password) return false;
  const signIn = async (candidate) => {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: candidate, returnSecureToken: true }),
        signal: AbortSignal.timeout(6000),
      }
    );
    const data = await res.json().catch(() => ({}));
    return !!(res.ok && data.localId && safeLower(data.email || email) === email);
  };
  try {
    if (await signIn(password)) return true;
    return await signIn(Buffer.from(password, 'utf8').toString('base64'));
  } catch (err) {
    logger.warn(`[Auth] Cuenta online no disponible: ${err.message}`);
    return false;
  }
}

async function sendLegacyResetEmail(email) {
  const apiKey = String(process.env.FIREBASE_API_KEY || '').trim();
  if (!apiKey || !email) return false;
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'PASSWORD_RESET', email }),
        signal: AbortSignal.timeout(6000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

// ============================================================
//  RUTAS
//  _ctx (solo tests) permite inyectar la base y las funciones de sesión.
// ============================================================
function registerAuthRoutes(app, notifyChange, _ctx = null) {
  const _db         = _ctx?.db                || db;
  const _getLocal   = _ctx?.getLocalSession   || getLocalSession;
  const _saveLocal  = _ctx?.saveLocalSession  || saveLocalSession;
  const _clearLocal = _ctx?.clearLocalSession || clearLocalSession;
  const native      = _db._native;

  const getConfig = () => native.prepare('SELECT * FROM config WHERE id = 1').get() || null;
  const hasOwner  = (cfg) => !!(cfg && cfg.master_pass);
  const setPassword = (password) =>
    native.prepare('UPDATE config SET master_pass = ? WHERE id = 1').run(bcrypt.hashSync(password, 10));

  const limiter = (message) => rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    validate: { xForwardedForHeader: false }, // se ignora a propósito (ver trust proxy en server.js)
    skipSuccessfulRequests: true, // cambiar de turno muchas veces no debe bloquear a nadie
    handler: (_req, res) => res.status(429).json({ success: false, message }),
    standardHeaders: true,
    legacyHeaders: false,
  });
  const passwordLimiter = limiter('Demasiados intentos. Esperá 15 minutos por seguridad.');
  const pinLimiter      = limiter('Demasiados intentos de PIN. Esperá 15 minutos por seguridad.');

  const safe = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
    logger.error(`[Auth] ${req.path}: ${err.message}`);
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Error interno del servidor' });
  });

  /** Abre la sesión en el lugar correcto: la PC o la cookie del dispositivo. */
  function openSession(req, res, user) {
    if (isLocalRequest(req)) _saveLocal(user);
    else setSessionCookie(res, createToken(native, user));
    const { employeeId, ...publicUser } = user;
    return res.json({ success: true, user: publicUser });
  }

  const ownerUser = (cfg) => ({
    email: safeStr(cfg.master_email), name: 'Propietario', role: 'owner',
    restaurant: safeStr(cfg.restaurant_name, 'Mi Restaurante'), isClient: false,
  });

  // ── Estado inicial (lo usa la pantalla de entrada) ────────
  app.get('/api/auth/setup-status', safe((req, res) => {
    const cfg = getConfig();
    res.json({
      success: true,
      needsSetup: !hasOwner(cfg),
      canSetup: isLocalRequest(req),
      restaurant: hasOwner(cfg) ? safeStr(cfg.restaurant_name) : '',
      isMainPc: isLocalRequest(req),
    });
  }));

  // ── Sesión de este dispositivo ────────────────────────────
  app.get('/api/auth/session', safe(async (req, res) => {
    const session = isLocalRequest(req) ? await _getLocal() : resolveSession(_db, req);
    if (!session || !session.role) return res.json({ success: false, reason: 'no_session' });
    res.json({
      success: true,
      user: {
        email:      safeStr(session.email),
        name:       safeStr(session.name, 'Usuario'),
        role:       safeStr(session.role, 'staff'),
        restaurant: safeStr(session.restaurant),
        isClient:   Number(session.is_client) === 1,
        lastLogin:  session.last_login || 0,
      },
    });
  }));

  // ── PRIMERA VEZ: el dueño crea su clave ───────────────────
  app.post('/api/auth/setup', passwordLimiter, safe((req, res) => {
    if (!isLocalRequest(req)) {
      return res.status(403).json({
        success: false, code: 'SETUP_ONLY_ON_PC',
        message: 'La primera configuración se hace desde la PC donde instalaste el programa.',
      });
    }
    const restaurant = safeStr(req.body?.restaurant);
    const email      = safeLower(req.body?.email);
    const password   = decodePassword(req.body?.password);

    if (!restaurant || restaurant.length > 100) {
      return res.status(400).json({ success: false, message: 'Escribí el nombre del local' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Formato de email inválido' });
    }
    const problem = passwordProblem(password);
    if (problem) return res.status(400).json({ success: false, message: problem });

    const code = generateRecoveryCode();
    const hash = bcrypt.hashSync(password, 10);
    const codeHash = bcrypt.hashSync(normalizeCode(code), 10);

    const created = native.transaction(() => {
      if (hasOwner(getConfig())) return false;
      native.prepare(
        `INSERT INTO config (id, restaurant_name, master_email, master_pass, currency)
         VALUES (1, ?, ?, ?, '$')
         ON CONFLICT(id) DO UPDATE SET
           restaurant_name = excluded.restaurant_name,
           master_email    = excluded.master_email,
           master_pass     = excluded.master_pass`
      ).run(restaurant, email, hash);
      writeSetting(native, RECOVERY_KEY, codeHash);
      return true;
    })();

    if (!created) {
      return res.status(409).json({
        success: false, code: 'ALREADY_CONFIGURED',
        message: 'Esta PC ya tiene un dueño configurado. Entrá con tu contraseña.',
      });
    }

    const user = ownerUser(getConfig());
    _saveLocal(user);
    notifyChange('config:updated');
    logger.info('[Auth] ✅ Local configurado por primera vez');
    res.json({ success: true, user, recoveryCode: code });
  }));

  // ── ENTRADA DEL DUEÑO ─────────────────────────────────────
  app.post('/api/login/owner', passwordLimiter, safe(async (req, res) => {
    const email    = safeLower(req.body?.email);
    const password = decodePassword(req.body?.password);

    if (!password) return res.status(400).json({ success: false, message: 'Escribí tu contraseña' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Formato de email inválido' });
    }
    if (password.length < 4) {
      return res.status(400).json({ success: false, message: 'Contraseña demasiado corta' });
    }

    const cfg = getConfig();
    if (!hasOwner(cfg)) {
      return res.status(409).json({
        success: false, code: 'SETUP_REQUIRED',
        message: 'Todavía no hay un dueño configurado en esta PC.',
      });
    }

    const wrong = () => res.status(401).json({ success: false, message: 'Email o contraseña incorrectos' });
    const storedEmail = safeLower(cfg.master_email);
    // El email es opcional, pero si lo escriben tiene que ser el del dueño.
    if (email && storedEmail && email !== storedEmail) return wrong();

    const { ok, rehash } = checkPassword(password, cfg.master_pass);
    if (ok) {
      if (rehash) setPassword(password);
    } else {
      // Versiones anteriores permitían cambiar la clave por email: si la
      // cuenta online confirma email + clave, se actualiza la de la PC.
      if (!storedEmail || !(await verifyLegacyAccount(storedEmail, password))) {
        logger.warn('[Auth] Entrada del dueño rechazada: contraseña incorrecta');
        return wrong();
      }
      setPassword(password);
      logger.info('[Auth] Clave local actualizada desde la cuenta online verificada');
    }

    logger.info('[Auth] ✅ Entró el propietario');
    return openSession(req, res, ownerUser(getConfig()));
  }));

  // ── ENTRADA DEL PERSONAL ──────────────────────────────────
  app.post('/api/login/staff', pinLimiter, safe((req, res) => {
    const restaurant = safeStr(req.body?.restaurant);
    const name       = safeStr(req.body?.name);
    const pin        = safeStr(req.body?.pin);

    if (!name || !pin) {
      return res.status(400).json({ success: false, message: 'Nombre y PIN son requeridos' });
    }

    const cfg = getConfig();
    const officialName = safeStr(cfg?.restaurant_name);
    if (!hasOwner(cfg) || (restaurant && safeLower(restaurant) !== safeLower(officialName))) {
      return res.status(401).json({ success: false, message: 'Nombre del local incorrecto' });
    }

    const emp = native.prepare('SELECT * FROM employees WHERE active = 1').all()
      .filter((e) => !e.deleted && safeLower(e.name) === safeLower(name))
      .find((e) => e.pin && matchesStored(pin, String(e.pin)));
    if (!emp) return res.status(401).json({ success: false, message: 'Nombre o PIN incorrecto' });

    if (!isBcrypt(emp.pin)) {
      native.prepare('UPDATE employees SET pin = ? WHERE id = ?').run(bcrypt.hashSync(pin, 10), emp.id);
    }

    logger.info(`[Auth] ✅ Login staff: ${emp.name} (${emp.role})`);
    return openSession(req, res, {
      email: null, name: safeStr(emp.name), role: safeStr(emp.role, 'waiter'),
      restaurant: officialName, isClient: true, employeeId: emp.id,
    });
  }));

  // ── SALIR ─────────────────────────────────────────────────
  app.post('/api/auth/logout', safe((req, res) => {
    if (isLocalRequest(req)) _clearLocal();
    clearSessionCookie(res);
    res.json({ success: true });
  }));

  // ── CAMBIAR LA CLAVE (pide la actual) ─────────────────────
  app.post('/api/auth/change-password', passwordLimiter, safe((req, res) => {
    const current = safeStr(req.body?.currentPassword);
    const next    = safeStr(req.body?.newPassword);
    if (!current || !next) {
      return res.status(400).json({ success: false, message: 'Contraseña actual y nueva son requeridas' });
    }
    const cfg = getConfig();
    if (!hasOwner(cfg)) return res.status(404).json({ success: false, message: 'No existe configuración' });
    if (!checkPassword(current, cfg.master_pass).ok) {
      return res.status(401).json({ success: false, message: 'Contraseña actual incorrecta' });
    }
    const problem = passwordProblem(next);
    if (problem) return res.status(400).json({ success: false, message: problem });
    setPassword(next);
    logger.info('[Auth] ✅ Contraseña actualizada');
    res.json({ success: true });
  }));

  // ── CÓDIGO DE RECUPERACIÓN NUEVO (pide la clave) ──────────
  app.post('/api/auth/recovery-code', passwordLimiter, safe((req, res) => {
    const cfg = getConfig();
    if (!hasOwner(cfg) || !checkPassword(decodePassword(req.body?.password), cfg.master_pass).ok) {
      return res.status(401).json({ success: false, message: 'Contraseña incorrecta' });
    }
    const code = generateRecoveryCode();
    writeSetting(native, RECOVERY_KEY, bcrypt.hashSync(normalizeCode(code), 10));
    res.json({ success: true, recoveryCode: code });
  }));

  // ── OLVIDÉ MI CLAVE ───────────────────────────────────────
  // Solo desde la PC y con el código. Antes alcanzaba con saber el email.
  app.post('/api/auth/reset-local', passwordLimiter, safe((req, res) => {
    if (!isLocalRequest(req)) {
      return res.status(403).json({ success: false, message: 'Esto se hace desde la PC principal.' });
    }
    const code     = normalizeCode(req.body?.recoveryCode);
    const password = decodePassword(req.body?.password);
    const stored   = readSetting(native, RECOVERY_KEY);
    if (!code || !stored || !bcrypt.compareSync(code, stored)) {
      return res.status(401).json({ success: false, message: 'El código de recuperación no es correcto.' });
    }
    const problem = passwordProblem(password);
    if (problem) return res.status(400).json({ success: false, message: problem });

    const fresh = generateRecoveryCode(); // cada código sirve una sola vez
    native.transaction(() => {
      setPassword(password);
      writeSetting(native, RECOVERY_KEY, bcrypt.hashSync(normalizeCode(fresh), 10));
    })();
    logger.info('[Auth] Clave restablecida con código de recuperación');
    res.json({ success: true, recoveryCode: fresh });
  }));

  // Cuentas con email de versiones anteriores: enlace para cambiar la clave.
  app.post('/api/auth/recover-email', passwordLimiter, safe(async (req, res) => {
    const cfg = getConfig();
    const sent = isLocalRequest(req) && cfg && await sendLegacyResetEmail(safeLower(cfg.master_email));
    if (!sent) {
      return res.status(400).json({ success: false, message: 'No hay una cuenta con email asociada, o no hay internet.' });
    }
    res.json({ success: true });
  }));

  logger.info('✅ [Auth] Rutas de autenticación registradas');
}

module.exports = { registerAuthRoutes, verifyLegacyAccount, checkPassword };
