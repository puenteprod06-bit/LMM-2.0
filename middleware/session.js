'use strict';

// ============================================================
//  middleware/session.js — Quién está usando ESTE dispositivo
//
//  · La PC principal (la app de escritorio) usa la fila local_session,
//    como siempre.
//  · Cada celular, tablet o pantalla de la red tiene su propia sesión,
//    guardada en una cookie firmada. Antes había una sola sesión para
//    todos: si un mozo entraba desde el celular, la PC del dueño pasaba
//    a ser "mozo", y cualquier equipo de la red actuaba como el dueño.
//
//  La cookie no guarda datos sensibles y se invalida sola si el empleado
//  se desactiva, se borra, o si cambia su PIN o la clave del dueño.
// ============================================================

const crypto = require('crypto');
const logger = require('../logger');

const COOKIE = 'lmm_sid';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 días
const SECRET_KEY = 'auth.session_secret';
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const secrets = new WeakMap();

function nativeOf(db) {
  return db && db._native ? db._native : db;
}

function ensureStore(native) {
  native.exec(`CREATE TABLE IF NOT EXISTS integrations (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0
  )`);
}

function readSetting(db, key) {
  const native = nativeOf(db);
  ensureStore(native);
  const row = native.prepare('SELECT value FROM integrations WHERE key = ?').get(key);
  return row ? row.value : null;
}

function writeSetting(db, key, value) {
  const native = nativeOf(db);
  ensureStore(native);
  native.prepare(
    `INSERT INTO integrations (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, String(value), Date.now());
}

function getSecret(db) {
  const native = nativeOf(db);
  if (secrets.has(native)) return secrets.get(native);
  let secret = readSetting(native, SECRET_KEY);
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    writeSetting(native, SECRET_KEY, secret);
  }
  secrets.set(native, secret);
  return secret;
}

function hmac(secret, text) {
  return crypto.createHmac('sha256', secret).update(String(text)).digest('base64url');
}

/**
 * ¿La petición sale de la propia PC? Se exige además que la dirección
 * pedida sea localhost: así una web externa abierta en esa misma PC no
 * puede hacerse pasar por la app apuntando su dominio a 127.0.0.1.
 */
function isLocalRequest(req) {
  const headers = (req && req.headers) || {};
  if (headers['x-forwarded-for'] || headers.forwarded) return false;
  const address = req.socket && req.socket.remoteAddress;
  return LOOPBACK.has(address) && LOCAL_HOST.test(String(headers.host || ''));
}

function readCookie(req, name = COOKIE) {
  const raw = String((req && req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function ownerRow(native) {
  return native.prepare('SELECT master_email, master_pass, restaurant_name FROM config WHERE id = 1').get() || null;
}

function employeeRow(native, id) {
  const row = native.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  return row && row.active && !row.deleted ? row : null;
}

/** Crea la cookie firmada para un dispositivo de la red. */
function createToken(db, user) {
  const native = nativeOf(db);
  const secret = getSecret(native);
  let credential;
  if (user.role === 'owner' && !user.isClient) {
    credential = (ownerRow(native) || {}).master_pass;
  } else {
    credential = (employeeRow(native, user.employeeId) || {}).pin;
  }
  if (!credential) throw new Error('No se pudo crear la sesión del dispositivo');
  const payload = Buffer.from(JSON.stringify({
    k: user.isClient ? 'staff' : 'owner',
    id: user.isClient ? user.employeeId : 0,
    c: hmac(secret, credential).slice(0, 22),
    e: Date.now() + MAX_AGE_MS,
  })).toString('base64url');
  return `${payload}.${hmac(secret, payload)}`;
}

function verifyToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const native = nativeOf(db);
  const secret = getSecret(native);
  const expected = Buffer.from(hmac(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || !(data.e > Date.now())) return null;

  const cfg = ownerRow(native);
  if (!cfg) return null;

  if (data.k === 'owner') {
    if (!cfg.master_pass || hmac(secret, cfg.master_pass).slice(0, 22) !== data.c) return null;
    return {
      email: cfg.master_email || '', role: 'owner', name: 'Propietario',
      restaurant: cfg.restaurant_name || '', is_client: 0, last_login: 0,
    };
  }
  const emp = employeeRow(native, data.id);
  if (!emp || hmac(secret, emp.pin).slice(0, 22) !== data.c) return null;
  return {
    email: '', role: emp.role || 'waiter', name: emp.name || '',
    restaurant: cfg.restaurant_name || '', is_client: 1, last_login: 0,
  };
}

/** Sesión del dispositivo que hace la petición, o null. */
function resolveSession(db, req) {
  const native = nativeOf(db);
  if (isLocalRequest(req)) {
    const row = native.prepare('SELECT * FROM local_session WHERE id = 1').get();
    // Una fila sin rol solo guarda datos técnicos (device_id): no es un login.
    return row && row.role ? row : null;
  }
  return verifyToken(native, readCookie(req));
}

function setSessionCookie(res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', maxAge: MAX_AGE_MS, path: '/' });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', path: '/' });
}

/** ¿La petición viene de una página de la propia app? Sin Origin no es una web. */
function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

/** Las escrituras solo se aceptan desde las páginas de la propia app. */
function sameOriginWrites(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || isSameOrigin(req)) return next();
  logger.warn(`[Seguridad] Escritura bloqueada desde ${req.headers.origin}`);
  return res.status(403).json({ success: false, error: 'Origen no permitido', code: 'BAD_ORIGIN' });
}

module.exports = {
  COOKIE, isLocalRequest, readCookie, createToken, verifyToken, resolveSession,
  setSessionCookie, clearSessionCookie, sameOriginWrites, isSameOrigin, readSetting, writeSetting,
};
