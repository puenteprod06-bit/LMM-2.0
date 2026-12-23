'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { buildTestApp } = require('./helpers/testApp');
const agents = require('../services/agents');

const NOW = new Date(2026, 11, 23, 12, 0); // miércoles 23/12/2026
const files = [];

/** Base en archivo con ventas de prueba. sales: [{ back, hour, name, qty, price, type }] */
function makeDb({ sales = [], setup = () => {} } = {}) {
  const dbFile = path.join(os.tmpdir(), `lmm-agents-${process.pid}-${files.length}.sqlite`);
  files.push(dbFile);
  const { db } = buildTestApp({ dbFile });
  const n = db._native;
  const dish = n.prepare('INSERT INTO menu_items (name, price, area) VALUES (?, ?, ?)');
  const ids = {};
  for (const [name, price] of [['Milanesa', 10000], ['Ensalada', 6000]]) ids[name] = Number(dish.run(name, price, 'cocina').lastInsertRowid);
  const order = n.prepare('INSERT INTO orders (status, type, createdAt, total) VALUES (?, ?, ?, 0)');
  const item = n.prepare("INSERT INTO order_items (order_id, name, qty, price, itemType, menuItemId) VALUES (?, ?, ?, ?, 'menu', ?)");
  n.transaction(() => {
    for (const s of sales) {
      const at = new Date(2026, 11, 23 - s.back, s.hour ?? 21, 30).getTime();
      const id = order.run(s.status || 'delivered', s.type || 'dine-in', at).lastInsertRowid;
      item.run(id, s.name || 'Milanesa', s.qty, s.price ?? 10000, ids[s.name || 'Milanesa']);
    }
    setup(n, ids);
  })();
  n.close();
  return dbFile;
}
const every = (fn) => Array.from({ length: 28 }, (_, i) => i + 1).map(fn).filter(Boolean);
const run = (name, dbPath, options) => agents.runAgent(name, { dbPath, now: NOW, ...options });
const byDay = (r) => Object.fromEntries(r.hallazgos.filter((h) => h.tipo === 'proyeccion').map((h) => [h.dia.split(' ')[0], h.estimado]));
const weekday = (back) => new Date(2026, 11, 23 - back).getDay();

afterAll(() => files.forEach((f) => ['', '-wal', '-shm'].forEach((x) => fs.rmSync(f + x, { force: true }))));

describe('Agente de demanda', () => {
  test('las ventas del sábado se pronostican para el sábado, no para otro día', async () => {
    const r = await run('demanda', makeDb({ sales: [{ back: 27, qty: 0 }, ...every((b) => weekday(b) === 6 && { back: b, qty: 100 })] }));
    const days = byDay(r);
    expect(days['sábado']).toBe(100);
    expect(Object.entries(days).filter(([d]) => d !== 'sábado').every(([, v]) => v === 0)).toBe(true);
  });

  test('lo vendido después de medianoche cuenta para la noche anterior', async () => {
    // 1:30 del domingo → sábado a la noche
    const r = await run('demanda', makeDb({ sales: [{ back: 27, qty: 0 }, ...every((b) => weekday(b) === 0 && { back: b, hour: 1, qty: 50 })] }));
    expect(byDay(r)).toMatchObject({ 'sábado': 50, domingo: 0 });
  });

  test('las ventas de las 21 h no pasan al día siguiente', async () => {
    const r = await run('demanda', makeDb({ sales: [{ back: 27, qty: 0 }, ...every((b) => weekday(b) === 5 && { back: b, hour: 22, qty: 30 })] }));
    expect(byDay(r)).toMatchObject({ viernes: 30, 'sábado': 0 });
  });

  test('las semanas recientes pesan más', async () => {
    const r = await run('demanda', makeDb({ sales: every((b) => ({ back: b, qty: b <= 7 ? 100 : 20 })) }));
    expect(byDay(r).lunes).toBe(52); // (100·4 + 20·3 + 20·2 + 20·1) / 10
  });

  test('con pocos días avisa en vez de inventar un número', async () => {
    const r = await run('demanda', makeDb({ sales: [1, 2, 3].map((back) => ({ back, qty: 10 })) }));
    expect(r.hallazgos).toEqual([]);
    expect(r.resumen).toContain('3 días');
  });

  test('no cuenta pedidos sin cobrar ni el día en curso', async () => {
    const r = await run('demanda', makeDb({ sales: [...every((b) => ({ back: b, qty: 10 })), { back: 0, hour: 11, qty: 999 }, { back: 1, qty: 999, status: 'pending' }] }));
    expect(Object.values(byDay(r)).every((v) => v === 10)).toBe(true);
  });
});

describe('Agente de costos', () => {
  const recipe = (n, dish, name, cost, qty) => {
    const inv = n.prepare('INSERT INTO inventory (name, unit, cost, stock) VALUES (?, ?, ?, 5)').run(name, 'kg', cost).lastInsertRowid;
    n.prepare('INSERT INTO menu_ingredients (menu_item_id, inv_id, qty) VALUES (?, ?, ?)').run(dish, inv, qty);
  };
  test('calcula margen y precio sugerido', async () => {
    const r = await run('costo_por_plato', makeDb({ setup: (n, ids) => recipe(n, ids.Milanesa, 'Carne', 18000, 0.3) }));
    expect(r.hallazgos[0]).toMatchObject({ tipo: 'alerta', costo_total: 5400 });
    expect(r.hallazgos[0].detalle).toContain('46%');
    expect(r.hallazgos[0].detalle).toContain('$12.000');
  });
  test('si falta el costo de un insumo lo dice, no lo toma como gratis', async () => {
    const r = await run('costo_por_plato', makeDb({ setup: (n, ids) => recipe(n, ids.Milanesa, 'Carne', 0, 0.3) }));
    expect(r.hallazgos[0].detalle).toContain('falta el costo de Carne');
  });
});

