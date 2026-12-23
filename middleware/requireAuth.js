'use strict';

const logger = require('../logger');
const { resolveSession } = require('./session');

// ============================================================
//  MIDDLEWARES DE AUTENTICACIÓN
//  La sesión es la del dispositivo que hace la petición
//  (ver middleware/session.js).
// ============================================================

function guard(db, isAllowed, message) {
  return function (req, res, next) {
    let session;
    try {
      session = resolveSession(db, req);
    } catch (err) {
      logger.error('[Auth Middleware] Error leyendo sesión:', err.message);
      return res.status(500).json({ success: false, error: 'Error interno de autenticación' });
    }
    if (!session) {
      return res.status(401).json({ success: false, error: 'Sesión requerida', code: 'NO_SESSION' });
    }
    if (!isAllowed(session)) {
      return res.status(403).json({ success: false, error: message, code: 'FORBIDDEN' });
    }
    req.session = session;
    next();
  };
}

const isOwner = (session) => session.role === 'owner' && Number(session.is_client) !== 1;

// requireSession — cualquier usuario con sesión activa (owner o staff).
const requireSession = (db) => guard(db, () => true, '');

// requireOwner — solo el propietario.
const requireOwner = (db) => guard(db, isOwner, 'Se requieren permisos de propietario');

module.exports = { requireSession, requireOwner, guard, isOwner };
