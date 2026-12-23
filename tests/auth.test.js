'use strict';

/**
 * tests/auth.test.js
 *
 * Cubre la lógica de auth.js a través del helper buildTestApp.
 *
 * Escenarios cubiertos:
 *   - GET  /api/auth/session    — con y sin sesión activa
 *   - POST /api/auth/setup      — primera vez, sin cuenta
 *   - POST /api/login/owner     — clave correcta/incorrecta, recuperación
 *   - POST /api/login/staff     — restaurante correcto/incorrecto, PIN válido/inválido
 *   - POST /api/auth/logout
 *   - POST /api/auth/change-password
 */

const request = require('supertest');
const bcrypt  = require('bcrypt');
const express = require('express');
const bodyParser = require('body-parser');
const Database = require('better-sqlite3');

const { registerAuthRoutes } = require('../auth');
const { requireSession, requireOwner } = require('../middleware/requireAuth');

// ── Schema mínimo para auth ───────────────────────────────────
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS config (
    id INTEGER PRIMARY KEY,
    master_email TEXT,
    master_pass  TEXT,
    restaurant_name TEXT DEFAULT 'Test Resto',
    currency TEXT DEFAULT '$'
  );
  CREATE TABLE IF NOT EXISTS local_session (
    id INTEGER PRIMARY KEY,
    email TEXT, role TEXT, name TEXT,
    restaurant TEXT, is_client INTEGER DEFAULT 0,
    last_login INTEGER, last_license INTEGER
  );
  CREATE TABLE IF NOT EXISTS employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT, role TEXT, pin TEXT,
    phone TEXT, active INTEGER DEFAULT 1
  );
