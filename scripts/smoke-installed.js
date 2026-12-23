'use strict';
// Prueba de humo contra la app INSTALADA y abierta, con una base vacía:
// hace lo que haría un dueño el primer día. Uso: node scripts/smoke-installed.js
const net = require('net');
const BASE = 'http://localhost:3000';
const b64 = (s) => Buffer.from(s).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, name, extra = '') => {
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name} ${extra}`);
  if (!ok) throw new Error(name);
};
const call = async (url, body) => {
  const res = await fetch(BASE + url, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};

async function main() {
  let status;
  for (let i = 0; i < 60 && !status; i++) {
    status = await call('/api/auth/setup-status').catch(() => null);
    if (!status) await sleep(1000);
  }
  check(status && status.data.needsSetup === true, 'la app abre y pide la primera configuración');

  const setup = await call('/api/auth/setup', { restaurant: 'Prueba', password: b64('contraseña1') });
  check(setup.status === 200 && /-/.test(setup.data.recoveryCode), 'crea la contraseña sin cuenta');
  check((await call('/api/system/load-sample-data', {})).status === 200, 'carga datos de ejemplo');
  for (const u of ['menu', 'inventory', 'employees', 'orders', 'tables', 'customers', 'zones', 'categories']) {
    const r = await call(`/api/${u}`);
    check(r.status === 200 && Array.isArray(r.data), `lee ${u}`, `(${r.data.length})`);
  }

  const papers = [];
  const printer = net.createServer((s) => {
    const parts = [];
    s.on('data', (d) => parts.push(d)).on('end', () => papers.push(Buffer.concat(parts).toString('latin1')));
  });
  await new Promise((r) => printer.listen(9100, '127.0.0.1', r));
  const net1 = { enabled: true, type: 'network', ip: '127.0.0.1', port: 9100 };
  check((await call('/api/printer-config', { config: { cocina: net1, bar: net1 } })).status === 200, 'configura impresoras de red');

  const [dish] = (await call('/api/menu')).data;
  const item = { id: dish.id, itemType: 'menu', name: dish.name, price: dish.price, qty: 2 };
  const [table] = (await call('/api/tables')).data;
  const order = await call('/api/orders/finalize', {
    type: 'dine-in', tableId: table.id, tableNumber: table.numero, status: 'pending', waiterName: 'Ana',
    items: [{ ...item, area: 'cocina', note: 'sin sal' }, { ...item, area: 'bar' }],
  });
  check(order.status === 200, 'toma un pedido');
  for (let i = 0; i < 20 && papers.length < 2; i++) await sleep(300);
  check(papers.length === 2 && papers[0].includes('COCINA') && papers[1].includes('BAR'), 'imprime una comanda por área');
  printer.close();

  for (const a of ['cocina', 'bar']) {
    check((await call(`/${a}`)).status === 200, `abre la pantalla de ${a}`);
    check((await call(`/api/comandas/area/${a}`)).data.orders.length === 1, `el pedido llega a ${a}`);
  }
  check((await call('/api/orders/update-bulk-items', { orderId: order.data.id, area: 'cocina', status: 'ready' })).status === 200, 'marca listo');
  check((await call('/api/orders/pay', { id: order.data.id, method: 'cash' })).status === 200, 'cobra');

  const { agents } = (await call('/api/agents')).data;
  check(agents.length === 5, 'hay cinco agentes');
  for (const a of agents) check((await call(`/api/agents/${a.name}`)).status === 200, `agente ${a.name}`);

  const printers = await call('/api/comandas/impresoras');
  check(printers.data.available === true, 've las impresoras de Windows', `(${printers.data.printers.map((p) => p.name).join(', ')})`);
  check((await call('/api/system/backup', {})).status === 200, 'hace copia de seguridad');
  for (const f of ['vendor/fonts.css', 'vendor/fonts/material-symbols-rounded.woff2', 'vendor/chart.umd.min.js', 'sounds/new-order.mp3']) {
    check((await call(`/${f}`)).status === 200, `incluye ${f}`);
  }

  await call('/api/auth/logout', {});
  check((await call('/api/orders')).status === 401, 'al salir se cierra la sesión');
  check((await call('/api/login/owner', { email: 'intruso@x.com', password: b64('cualquiera') })).status === 401, 'un intruso no entra');
  check((await call('/api/login/owner', { password: b64('contraseña1') })).status === 200, 'el dueño vuelve a entrar');
  console.log('\nTODO BIEN');
}
main().catch((err) => { console.error(`\n${err.message}`); process.exit(1); });
