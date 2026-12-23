'use strict';

// ============================================================
//  services/agents.js — Agentes de análisis local
//
//  Leen la base en modo solo lectura: no pueden modificar ventas,
//  precios ni stock. No usan internet ni necesitan Python (antes eran
//  scripts .py que no funcionaban en la app instalada).
// ============================================================

const Database = require('better-sqlite3');

const DAY = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 28;
const MIN_HISTORY_DAYS = 14;
const FORECAST_DAYS = 7;
const CLOSING_HOUR = 5;          // lo vendido a las 2 AM cuenta para la noche anterior
const MIN_MARGIN = 55;           // % sobre el precio de venta
const DEFAULT_COMMISSION = 30;   // % supuesto si el dueño no indica otro
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

const AGENTS = Object.freeze({
  pedido_sugerido:     { label: 'Pedido sugerido',     icon: 'shopping_cart',   priority: 'alta' },
  costo_por_plato:     { label: 'Costo por plato',     icon: 'restaurant_menu', priority: 'alta' },
  demanda:             { label: 'Demanda',             icon: 'trending_up',     priority: 'media' },
  turnos:              { label: 'Turnos',              icon: 'calendar_month',  priority: 'media' },
  comisiones_delivery: { label: 'Comisiones delivery', icon: 'moped',           priority: 'media' },
});

const listAgents = () => Object.entries(AGENTS).map(([name, meta]) => ({ name, ...meta }));
const isKnownAgent = (name) => Object.prototype.hasOwnProperty.call(AGENTS, name);

// ── Utilidades ───────────────────────────────────────────────
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const money = (v) => `$${Math.round(v).toLocaleString('es-AR')}`;
const qty = (v) => (Math.round(v * 100) / 100).toLocaleString('es-AR');
const sum = (list, fn) => list.reduce((acc, x) => acc + fn(x), 0);