`;

// Contraseña de prueba: 'testpass'
const BCRYPT_PASS = bcrypt.hashSync('testpass', 10);

function buildAuthApp({ withConfig = true, withSession = false, withStaff = false } = {}) {
  const native = new Database(':memory:');
  native.exec(SCHEMA);

  if (withConfig) {
    native.prepare(
      `INSERT INTO config (id, master_email, master_pass, restaurant_name) VALUES (1, ?, ?, ?)`
    ).run('owner@test.com', BCRYPT_PASS, 'Mi Restó');
  }

  if (withSession) {
    native.prepare(
      `INSERT INTO local_session (id, email, role, name, restaurant, is_client) VALUES (1, ?, ?, ?, ?, 0)`
    ).run('owner@test.com', 'owner', 'Test Owner', 'Mi Restó');
  }

  if (withStaff) {
    native.prepare(
      `INSERT INTO employees (name, role, pin, active) VALUES (?, ?, ?, 1)`
    ).run('Carlos', 'waiter', '1234'); // PIN en texto plano (legacy)
  }

  // Wrapper db compatible con la API callback-style que usa auth.js internamente
  const dbWrapper = {
    _native: native,
    get(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      const p = Array.isArray(params) ? params : (params !== undefined ? [params] : []);
      try {
        const row = native.prepare(sql).get(...p);
        if (typeof cb === 'function') cb(null, row);
        return row;
      } catch (err) {
        if (typeof cb === 'function') cb(err);
        else throw err;
      }
    },
    run(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      const p = Array.isArray(params) ? params : (params !== undefined ? [params] : []);
      try {
        const result = native.prepare(sql).run(...p);
        if (typeof cb === 'function') cb.call({ lastID: result.lastInsertRowid, changes: result.changes }, null);
        return result;
      } catch (err) {
        if (typeof cb === 'function') cb(err);
        else throw err;
      }
    },
    all(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      const p = Array.isArray(params) ? params : (params !== undefined ? [params] : []);
      try {
        const rows = native.prepare(sql).all(...p);
        if (typeof cb === 'function') cb(null, rows);
        return rows;
      } catch (err) {
        if (typeof cb === 'function') cb(err);
        else throw err;
      }
    }
  };

  // Helpers de sesión que operan sobre la DB in-memory
  const ctx = {
    db: dbWrapper,
    getLocalSession() {
      return Promise.resolve(
        native.prepare('SELECT * FROM local_session WHERE id = 1').get() || null
      );
    },
    saveLocalSession({ email, role, name, restaurant, isClient }) {
      native.prepare(
        `INSERT OR REPLACE INTO local_session
         (id, email, role, name, restaurant, is_client, last_login)
         VALUES (1, ?, ?, ?, ?, ?, ?)`
      ).run(
        (email || '').toLowerCase().trim(),
        role       || 'staff',
        name       || '',
        restaurant || '',
        isClient   ? 1 : 0,
        Date.now()
      );
    },
    clearLocalSession() {
      native.prepare('DELETE FROM local_session WHERE id = 1').run();
    },
    updateLicenseTimestamp() {
      native.prepare('UPDATE local_session SET last_license = ? WHERE id = 1').run(Date.now());
    }
  };

  const notifyChange = jest.fn();
  const app = express();
  app.use(bodyParser.json());

  // Montar auth inyectando la DB in-memory (sin rate limiter de producción en tests)
  registerAuthRoutes(app, notifyChange, ctx);

  return { app, db: dbWrapper, native, notifyChange };
}

// ── Helpers ───────────────────────────────────────────────────
// El frontend envía la contraseña en Base64
function b64(str) { return Buffer.from(str).toString('base64'); }

// ═══════════════════════════════════════════════════════════════
//  GET /api/auth/session
// ═══════════════════════════════════════════════════════════════
describe('GET /api/auth/session', () => {

  test('sin sesión devuelve success false', async () => {
    const { app } = buildAuthApp({ withSession: false });
    const res = await request(app).get('/api/auth/session');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.reason).toBe('no_session');
  });

  test('con sesión activa devuelve datos del usuario', async () => {
    const { app } = buildAuthApp({ withSession: true });
    const res = await request(app).get('/api/auth/session');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe('owner@test.com');
    expect(res.body.user.role).toBe('owner');
    expect(res.body.user.isClient).toBe(false);
  });

});

// ═══════════════════════════════════════════════════════════════
//  POST /api/login/owner — validaciones básicas
// ═══════════════════════════════════════════════════════════════
describe('POST /api/login/owner — validaciones', () => {

  test('sin body devuelve 400', async () => {
    const { app } = buildAuthApp();
    const res = await request(app).post('/api/login/owner').send({});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('email con formato inválido devuelve 400', async () => {
    const { app } = buildAuthApp();
    const res = await request(app)
      .post('/api/login/owner')
      .send({ email: 'no-es-un-email', password: b64('testpass') });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/email/i);
  });

  test('contraseña menor a 4 caracteres devuelve 400', async () => {
    const { app } = buildAuthApp();
    const res = await request(app)
      .post('/api/login/owner')
      .send({ email: 'owner@test.com', password: b64('abc') });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/corta/i);
  });

});

// ═══════════════════════════════════════════════════════════════
//  PRIMERA VEZ — el dueño crea su clave, sin cuenta ni internet
// ═══════════════════════════════════════════════════════════════
describe('POST /api/auth/setup', () => {
  const setup = (app, body = {}) => request(app).post('/api/auth/setup')
    .send({ restaurant: 'La Trattoria', password: b64('mipassword'), ...body });

  test('crea el dueño, entra y no llama a ningún servicio externo', async () => {
    const realFetch = global.fetch;
    global.fetch = jest.fn();
    try {
      const { app, native, notifyChange } = buildAuthApp({ withConfig: false });
      expect((await request(app).get('/api/auth/setup-status')).body).toMatchObject({ needsSetup: true, canSetup: true });

      const res = await setup(app);
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ role: 'owner', restaurant: 'La Trattoria', isClient: false });
      expect(res.body.recoveryCode).toMatch(/^([A-Z0-9]{4}-){3}[A-Z0-9]{4}$/);
      const cfg = native.prepare('SELECT * FROM config WHERE id = 1').get();
      expect(bcrypt.compareSync('mipassword', cfg.master_pass)).toBe(true);
      expect(native.prepare('SELECT role FROM local_session WHERE id = 1').get().role).toBe('owner');
      expect(notifyChange).toHaveBeenCalledWith('config:updated');
      expect(global.fetch).not.toHaveBeenCalled();
      expect((await request(app).get('/api/auth/setup-status')).body.needsSetup).toBe(false);
    } finally { global.fetch = realFetch; }
  });

  test('no puede pisar a un dueño que ya existe', async () => {
    const { app, native } = buildAuthApp({ withConfig: true });
    const res = await setup(app);
    expect(res.status).toBe(409);
    expect(native.prepare('SELECT master_pass FROM config').get().master_pass).toBe(BCRYPT_PASS);
  });

  test('conserva el resto de la configuración si la fila ya existía sin clave', async () => {
    const { app, native } = buildAuthApp({ withConfig: false });
    native.prepare("INSERT INTO config (id, restaurant_name, currency) VALUES (1, 'X', 'U$S')").run();
    expect((await setup(app)).status).toBe(200);
    expect(native.prepare('SELECT currency FROM config').get().currency).toBe('U$S');
  });

  test('solo desde la PC: un equipo de la red recibe 403', async () => {
    const { app, native } = buildAuthApp({ withConfig: false });
    const res = await request(app).post('/api/auth/setup').set('Host', '192.168.0.10:3000')
      .send({ restaurant: 'Intruso', password: b64('mipassword') });
    expect(res.status).toBe(403);
    expect(native.prepare('SELECT COUNT(*) AS n FROM config').get().n).toBe(0);
  });

  test('valida nombre y largo de la contraseña', async () => {
    const { app } = buildAuthApp({ withConfig: false });
    expect((await setup(app, { restaurant: ' ' })).status).toBe(400);
    expect((await setup(app, { password: b64('corta') })).status).toBe(400);
  });

  test('sin dueño configurado, el login pide configurar primero', async () => {
    const { app, native } = buildAuthApp({ withConfig: false });
    const res = await request(app).post('/api/login/owner').send({ email: 'nuevo@test.com', password: b64('mipassword') });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SETUP_REQUIRED');
    expect(native.prepare('SELECT COUNT(*) AS n FROM config').get().n).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════
//  NADIE ENTRA SIN LA CLAVE
// ═══════════════════════════════════════════════════════════════
describe('Entrada del dueño — sin atajos', () => {
  test('otro email con cualquier clave NO entra ni reemplaza al dueño', async () => {
    const { app, native } = buildAuthApp();
    const res = await request(app).post('/api/login/owner').send({ email: 'intruso@test.com', password: b64('cualquiera') });
    expect(res.status).toBe(401);
    expect(native.prepare('SELECT master_email, master_pass FROM config').get())
      .toEqual({ master_email: 'owner@test.com', master_pass: BCRYPT_PASS });
  });

  test('entra solo con la contraseña', async () => {
    const { app } = buildAuthApp();
    expect((await request(app).post('/api/login/owner').send({ password: b64('testpass') })).status).toBe(200);
  });

  test('una clave con ñ guardada por la versión anterior sigue sirviendo', async () => {
    const { app, native } = buildAuthApp({ withConfig: false });
    const old = Buffer.from('contraseña', 'latin1').toString('utf8'); // así la guardaba la 2.3.3
    native.prepare("INSERT INTO config (id, master_email, master_pass) VALUES (1, 'a@b.com', ?)").run(bcrypt.hashSync(old, 4));
    expect((await request(app).post('/api/login/owner').send({ password: b64('contraseña') })).status).toBe(200);
    expect(bcrypt.compareSync('contraseña', native.prepare('SELECT master_pass FROM config').get().master_pass)).toBe(true);
  });

  test('bloquea después de 10 intentos fallidos aunque cambien X-Forwarded-For', async () => {
    const { app } = buildAuthApp();
    let last;
    for (let i = 0; i < 11; i++) {
      last = await request(app).post('/api/login/owner').set('X-Forwarded-For', `1.2.3.${i}`).send({ password: b64('mala-clave') });
    }
    expect(last.status).toBe(429);
  });
});

describe('Recuperar el acceso', () => {
  const reset = (app, body) => request(app).post('/api/auth/reset-local').send(body);

  test('saber el email no alcanza', async () => {
    const { app, native } = buildAuthApp();
    const res = await reset(app, { email: 'owner@test.com', password: b64('hackeada') });
    expect(res.status).toBe(401);
    expect(native.prepare('SELECT master_pass FROM config').get().master_pass).toBe(BCRYPT_PASS);
  });

  test('con el código cambia la clave, y el código sirve una sola vez', async () => {
    const { app } = buildAuthApp();
    const { body } = await request(app).post('/api/auth/recovery-code').send({ password: b64('testpass') });
    const ok = await reset(app, { recoveryCode: body.recoveryCode.toLowerCase(), password: b64('clavenueva') });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCode).not.toBe(body.recoveryCode);
    expect((await request(app).post('/api/login/owner').send({ password: b64('clavenueva') })).status).toBe(200);
    expect((await reset(app, { recoveryCode: body.recoveryCode, password: b64('otravezno') })).status).toBe(401);
  });

  test('el código nuevo pide la contraseña', async () => {
    const { app } = buildAuthApp();
    expect((await request(app).post('/api/auth/recovery-code').send({ password: b64('nolase') })).status).toBe(401);
  });

  describe('cuentas online de versiones anteriores', () => {
    const realFetch = global.fetch;
    beforeEach(() => { process.env.FIREBASE_API_KEY = 'k'; });
    afterEach(() => { delete process.env.FIREBASE_API_KEY; global.fetch = realFetch; });
    const attempt = (app) => request(app).post('/api/login/owner').send({ password: b64('cambiada-online') });

    test('si la cuenta confirma la clave, actualiza la de la PC', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ localId: 'u1', email: 'owner@test.com' }) });
      const { app, native } = buildAuthApp();
      expect((await attempt(app)).status).toBe(200);
      expect(bcrypt.compareSync('cambiada-online', native.prepare('SELECT master_pass FROM config').get().master_pass)).toBe(true);
    });
    test.each([
      ['la rechaza', () => Promise.resolve({ ok: false, status: 400, json: async () => ({ error: { message: 'INVALID_PASSWORD' } }) })],
      ['no hay internet', () => Promise.reject(new Error('offline'))],
      ['responde 403', () => Promise.resolve({ ok: false, status: 403, json: async () => ({}) })],
    ])('si %s, no entra', async (_n, impl) => {
      global.fetch = jest.fn(impl);
      const { app, native } = buildAuthApp();
      expect((await attempt(app)).status).toBe(401);
      expect(native.prepare('SELECT master_pass FROM config').get().master_pass).toBe(BCRYPT_PASS);
    });
  });
});

// ═══════════════════════════════════════════════════════════════
//  POST /api/login/owner — PC configurada, email coincide (CASO B1)
// ═══════════════════════════════════════════════════════════════
describe('POST /api/login/owner — CASO B1: credenciales locales correctas', () => {

  test('login exitoso con credenciales correctas', async () => {
    const { app } = buildAuthApp({ withConfig: true });

    const res = await request(app)
      .post('/api/login/owner')
      .send({ email: 'owner@test.com', password: b64('testpass') });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe('owner@test.com');
    expect(res.body.user.role).toBe('owner');
  });

  test('guarda sesión local al hacer login', async () => {
    const { app, native } = buildAuthApp({ withConfig: true });

    await request(app)
      .post('/api/login/owner')
      .send({ email: 'owner@test.com', password: b64('testpass') });

    const session = native.prepare('SELECT * FROM local_session WHERE id = 1').get();
    expect(session).toBeDefined();
    expect(session.role).toBe('owner');
  });

  test('migra contraseña legacy (texto plano) a bcrypt al hacer login', async () => {
    const { app, native } = buildAuthApp({ withConfig: false });
    // Insertar config con pass en texto plano (legacy)
    native.prepare(
      `INSERT INTO config (id, master_email, master_pass, restaurant_name) VALUES (1, ?, ?, ?)`
    ).run('owner@test.com', 'testpass', 'Mi Restó');

    await request(app)
      .post('/api/login/owner')
      .send({ email: 'owner@test.com', password: b64('testpass') });

    const config = native.prepare('SELECT master_pass FROM config WHERE id = 1').get();
    expect(config.master_pass.startsWith('$2b$')).toBe(true);
  });

});

// ═══════════════════════════════════════════════════════════════
//  POST /api/login/owner — contraseña incorrecta (CASO B2)
// ═══════════════════════════════════════════════════════════════
describe('POST /api/login/owner — CASO B2: contraseña incorrecta', () => {

  test('sin Firebase disponible devuelve 401', async () => {
    const { app } = buildAuthApp({ withConfig: true });

    const res = await request(app)
      .post('/api/login/owner')
      .send({ email: 'owner@test.com', password: b64('wrongpassword') });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/incorrectos/i);
  });

});

// ═══════════════════════════════════════════════════════════════
//  POST /api/login/staff
// ═══════════════════════════════════════════════════════════════
describe('POST /api/login/staff', () => {

  test('sin body devuelve 400', async () => {
    const { app } = buildAuthApp({ withConfig: true });
    const res = await request(app).post('/api/login/staff').send({});
    expect(res.status).toBe(400);
  });

  test('nombre de restaurante incorrecto devuelve 401', async () => {
    const { app } = buildAuthApp({ withConfig: true, withStaff: true });

    const res = await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Nombre Equivocado', name: 'Carlos', pin: '1234' });

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/local/i);
  });

  test('empleado inexistente devuelve 401', async () => {
    const { app } = buildAuthApp({ withConfig: true, withStaff: true });

    const res = await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Mi Restó', name: 'Fantasma', pin: '1234' });

    expect(res.status).toBe(401);
  });

  test('PIN incorrecto devuelve 401', async () => {
    const { app } = buildAuthApp({ withConfig: true, withStaff: true });

    const res = await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Mi Restó', name: 'Carlos', pin: '9999' });

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/PIN/i);
  });

  test('login staff exitoso con PIN correcto (legacy plano)', async () => {
    const { app } = buildAuthApp({ withConfig: true, withStaff: true });

    const res = await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Mi Restó', name: 'Carlos', pin: '1234' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.name).toBe('Carlos');
    expect(res.body.user.role).toBe('waiter');
    expect(res.body.user.isClient).toBe(true);
  });

  test('login staff con PIN bcrypt hasheado funciona', async () => {
    const { app, native } = buildAuthApp({ withConfig: true });
    // Insertar empleado con PIN ya hasheado
    native.prepare(
      `INSERT INTO employees (name, role, pin, active) VALUES (?, ?, ?, 1)`
    ).run('Ana', 'cashier', bcrypt.hashSync('5678', 10));

    const res = await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Mi Restó', name: 'Ana', pin: '5678' });

    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Ana');
  });

  test('login exitoso guarda sesión con is_client=1', async () => {
    const { app, native } = buildAuthApp({ withConfig: true, withStaff: true });

    await request(app)
      .post('/api/login/staff')
      .send({ restaurant: 'Mi Restó', name: 'Carlos', pin: '1234' });

    const session = native.prepare('SELECT is_client FROM local_session WHERE id = 1').get();
    expect(session.is_client).toBe(1);
  });

});

// ═══════════════════════════════════════════════════════════════
//  POST /api/auth/logout
// ═══════════════════════════════════════════════════════════════
describe('POST /api/auth/logout', () => {

  test('limpia la sesión y devuelve success true', async () => {
    const { app, native } = buildAuthApp({ withSession: true });

    const before = native.prepare('SELECT * FROM local_session WHERE id = 1').get();
    expect(before).toBeDefined();

    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const after = native.prepare('SELECT * FROM local_session WHERE id = 1').get();
    expect(after).toBeUndefined();
  });

});

// ═══════════════════════════════════════════════════════════════
//  POST /api/auth/change-password
// ═══════════════════════════════════════════════════════════════
describe('POST /api/auth/change-password', () => {

  test('sin body devuelve 400', async () => {
    const { app } = buildAuthApp();
    const res = await request(app).post('/api/auth/change-password').send({});
    expect(res.status).toBe(400);
  });

  test('contraseña actual incorrecta devuelve 401', async () => {
    const { app } = buildAuthApp();

    const res = await request(app)
      .post('/api/auth/change-password')
      .send({ currentPassword: 'wrong', newPassword: 'nuevapass' });

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/incorrecta/i);
  });

  test('cambia la contraseña correctamente', async () => {
    const { app, native } = buildAuthApp();

    const res = await request(app)
      .post('/api/auth/change-password')
      .send({ currentPassword: 'testpass', newPassword: 'nuevapass123' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    // Verificar que la nueva contraseña quedó guardada
    const config = native.prepare('SELECT master_pass FROM config WHERE id = 1').get();
    expect(bcrypt.compareSync('nuevapass123', config.master_pass)).toBe(true);
  });

  test('devuelve 404 si no existe configuración', async () => {
    const { app } = buildAuthApp({ withConfig: false });

    const res = await request(app)
      .post('/api/auth/change-password')
      .send({ currentPassword: 'testpass', newPassword: 'nueva' });

    expect(res.status).toBe(404);
  });

});