describe('Agente de compras', () => {
  test('avisa antes de quedar bajo el mínimo y redondea unidades', async () => {
    const r = await run('pedido_sugerido', makeDb({
      sales: every((b) => ({ back: b, qty: 10 })), // 70 por semana
      setup: (n, ids) => {
        const id = n.prepare("INSERT INTO inventory (name, unit, cost, stock, minStock) VALUES ('Pan', 'unidad', 100, 50, 10)").run().lastInsertRowid;
        n.prepare('INSERT INTO menu_ingredients (menu_item_id, inv_id, qty) VALUES (?, ?, 1.01)').run(ids.Milanesa, id);
      },
    }));
    const [pan] = r.hallazgos[0].items;
    expect(pan).toMatchObject({ insumo: 'Pan', cantidad: 31, stock_actual: 50 }); // 10 + 70,7 − 50 → 31
  });
  test('si alcanza, no pide nada', async () => {
    const r = await run('pedido_sugerido', makeDb({ setup: (n) => n.prepare("INSERT INTO inventory (name, unit, stock, minStock) VALUES ('Sal', 'kg', 9, 1)").run() }));
    expect(r.hallazgos).toEqual([]);
  });
});

test('turnos: todos tienen al menos un día libre y el día fuerte lleva más gente', async () => {
  const r = await run('turnos', makeDb({
    sales: every((b) => ({ back: b, qty: weekday(b) === 6 ? 100 : 30 })),
    setup: (n) => ['Ana', 'Beto', 'Caro', 'Dani'].forEach((x) => n.prepare("INSERT INTO employees (name, role, pin, active) VALUES (?, 'waiter', 'x', 1)").run(x)),
  }));
  const plan = r.hallazgos.filter((h) => h.tipo === 'turno');
  const count = (text, name) => plan.filter((h) => h.detalle.includes(name)).length;
  for (const name of ['Ana', 'Beto', 'Caro', 'Dani']) expect(count(plan, name)).toBeLessThanOrEqual(6);
  const size = (d) => plan.find((h) => h.dia.startsWith(d)).detalle.split('(salón)').length - 1;
  expect(size('sábado')).toBe(4);
  expect(size('lunes')).toBeLessThan(4);
});

test('delivery: usa la comisión real y marca lo que se vende a pérdida', async () => {
  const file = makeDb({
    sales: [{ back: 2, qty: 2, type: 'delivery' }],
    setup: (n, ids) => {
      const id = n.prepare("INSERT INTO inventory (name, unit, cost, stock) VALUES ('Carne', 'kg', 20000, 5)").run().lastInsertRowid;
      n.prepare('INSERT INTO menu_ingredients (menu_item_id, inv_id, qty) VALUES (?, ?, 0.4)').run(ids.Milanesa, id);
    },
  });
  const real = await run('comisiones_delivery', file, { comision: '25' });
  expect(real.hallazgos.find((h) => h.tipo === 'alerta').detalle).toContain('perdés $500');
  const assumed = await run('comisiones_delivery', file);
  expect(assumed.resumen).toContain('estimado');
});

describe('Servicio y API', () => {
  test('ningún agente puede escribir en la base', async () => {
    const file = makeDb({ sales: every((b) => ({ back: b, qty: 5 })) });
    const before = fs.readFileSync(file);
    for (const a of agents.listAgents()) expect(await run(a.name, file)).toMatchObject({ agente: a.name, hallazgos: expect.any(Array) });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
  test('son los cinco agentes gratuitos', () => {
    expect(agents.listAgents().map((a) => a.name)).toEqual(['pedido_sugerido', 'costo_por_plato', 'demanda', 'turnos', 'comisiones_delivery']);
  });
  test('rechaza nombres desconocidos', async () => {
    await expect(agents.runAgent('../server')).rejects.toHaveProperty('code', 'UNKNOWN_AGENT');
    const { app, ctx } = buildTestApp();
    expect((await request(app).get('/api/agents/no-existe')).status).toBe(404);
    expect(ctx.runAgent).not.toHaveBeenCalled();
  });
  test('solo para el propietario', async () => {
    const { app } = buildTestApp();
    expect((await request(app).get('/api/agents')).body.agents).toHaveLength(5);
    expect((await request(buildTestApp({ withOwnerSession: false }).app).get('/api/agents')).status).toBe(401);
  });
  test('GET /api/agents/:name ejecuta el agente y pasa la comisión', async () => {
    const { app, ctx } = buildTestApp();
    const res = await request(app).get('/api/agents/comisiones_delivery?comision=22');
    expect(res.status).toBe(200);
    expect(ctx.runAgent).toHaveBeenCalledWith('comisiones_delivery', expect.objectContaining({ comision: '22' }));
  });
});