function dayKey(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const dayLabel = (date) => `${WEEKDAYS[date.getDay()]} ${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;

/** Día de trabajo de una venta, en la hora local del negocio. */
function businessDay(createdAt) {
  const ms = createdAt > 1e11 ? createdAt : createdAt * 1000;
  const d = new Date(ms - CLOSING_HOUR * 60 * 60 * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function readSetting(db, key, fallback) {
  try {
    const row = db.prepare('SELECT value FROM integrations WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  } catch {
    return fallback;
  }
}

function output(agente, resumen, hallazgos, estado = 'ok', metadatos) {
  return { agente, version: '2.0', generado: new Date().toISOString(), resumen, hallazgos, estado, ...(metadatos ? { metadatos } : {}) };
}

// ── Lecturas comunes ─────────────────────────────────────────
/** Ítems de pedidos cobrados en los últimos días completos. */
function loadSales(db, now) {
  const today = businessDay(now.getTime());
  const from = addDays(today, -HISTORY_DAYS);
  const rows = db.prepare(
    `SELECT o.id AS orderId, o.createdAt, o.type, i.name, i.qty, i.price, i.itemType, i.invId,
            COALESCE(i.menuItemId, CASE WHEN i.itemType = 'menu' OR i.itemType IS NULL
              THEN (SELECT m.id FROM menu_items m WHERE m.name = i.name LIMIT 1) END) AS dishId
       FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.status = 'delivered' AND COALESCE(o.deleted, 0) = 0 AND COALESCE(i.deleted, 0) = 0`
  ).all().map((r) => ({ ...r, qty: num(r.qty), price: num(r.price), day: businessDay(r.createdAt) }));

  const complete = rows.filter((r) => r.day < today);
  const first = complete.length ? new Date(Math.min(...complete.map((r) => r.day.getTime()))) : null;
  const start = first && first > from ? first : from;
  return {
    today,
    rows: complete.filter((r) => r.day >= from),
    historyDays: first ? Math.min(HISTORY_DAYS, Math.round((today - start) / DAY)) : 0,
  };
}

function loadRecipes(db) {
  const map = new Map();
  for (const r of db.prepare(
    `SELECT mi.menu_item_id AS dishId, mi.inv_id AS invId, mi.qty, inv.name, inv.cost, inv.unit
       FROM menu_ingredients mi JOIN inventory inv ON inv.id = mi.inv_id
      WHERE COALESCE(inv.deleted, 0) = 0`
  ).all()) {
    if (!map.has(r.dishId)) map.set(r.dishId, []);
    map.get(r.dishId).push({ ...r, qty: num(r.qty), cost: num(r.cost) });
  }
  return map;
}

const recipeCost = (recipe) => sum(recipe || [], (i) => i.qty * i.cost);

/**
 * Pronóstico: para cada día futuro, promedio del mismo día de la semana,
 * dando más peso a las semanas recientes (4-3-2-1). Los días sin ventas
 * cuentan como cero.
 */
function forecast(sales, keyOf = () => 'total') {
  const { today, rows, historyDays } = sales;
  const totals = new Map(); // clave → Map(día → cantidad)
  for (const r of rows) {
    const k = keyOf(r);
    if (k == null) continue;
    if (!totals.has(k)) totals.set(k, new Map());
    const byDay = totals.get(k);
    byDay.set(dayKey(r.day), (byDay.get(dayKey(r.day)) || 0) + r.qty);
  }
  return Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const date = addDays(today, i);
    const values = new Map();
    for (const [k, byDay] of totals) {
      let weighted = 0;
      let weights = 0;
      for (let back = 1; back <= historyDays; back++) {
        const past = addDays(today, -back);
        if (past.getDay() !== date.getDay()) continue;
        const w = 4 - Math.floor((back - 1) / 7);
        weighted += w * (byDay.get(dayKey(past)) || 0);
        weights += w;
      }
      if (weights) values.set(k, weighted / weights);
    }
    return { date, values, total: sum([...values.values()], (v) => v) };
  });
}

const notEnough = (agente, days) => output(
  agente,
  days === 0
    ? 'Todavía no hay ventas cobradas para analizar.'
    : `Hay ${days} día${days === 1 ? '' : 's'} de ventas. Con ${MIN_HISTORY_DAYS} ya se puede hacer un pronóstico confiable.`,
  [], 'warning'
);

// ── Agentes ──────────────────────────────────────────────────
function costoPorPlato(db) {
  const recipes = loadRecipes(db);
  const dishes = db.prepare(
    'SELECT id, name, price FROM menu_items WHERE COALESCE(deleted, 0) = 0 AND COALESCE(available, 1) = 1 ORDER BY name'
  ).all();
  const withRecipe = dishes.filter((d) => recipes.has(d.id));
  const missing = dishes.length - withRecipe.length;
  if (!withRecipe.length) {
    return output('costo_por_plato', 'Ningún plato tiene receta cargada. Sin receta no se puede calcular el costo.', [], 'warning');
  }

  let alerts = 0;
  const hallazgos = withRecipe.map((d) => {
    const recipe = recipes.get(d.id);
    const cost = recipeCost(recipe);
    const price = num(d.price);
    const base = { plato: d.name, costo_total: Math.round(cost * 100) / 100, precio_venta: price, fuente: 'recetas y precios de insumos' };
    const free = recipe.filter((i) => i.cost <= 0).map((i) => i.name);
    if (free.length) {
      alerts++;
      return { ...base, orden: -2, tipo: 'alerta', detalle: `${d.name}: falta el costo de ${free.join(', ')}. El margen real no se puede saber.` };
    }
    if (price <= 0) {
      alerts++;
      return { ...base, orden: -1, tipo: 'alerta', detalle: `${d.name}: no tiene precio de venta.` };
    }
    const margin = ((price - cost) / price) * 100;
    if (margin < 0) {
      alerts++;
      return { ...base, orden: margin, tipo: 'alerta', detalle: `${d.name}: cuesta ${money(cost)} y se vende a ${money(price)}. Revisá si la receta mezcla gramos con kilos.` };
    }
    if (margin < MIN_MARGIN) {
      alerts++;
      return { ...base, orden: margin, tipo: 'alerta', detalle: `${d.name}: margen ${Math.round(margin)}%. Cuesta ${money(cost)}; para llegar al ${MIN_MARGIN}% tendría que valer ${money(cost / (1 - MIN_MARGIN / 100))}.` };
    }
    return { ...base, orden: 1000 + margin, tipo: 'info', detalle: `${d.name}: margen ${Math.round(margin)}% (cuesta ${money(cost)}, se vende a ${money(price)}).` };
  }).sort((a, b) => a.orden - b.orden).map(({ orden, ...h }) => h);

  if (missing) hallazgos.push({ tipo: 'info', detalle: `${missing} plato(s) sin receta cargada: no entran en este cálculo.`, fuente: 'menú' });
  return output('costo_por_plato', `${withRecipe.length} platos analizados, ${alerts} para revisar.`, hallazgos, alerts ? 'warning' : 'ok');
}

function demanda(db, { now }) {
  const sales = loadSales(db, now);
  if (sales.historyDays < MIN_HISTORY_DAYS) return notEnough('demanda', sales.historyDays);

  const holidays = new Set([].concat(readSetting(db, 'agents.holidays', [])).map(String));
  const days = forecast(sales, (r) => r.name);
  const hallazgos = days.map(({ date, values, total }) => {
    const top = [...values].filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([name, v]) => `${name} ${Math.round(v)}`).join(', ');
    const holiday = holidays.has(dayKey(date)) ? ' Es feriado: puede variar.' : '';
    return {
      tipo: 'proyeccion', dia: dayLabel(date), estimado: Math.round(total),
      detalle: `${dayLabel(date)}: ${Math.round(total)} unidades.${top ? ` Lo más pedido: ${top}.` : ''}${holiday}`,
      fuente: `ventas de ${sales.historyDays} días`,
    };
  });

  const sold = new Set(sales.rows.map((r) => r.dishId).filter(Boolean));
  const idle = db.prepare(
    'SELECT id, name FROM menu_items WHERE COALESCE(deleted, 0) = 0 AND COALESCE(available, 1) = 1 ORDER BY name'
  ).all().filter((d) => !sold.has(d.id));
  if (idle.length) {
    hallazgos.push({
      tipo: 'alerta', fuente: 'menú y ventas',
      detalle: `Sin ventas en ${sales.historyDays} días: ${idle.slice(0, 8).map((d) => d.name).join(', ')}${idle.length > 8 ? ` y ${idle.length - 8} más` : ''}.`,
    });
  }
  return output('demanda', `Próximos ${FORECAST_DAYS} días: unas ${Math.round(sum(days, (d) => d.total))} unidades.`, hallazgos, idle.length ? 'warning' : 'ok');
}

function pedidoSugerido(db, { now }) {
  const stock = db.prepare(
    'SELECT id, name, unit, cost, stock, minStock FROM inventory WHERE COALESCE(deleted, 0) = 0 ORDER BY name'
  ).all();
  if (!stock.length) return output('pedido_sugerido', 'No hay insumos cargados en el inventario.', [], 'warning');

  const sales = loadSales(db, now);
  const recipes = loadRecipes(db);
  const used = new Map();
  const add = (id, n) => used.set(id, (used.get(id) || 0) + n);
  for (const r of sales.rows) {
    if (r.itemType === 'inventory' && r.invId) add(r.invId, r.qty);
    else for (const i of recipes.get(r.dishId) || []) add(i.invId, i.qty * r.qty);
  }
  const weekly = (id) => (sales.historyDays ? ((used.get(id) || 0) / sales.historyDays) * 7 : 0);

  const suppliers = new Map();
  for (const s of [].concat(readSetting(db, 'agents.suppliers', []))) {
    let products = s && s.products;
    if (typeof products === 'string') { try { products = JSON.parse(products); } catch { products = []; } }
    for (const id of [].concat(products || [])) suppliers.set(Number(id), s.name);
  }

  const groups = new Map();
  let total = 0;
  let count = 0;
  for (const i of stock) {
    const have = Math.max(0, num(i.stock));
    const min = Math.max(0, num(i.minStock));
    const use = weekly(i.id);
    if (min === 0 && use === 0) continue;       // no se controla ni se usa
    if (have > min && have - use >= min) continue; // alcanza para la semana
    let buy = min + use - have;
    if (buy <= 0) continue;
    if (/^(u|un|uni|unidad|unidades|botella|botellas|lata|latas)$/i.test(String(i.unit || '').trim())) buy = Math.ceil(buy - 1e-9);
    const cost = buy * num(i.cost);
    total += cost;
    count++;
    const supplier = suppliers.get(i.id) || 'Sin proveedor asignado';
    if (!groups.has(supplier)) groups.set(supplier, []);
    groups.get(supplier).push({
      insumo: i.name, cantidad: Math.round(buy * 100) / 100, unidad: i.unit || '', costo_estimado: Math.round(cost * 100) / 100,
      stock_actual: have, minimo: min, consumo_estimado: Math.round(use * 100) / 100,
    });
  }
  if (!count) return output('pedido_sugerido', 'El stock alcanza para la próxima semana.', []);

  const hallazgos = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([proveedor, items]) => ({
    tipo: 'pedido', proveedor, items, costo_estimado: Math.round(sum(items, (x) => x.costo_estimado) * 100) / 100,
    detalle: `${proveedor}: ${items.map((x) => `${qty(x.cantidad)} ${x.unidad} de ${x.insumo}`).join(', ')}.`,
    fuente: 'stock, recetas y ventas',
  }));
  return output('pedido_sugerido', `${count} insumo(s) para comprar, unos ${money(total)}.`, hallazgos, 'warning');
}

function turnos(db, { now }) {
  const staff = db.prepare(
    'SELECT id, name, role FROM employees WHERE active = 1 AND COALESCE(deleted, 0) = 0 ORDER BY name'
  ).all();
  if (!staff.length) return output('turnos', 'No hay empleados cargados.', [], 'warning');
  const sales = loadSales(db, now);
  if (sales.historyDays < MIN_HISTORY_DAYS) return notEnough('turnos', sales.historyDays);

  const days = forecast(sales);
  const peak = Math.max(...days.map((d) => d.total));
  if (peak <= 0) return output('turnos', 'No hubo ventas en las últimas semanas.', [], 'warning');

  const roles = { waiter: 'salón', kitchen: 'cocina', cashier: 'caja', admin: 'encargado' };
  const byRole = new Map();
  for (const p of staff) {
    if (!byRole.has(p.role)) byRole.set(p.role, []);
    byRole.get(p.role).push({ ...p, days: 0 });
  }

  const plan = days.map((d) => ({ ...d, people: [], short: [] }));
  // Primero los días de más trabajo; nadie supera los 6 días de la semana.
  for (const d of [...plan].sort((a, b) => b.total - a.total)) {
    if (d.total <= 0) continue;
    for (const [role, people] of byRole) {
      const need = Math.max(1, Math.ceil((people.length * d.total) / peak));
      const chosen = people.filter((p) => p.days < FORECAST_DAYS - 1).sort((a, b) => a.days - b.days).slice(0, need);
      chosen.forEach((p) => { p.days++; d.people.push(p); });
      if (!chosen.length) d.short.push(roles[role] || role);
    }
  }
  const hallazgos = [];
  for (const d of plan) {
    const list = d.people.map((p) => `${p.name} (${roles[p.role] || p.role})`).join(', ');
    hallazgos.push({
      tipo: 'turno', dia: dayLabel(d.date), demanda: Math.round(d.total),
      detalle: d.total <= 0 ? `${dayLabel(d.date)}: sin ventas habituales, probable día cerrado.` : `${dayLabel(d.date)} (${Math.round(d.total)} unidades): ${list || 'sin cobertura'}.`,
      fuente: 'ventas y empleados',
    });
    if (d.short.length) {
      hallazgos.push({ tipo: 'alerta', dia: dayLabel(d.date), detalle: `${dayLabel(d.date)}: nadie disponible para ${d.short.join(' y ')} respetando un día libre.`, fuente: 'empleados' });
    }
  }
  const alerts = hallazgos.some((h) => h.tipo === 'alerta');
  return output('turnos', `Propuesta para ${staff.length} personas con al menos un día libre. Ajustala por licencias, horas y convenio.`, hallazgos, alerts ? 'warning' : 'ok');
}

function comisionesDelivery(db, { now, comision }) {
  const sales = loadSales(db, now);
  const rows = sales.rows.filter((r) => r.type === 'delivery');
  if (!rows.length) return output('comisiones_delivery', `No hubo pedidos de delivery en los últimos ${HISTORY_DAYS} días.`, []);

  const given = Number(comision);
  const known = comision !== undefined && comision !== '' && given >= 0 && given < 100;
  const pct = known ? given : DEFAULT_COMMISSION;
  const recipes = loadRecipes(db);
  const income = sum(rows, (r) => r.qty * r.price);
  const fee = (income * pct) / 100;

  const dishes = new Map();
  for (const r of rows) {
    const recipe = recipes.get(r.dishId);
    const row = dishes.get(r.name) || { name: r.name, qty: 0, income: 0, cost: 0, known: !!recipe };
    row.qty += r.qty;
    row.income += r.qty * r.price;
    row.cost += r.qty * recipeCost(recipe);
    dishes.set(r.name, row);
  }
  const list = [...dishes.values()];
  const priced = list.filter((d) => d.known);
  const cost = sum(priced, (d) => d.cost);

  const hallazgos = [
    { tipo: 'resumen', detalle: `Vendiste ${money(income)} por delivery. Con ${pct}% de comisión, ${money(fee)} se los queda la app.`, fuente: 'ventas' },
    { tipo: 'info', detalle: `Para cobrar lo mismo que en el salón, en la app un plato de $10.000 tendría que valer ${money(10000 / (1 - pct / 100))}.`, fuente: 'cálculo' },
  ];
  if (priced.length) {
    const net = sum(priced, (d) => d.income * (1 - pct / 100) - d.cost);
    hallazgos.push({ tipo: 'resumen', detalle: `Descontando comisión e insumos (${money(cost)}) te quedan ${money(net)}${priced.length < list.length ? ', contando solo los platos con receta' : ''}.`, fuente: 'ventas y recetas' });
  }
  const losing = priced.map((d) => ({ ...d, net: d.income * (1 - pct / 100) - d.cost })).filter((d) => d.net < 0).sort((a, b) => a.net - b.net);
  for (const d of losing) {
    hallazgos.push({ tipo: 'alerta', plato: d.name, detalle: `${d.name}: perdés ${money(-d.net / d.qty)} en cada uno que vendés por delivery.`, fuente: 'ventas y recetas' });
  }
  if (!known) hallazgos.push({ tipo: 'info', detalle: `Usé ${DEFAULT_COMMISSION}% como ejemplo. Escribí la comisión real de tu app para ver tus números.`, fuente: 'supuesto' });
  return output('comisiones_delivery', `Delivery: ${money(income)} vendidos, ${money(fee)} de comisión (${pct}%${known ? '' : ', estimado'}).`, hallazgos, losing.length ? 'warning' : 'ok');
}

const RUNNERS = {
  pedido_sugerido: pedidoSugerido,
  costo_por_plato: costoPorPlato,
  demanda,
  turnos,
  comisiones_delivery: comisionesDelivery,
};

/** Ejecuta un agente sobre la base indicada, en solo lectura. */
async function runAgent(name, { dbPath, now = new Date(), ...options } = {}) {
  if (!isKnownAgent(name)) {
    throw Object.assign(new Error(`Agente desconocido: ${name}`), { code: 'UNKNOWN_AGENT' });
  }
  const db = new Database(dbPath || require('../db').dbPath, { readonly: true, fileMustExist: true });
  try {
    return RUNNERS[name](db, { ...options, now });
  } finally {
    db.close();
  }
}

module.exports = { AGENTS, listAgents, isKnownAgent, runAgent };
