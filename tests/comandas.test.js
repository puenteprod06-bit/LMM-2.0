'use strict';

const net = require('net');
const request = require('supertest');
const express = require('express');
const { buildTestApp } = require('./helpers/testApp');
const ordersRoutes = require('../routes/orders');
const comandasRoutes = require('../routes/comandas');
const { createComandas, diffItems } = require('../services/comandas');
const { buildEscpos, encode } = require('../services/escpos-ticket');

const open = [];
afterEach(() => open.splice(0).forEach((c) => c.stop()));

function setup(config = {}, extra = {}) {
  const t = buildTestApp();
  const n = t.db._native;
  n.prepare("INSERT INTO menu_items (id, name, price, area) VALUES (1, 'Milanesa', 100, 'cocina'), (2, 'Fernet', 50, 'bar')").run();
  n.prepare("INSERT INTO tables (id, name, numero, status) VALUES (5, 'M', 12, 'free')").run();
  const events = [];
  const sent = [];
  const printers = { cocina: { type: 'network', ip: 'cocina' }, bar: { type: 'network', ip: 'bar' }, ...config };
  const comandas = createComandas({
    db: t.db, getConfig: () => printers, notify: (e, p) => events.push([e, p]),
    transportTcp: async (buffer, cfg) => { sent.push({ to: cfg.ip, text: buffer.toString('latin1') }); }, ...extra,
  });
  open.push(comandas);
  const notifyChange = (e, p) => events.push([e, p]);
  const app = express();
  app.use(express.json());
  app.use('/api/orders', ordersRoutes(t.db, { ...t.ctx, notifyChange, comandas }));
  app.use('/api/comandas', comandasRoutes(t.db, { ...t.ctx, comandas }));
  const post = (url, body) => request(app).post(url).send(body);
  const mila = { id: 1, itemType: 'menu', name: 'Milanesa', price: 100, qty: 2, area: 'cocina', note: 'sin sal' };
  const fernet = { id: 2, itemType: 'menu', name: 'Fernet', price: 50, qty: 1, area: 'bar' };
  const order = (items = [mila, fernet], more = {}) => post('/api/orders/finalize', { items, type: 'dine-in', tableId: 5, status: 'pending', waiterName: 'Ana', ...more });
  const jobs = () => n.prepare('SELECT * FROM print_jobs ORDER BY id').all().map((j) => ({ ...j, payload: JSON.parse(j.payload) }));
  const area = async (a) => (await request(app).get(`/api/comandas/area/${a}`)).body.orders;
  return { n, app, post, order, jobs, events, sent, comandas, area, mila, fernet, printers };
}

describe('Cada área recibe lo suyo', () => {
  test('cocina y bar imprimen en su propia impresora, una sola vez', async () => {
    const { order, comandas, sent, jobs } = setup();
    await order();
    await comandas.kick();
    expect(sent.map((s) => s.to)).toEqual(['cocina', 'bar']);
    expect(sent[0].text).toContain('2 x Milanesa');
    expect(sent[0].text).toContain('sin sal');
    expect(sent[0].text).toContain('MESA 12');
    expect(sent[0].text).not.toContain('Fernet');
    expect(sent[1].text).toContain('1 x Fernet');
    await comandas.kick();
    expect(sent).toHaveLength(2);
    expect(jobs().every((j) => j.status === 'done')).toBe(true);
  });

  test('las pantallas muestran solo su parte', async () => {
    const { order, area } = setup();
    await order();
    expect((await area('cocina'))[0]).toMatchObject({ mesa: 12, items: [{ name: 'Milanesa', qty: 2, note: 'sin sal' }] });
    expect((await area('bar'))[0].items.map((i) => i.name)).toEqual(['Fernet']);
  });

  test('lo agregado a una mesa abierta sale como AGREGADO y sin repetir lo anterior', async () => {
    const { order, comandas, sent, fernet } = setup();
    await order();
    await comandas.kick();
    await order([{ ...fernet, qty: 3 }]);
    await comandas.kick();
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ to: 'bar' });
    expect(sent[2].text).toContain('AGREGADO');
    expect(sent[2].text).toContain('3 x Fernet');
  });

  test('un pedido para llevar cobrado por adelantado igual llega a la cocina', async () => {
    const { order, post, area, mila } = setup();
    const { body } = await order([mila], { type: 'takeaway', tableId: 1 });
    await post('/api/orders/pay', { id: body.id, method: 'cash' });
    const [o] = await area('cocina');
    expect(o.id).toBe(body.id);
    await post('/api/orders/update-item-status', { itemId: o.items[0].id, status: 'ready' });
    expect(await area('cocina')).toEqual([]);
  });
});

describe('Cambios y cancelaciones', () => {
  test('al editar sale solo la diferencia y no se pierde lo que ya estaba listo', async () => {
    const { order, post, comandas, sent, area, mila, fernet } = setup();
    const { body } = await order();
    await comandas.kick();
    const [o] = await area('cocina');
    await post('/api/orders/update-item-status', { itemId: o.items[0].id, status: 'ready' });
    await post('/api/orders/modify-items', { orderId: body.id, items: [mila, { ...fernet, name: 'Fernet', qty: 2 }] });
    await comandas.kick();
    expect(sent).toHaveLength(3);
    expect(sent[2].text).toContain('1 x Fernet');
    expect((await area('cocina'))[0].items[0].status).toBe('ready');
  });

  test('sacar un plato avisa que NO VA', async () => {
    const { order, post, comandas, sent, fernet } = setup();
    const { body } = await order();
    await comandas.kick();
    await post('/api/orders/modify-items', { orderId: body.id, items: [fernet] });
    await comandas.kick();
    expect(sent[2]).toMatchObject({ to: 'cocina' });
    expect(sent[2].text).toContain('NO VA: 2 x');
  });

  test('cambiar solo el descuento no imprime nada', async () => {
    const { order, post, jobs, mila, fernet } = setup();
    const { body } = await order();
    await post('/api/orders/modify-items', { orderId: body.id, items: [mila, fernet], discount: 10 });
    expect(jobs()).toHaveLength(2);
  });

  test('cancelar el pedido avisa a las áreas que lo tenían', async () => {
    const { order, post, jobs } = setup();
    const { body } = await order();
    await post('/api/orders/update-status', { id: body.id, status: 'cancelled' });
    expect(jobs().slice(2).map((j) => [j.area, j.kind])).toEqual([['cocina', 'anulado'], ['bar', 'anulado']]);
  });
});

