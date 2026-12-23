'use strict';
// Comprueba que actualizar encima de una versión anterior conserva los datos.
//   node scripts/smoke-upgrade.js antes     (con la 2.3.3 abierta)
//   node scripts/smoke-upgrade.js despues   (con la nueva abierta)
const fs = require('fs');
const path = require('path');
// Contraseña 'clave-vieja' guardada como lo hacía la 2.3.3.
const OLD_HASH = '$2b$10$fjqla5zu5QK8OTYA.SJJJOltHqF8AH9KIv5S8aBuze2.Y1ygWZtMS';
const BASE = 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, name, extra = '') => {
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name} ${extra}`);
  if (!ok) throw new Error(name);
};
const call = async (url, body) => {
  const res = await fetch(BASE + url, body === undefined ? { signal: AbortSignal.timeout(20000) } : {
    signal: AbortSignal.timeout(20000),
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
async function waitFor(url) {
  for (let i = 0; i < 60; i++) {
    const r = await call(url).catch(() => null);
    if (r) return r;
    await sleep(1000);
  }
  throw new Error('la app no abrió');
}

const steps = {
  async antes() {
    await waitFor('/api/auth/session');
    // Con internet, la 2.3.3 deja colgada la entrada de un email que no está
    // registrado: los datos se cargan directo en la base que ella creó.
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.APPDATA, 'la-mente-maestra', 'database.sqlite'));
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare("INSERT OR REPLACE INTO config (id, restaurant_name, master_email, master_pass, currency) VALUES (1, 'Local viejo', 'dueno@prueba.com', ?, '$')").run(OLD_HASH);
    db.prepare("INSERT INTO menu_items (name, price, area, available) VALUES ('Plato viejo', 1500, 'cocina', 1)").run();
    db.prepare("INSERT INTO employees (name, role, pin, active) VALUES ('Leo', 'waiter', '1111', 1)").run();
    db.prepare("INSERT INTO orders (total, type, status, createdAt) VALUES (1500, 'takeaway', 'delivered', ?)").run(Date.now());
    db.close();
    check((await call('/api/config')).data.restaurant_name === 'Local viejo', 'la versión anterior tiene dueño, menú, empleado y ventas');
  },
  async despues() {
    const status = await waitFor('/api/auth/setup-status');
    check(status.data.needsSetup === false, 'reconoce al dueño que ya existía');
    check((await call('/api/login/owner', { password: Buffer.from('otra').toString('base64') })).status !== 200, 'no acepta otra contraseña');
    check((await call('/api/login/owner', { password: Buffer.from('clave-vieja').toString('base64') })).status === 200, 'entra con su contraseña de siempre');
    const menu = (await call('/api/menu')).data;
    check(Array.isArray(menu) && menu.some((m) => m.name === 'Plato viejo'), 'conserva el menú');
    check((await call('/api/employees')).data.some((e) => e.name === 'Leo'), 'conserva los empleados');
    const order = await call('/api/orders/finalize', {
      type: 'takeaway', tableId: 1, status: 'pending',
      items: [{ id: menu[0].id, itemType: 'menu', name: menu[0].name, price: menu[0].price, qty: 1, area: 'cocina' }],
    });
    check(order.status === 200, 'toma pedidos');
    const backups = path.join(process.env.APPDATA, 'la-mente-maestra', 'backups');
    check(fs.readdirSync(backups).some((f) => f.startsWith('antes-de-actualizar')), 'guardó una copia antes de actualizar');
    check((await call('/api/orders')).data.length === 2, 'conserva las ventas');
  },
};
steps[process.argv[2]]().then(() => console.log('\nTODO BIEN')).catch((err) => { console.error(`\n${err.message}`); process.exit(1); });
