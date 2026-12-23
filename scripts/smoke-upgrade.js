'use strict';
// Comprueba que actualizar encima de una versión anterior conserva los datos.
//   node scripts/smoke-upgrade.js antes     (con la 2.3.3 abierta)
//   node scripts/smoke-upgrade.js despues   (con la nueva abierta)
const fs = require('fs');
const path = require('path');
const BASE = 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, name, extra = '') => {
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name} ${extra}`);
  if (!ok) throw new Error(name);
};
const call = async (url, body) => {
  const res = await fetch(BASE + url, body === undefined ? {} : {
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
    // Una PC sin dueño: la 2.3.3 lo creaba al entrar por primera vez.
    const login = await call('/api/login/owner', { email: 'dueno@prueba.com', password: Buffer.from('clave-vieja').toString('base64') });
    check(login.status === 200, 'la versión anterior tiene dueño', String(login.status));
    check((await call('/api/menu/save', { name: 'Plato viejo', price: 1500, area: 'cocina', catId: 1 })).status === 200, 'y un plato cargado');
    check((await call('/api/employees/save', { name: 'Leo', role: 'waiter', pin: '1111', active: 1 })).status === 200, 'y un empleado');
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
    check(fs.existsSync(path.join(process.env.APPDATA, 'la-mente-maestra', 'database.sqlite')), 'usa la misma base');
  },
};
steps[process.argv[2]]().then(() => console.log('\nTODO BIEN')).catch((err) => { console.error(`\n${err.message}`); process.exit(1); });