describe('Si algo falla', () => {
  test('una impresora apagada no traba a la otra ni a la venta, avisa y se reintenta', async () => {
    let off = true;
    const sent = [];
    const { order, comandas, jobs, events } = setup({}, {
      transportTcp: async (_b, cfg) => { if (cfg.ip === 'cocina' && off) throw new Error('apagada'); sent.push(cfg.ip); },
    });
    expect((await order()).status).toBe(200);
    await comandas.kick();
    expect(sent).toEqual(['bar']);
    expect(jobs()[0]).toMatchObject({ status: 'pending', attempts: 1, error: 'apagada' });
    expect(events.find(([e]) => e === 'comanda:alerta')[1]).toMatchObject({ tipo: 'impresora', area: 'cocina' });
    off = false;
    comandas.retry();
    await comandas.kick();
    expect(sent).toEqual(['bar', 'cocina']);
  });

  test('lo que quedó sin imprimir sale al volver a abrir la app', async () => {
    const { n, order, comandas } = setup({}, { transportTcp: async () => { throw new Error('corte'); } });
    await order();
    await comandas.kick();
    comandas.stop();
    n.prepare('UPDATE print_jobs SET next_at = 0').run();
    const sent = [];
    const again = createComandas({ db: n, getConfig: () => ({ cocina: { type: 'network', ip: 'a' }, bar: { type: 'network', ip: 'b' } }), transportTcp: async (_b, c) => sent.push(c.ip) });
    open.push(again);
    await again.kick();
    expect(sent).toEqual(['a', 'b']);
  });

  test('una comanda de hace horas no sale sola', async () => {
    const { n, order, comandas, sent, jobs } = setup();
    await order();
    comandas.stop();
    n.prepare("UPDATE print_jobs SET status = 'pending', created_at = created_at - 3 * 3600000").run();
    sent.length = 0;
    const again = createComandas({ db: n, getConfig: () => ({}), transportTcp: async () => sent.push(1) });
    open.push(again);
    await again.kick();
    expect(sent).toEqual([]);
    expect(jobs().every((j) => j.status === 'expired')).toBe(true);
  });

  test('sin USB pasa a la ventana de la PC con un identificador propio', async () => {
    const { order, comandas, events } = setup({ cocina: { type: 'usb' }, bar: { enabled: false } });
    await order();
    await comandas.kick();
    const tickets = events.filter(([e]) => e === 'print:ticket').map(([, p]) => p);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].jobId).toEqual(expect.any(Number));
  });
});

test('avisa al salón cuando un área termina, y cuando está todo', async () => {
  const { order, post, events } = setup();
  const { body } = await order();
  const ready = () => events.filter(([e]) => e === 'pedido_listo').map(([, p]) => p);
  await post('/api/orders/update-bulk-items', { orderId: body.id, area: 'bar', status: 'ready' });
  expect(ready()).toEqual([expect.objectContaining({ mesaId: 12, allReady: false, items: [{ name: 'Fernet', qty: 1, area: 'bar' }] })]);
  await post('/api/orders/update-bulk-items', { orderId: body.id, area: 'cocina', status: 'ready' });
  expect(ready()[1].allReady).toBe(true);
});

test('una pantalla conectada figura en el estado', async () => {
  const { app, comandas } = setup();
  comandas.screenOn('bar', 's1');
  const { body } = await request(app).get('/api/comandas/estado');
  expect(body.areas.map((a) => [a.area, a.screens])).toEqual([['cocina', 0], ['bar', 1]]);
  comandas.screenOff('s1');
  expect(comandas.status()[1].screens).toBe(0);
});

test('impresora de red real: llegan todos los bytes por TCP', async () => {
  const chunks = [];
  const server = net.createServer((s) => s.on('data', (d) => chunks.push(d)));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { sendTcp } = require('../services/comandas');
    const ticket = buildEscpos({ orderId: 1, area: 'cocina', kind: 'nueva', table: 3, items: [{ qty: 1, name: 'Ñoquis' }] });
    await sendTcp(ticket, { ip: '127.0.0.1', port: server.address().port });
    await new Promise((r) => setTimeout(r, 50));
    expect(Buffer.concat(chunks).equals(ticket)).toBe(true);
  } finally { server.close(); }
  await expect(require('../services/comandas').sendTcp(Buffer.from('x'), { ip: '127.0.0.1', port: 1 })).rejects.toThrow(/No se pudo conectar/);
});

test('ñ y acentos salen en CP858; lo que la impresora no tiene se omite', () => {
  expect(encode('Ñoquis áé🍕').toString('hex')).toBe('a56f7175697320a082');
});

test('la diferencia compara nombre, nota y área', () => {
  expect(diffItems([{ name: 'A', qty: 2 }], [{ name: 'A', qty: 2, note: 'x' }])).toEqual([
    { name: 'A', note: '', area: 'cocina', qty: 2, action: 'quitar' },
    { name: 'A', note: 'x', area: 'cocina', qty: 2, action: 'agregar' },
  ]);
});
