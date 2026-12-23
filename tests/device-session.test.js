'use strict';
// Cada dispositivo tiene su propia sesión: ver middleware/session.js

const request = require('supertest');
const express = require('express');
const bcrypt = require('bcrypt');
const { buildTestApp } = require('./helpers/testApp');
const { registerAuthRoutes } = require('../auth');
const { sameOriginWrites } = require('../middleware/session');

const LAN = '192.168.0.10:3000';
const b64 = (s) => Buffer.from(s).toString('base64');

function setup() {
  const t = buildTestApp({ withOwnerSession: false });
  const n = t.db._native;
  n.prepare("UPDATE config SET restaurant_name = 'Resto'").run();
  n.prepare("INSERT INTO employees (name, role, pin, active) VALUES ('Carlos', 'waiter', ?, 1)").run(bcrypt.hashSync('1234', 4));
  const root = express();
  root.use(sameOriginWrites);
  root.use(express.json());
  registerAuthRoutes(root, () => {}, {
    db: t.db,
    getLocalSession: async () => n.prepare('SELECT * FROM local_session WHERE id = 1').get() || null,
    saveLocalSession: (u) => n.prepare('INSERT OR REPLACE INTO local_session (id, role, name, is_client) VALUES (1, ?, ?, ?)').run(u.role, u.name, u.isClient ? 1 : 0),
    clearLocalSession: () => n.prepare('DELETE FROM local_session').run(),
  });
  root.use(t.app);
  const lan = (method, url, cookie) => {
    const r = request(root)[method](url).set('Host', LAN);
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const pc = (method, url) => request(root)[method](url);
  const cookieOf = (res) => res.headers['set-cookie'][0].split(';')[0];
  return { n, lan, pc, cookieOf, root };
}

test('el celular del mozo no toca la sesión del dueño en la PC', async () => {
  const { lan, pc, cookieOf } = setup();
  expect((await pc('post', '/api/login/owner').send({ password: b64('testpass123') })).status).toBe(200);
  const login = await lan('post', '/api/login/staff').send({ name: 'carlos', pin: '1234' });
  expect(login.status).toBe(200);
  expect(login.headers['set-cookie'][0]).toMatch(/HttpOnly.*SameSite=Lax/i);
  const cookie = cookieOf(login);

  expect((await pc('get', '/api/auth/session')).body.user.role).toBe('owner');
  expect((await lan('get', '/api/auth/session', cookie)).body.user).toMatchObject({ role: 'waiter', name: 'Carlos' });
  expect((await lan('get', '/api/orders', cookie)).status).toBe(200);
  expect((await lan('get', '/api/agents', cookie)).status).toBe(403);
});

test('estar en la red no da acceso, aunque el dueño esté adentro en la PC', async () => {
  const { lan, pc } = setup();
  await pc('post', '/api/login/owner').send({ password: b64('testpass123') });
  for (const url of ['/api/orders', '/api/customers', '/api/employees', '/api/system/export', '/api/menu']) {
    expect((await lan('get', url)).status).toBe(401);
  }
  expect(Object.keys((await lan('get', '/api/config')).body).sort()).toEqual(['currency', 'logo', 'restaurant_name']);
});

test('una cabecera falsa no hace pasar a un equipo de la red por la PC', async () => {
  const { pc } = setup();
  await pc('post', '/api/login/owner').send({ password: b64('testpass123') });
  expect((await pc('get', '/api/orders').set('X-Forwarded-For', '127.0.0.1')).status).toBe(401);
  expect((await pc('get', '/api/orders').set('Host', 'web-maliciosa.com')).status).toBe(401);
});

test('la sesión se corta al desactivar al empleado, cambiar su PIN o alterar la cookie', async () => {
  const { n, lan, cookieOf } = setup();
  const cookie = cookieOf(await lan('post', '/api/login/staff').send({ name: 'Carlos', pin: '1234' }));
  expect((await lan('get', '/api/orders', cookie)).status).toBe(200);
  const [name, token] = cookie.split('=');
  const [payload, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), k: 'owner' })).toString('base64url');
  expect((await lan('get', '/api/orders', `${name}=${forged}.${sig}`)).status).toBe(401);

  n.prepare('UPDATE employees SET active = 0').run();
  expect((await lan('get', '/api/orders', cookie)).status).toBe(401);
  n.prepare('UPDATE employees SET active = 1, pin = ?').run(bcrypt.hashSync('9999', 4));
  expect((await lan('get', '/api/orders', cookie)).status).toBe(401);
});

test('al cambiar la clave del dueño se cierran sus otras sesiones', async () => {
  const { lan, pc, cookieOf } = setup();
  const cookie = cookieOf(await lan('post', '/api/login/owner').send({ password: b64('testpass123') }));
  expect((await lan('get', '/api/agents', cookie)).status).toBe(200);
  await pc('post', '/api/auth/change-password').send({ currentPassword: 'testpass123', newPassword: 'otraclave' });
  expect((await lan('get', '/api/agents', cookie)).status).toBe(401);
});

test('cerrar sesión en la PC la cierra en el servidor', async () => {
  const { pc } = setup();
  await pc('post', '/api/login/owner').send({ password: b64('testpass123') });
  await pc('post', '/api/auth/logout');
  expect((await pc('get', '/api/orders')).status).toBe(401);
});

test('otra web no puede escribir en la app', async () => {
  const { pc } = setup();
  const res = await pc('post', '/api/auth/logout').set('Origin', 'https://otra-web.com');
  expect(res.status).toBe(403);
});
