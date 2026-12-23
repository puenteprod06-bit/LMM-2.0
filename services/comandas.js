'use strict';

// ============================================================
//  comandas.js — Canal de comandas: cocina, bar e impresoras
//
//  1. Al confirmar un pedido se guarda una comanda por área en la
//     tabla print_jobs, dentro de la misma operación que la venta.
//  2. Un proceso del servidor la imprime en la impresora de esa área.
//     Si falla, reintenta; si se corta la luz, sigue al volver.
//  3. Las pantallas (/cocina y /bar) leen los pedidos en vivo.
//
//  Antes imprimía el dispositivo que cargaba el pedido: si el mozo
//  apagaba el celular, la comanda se perdía.
// ============================================================

const net = require('net');
const logger = require('../logger');
const { buildEscpos, buildHtml } = require('./escpos-ticket');

const AREAS = ['cocina', 'bar'];
const RETRY_MS = [3000, 10000, 30000, 60000, 120000];
const MAX_ATTEMPTS = 12;
const EXPIRES_MS = 2 * 60 * 60 * 1000;   // una comanda de hace 2 h ya no se imprime sola
const SCREEN_GRACE_MS = 30000;

const areaOf = (item) => (String((item && item.area) || 'cocina').toLowerCase() === 'bar' ? 'bar' : 'cocina');

function ensureTable(native) {
  native.exec(`
    CREATE TABLE IF NOT EXISTS print_jobs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id   INTEGER,
      area       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      payload    TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'pending',
      method     TEXT,
      attempts   INTEGER NOT NULL DEFAULT 0,
      error      TEXT,
      next_at    INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status, next_at);
    CREATE INDEX IF NOT EXISTS idx_print_jobs_order ON print_jobs(order_id, area);
  `);
}

/** Diferencia entre lo que ya se mandó a preparar y lo nuevo. */
function diffItems(before, after) {
  const key = (i) => JSON.stringify([areaOf(i), String(i.name).trim(), String(i.note || '').trim()]);
  const count = (list) => {
    const map = new Map();
    for (const i of list || []) {
      const k = key(i);
      const row = map.get(k) || { name: i.name, note: i.note || '', area: areaOf(i), qty: 0 };
      row.qty += Number(i.qty) || 0;
      map.set(k, row);
    }
    return map;
  };
  const a = count(before);
  const b = count(after);
  const out = [];
  for (const [k, row] of a) {
    const removed = row.qty - (b.get(k)?.qty || 0);
    if (removed > 0) out.push({ ...row, qty: removed, action: 'quitar' });
  }
  for (const [k, row] of b) {
    const added = row.qty - (a.get(k)?.qty || 0);
    if (added > 0) out.push({ ...row, qty: added, action: 'agregar' });
  }
  return out;
}

function sendTcp(buffer, { ip, port }, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (!ip) return reject(new Error('Falta la dirección IP de la impresora'));
    const socket = net.createConnection({ host: ip, port: Number(port) || 9100 });
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err); else resolve();
    };
    socket.setTimeout(timeoutMs, () => finish(new Error(`La impresora ${ip} no responde`)));
    socket.once('error', (err) => finish(new Error(`No se pudo conectar a ${ip}: ${err.code || err.message}`)));
    socket.once('connect', () => {
      // Se cierra recién cuando la impresora recibió todo.
      socket.end(buffer);
    });
    socket.once('finish', () => setTimeout(() => finish(null), 150));
  });
}

function createComandas({ db, notify = () => {}, getConfig, sendUsb, sendSystem = () => null, transportTcp = sendTcp }) {
  const native = db._native || db;
  ensureTable(native);

  const screens = new Map(AREAS.map((a) => [a, new Set()]));
  const screenTimers = new Map();
  let timer = null;
  let working = null;
  let stopped = false;

  const cfgOf = (area) => (getConfig() || {})[area] || {};

  // ── Entrada ───────────────────────────────────────────────
  function enqueue(order, items, kind = 'nueva') {
    const ids = [];
    try {
      const table = order.tableNumber
        || (order.tableId ? (native.prepare('SELECT numero FROM tables WHERE id = ?').get(order.tableId) || {}).numero : null)
        || order.tableId || null;
      const now = Date.now();
      const insert = native.prepare(
        `INSERT INTO print_jobs (order_id, area, kind, payload, next_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const area of AREAS) {
        if (cfgOf(area).enabled === false) continue;
        const own = (items || []).filter((i) => areaOf(i) === area);
        if (!own.length) continue;
        const payload = {
          orderId: order.id, area, kind, table, type: order.type,
          waiter: order.waiterName || '', customer: order.customer || '', createdAt: now,
          items: own.map((i) => ({ qty: Number(i.qty) || 0, name: i.name, note: i.note || '', action: i.action || 'agregar' })),
        };
        ids.push(Number(insert.run(order.id, area, kind, JSON.stringify(payload), now, now, now).lastInsertRowid));
      }
    } catch (err) {
      // La venta nunca se cae por culpa de la impresora.
      logger.error('[Comandas] No se pudo guardar la comanda:', err.message);
    }
    return ids;
  }

  function enqueueCancel(order, items) {
    const sent = new Set(native.prepare('SELECT DISTINCT area FROM print_jobs WHERE order_id = ?').all(order.id).map((r) => r.area));
    const own = (items || []).filter((i) => sent.has(areaOf(i))).map((i) => ({ ...i, action: 'quitar' }));
    return own.length ? enqueue(order, own, 'anulado') : [];
  }

  // ── Impresión ─────────────────────────────────────────────
  async function deliver(job) {
    const comanda = JSON.parse(job.payload);
    const cfg = cfgOf(job.area);
    const opts = { width: Number(cfg.width) === 58 ? 32 : 48, copies: cfg.copies };

    if (cfg.type === 'network') {
      await transportTcp(buildEscpos(comanda, opts), cfg);
      return 'network';
    }
    if (cfg.type === 'windows') {
      const print = sendSystem();
      if (!print) throw new Error('La impresión de Windows solo funciona con la app abierta en la PC');
      if (!cfg.printerName) throw new Error('Falta elegir la impresora de Windows');
      const copies = Math.min(5, Math.max(1, Number(cfg.copies) || 1));
      for (let i = 0; i < copies; i++) {
        const r = await print.print(buildHtml(comanda, opts), cfg.printerName);
        if (!r || !r.success) throw new Error((r && r.errorType) || 'Windows no pudo imprimir');
      }
      return 'windows';
    }
    // USB directo. Si no hay driver, la comanda pasa a la ventana de la PC,
    // que usa la impresora elegida en esa pantalla (como hacía la 2.3.3).
    try {
      if (!sendUsb) throw new Error('USB no disponible');
      await sendUsb(buildEscpos(comanda, opts), cfg);
      return 'usb';
    } catch (err) {
      logger.info(`[Comandas] USB ${job.area}: ${err.message} → ventana de la PC`);
      notify('print:ticket', { jobId: job.id, kind: job.kind, area: job.area, orderId: job.order_id, html: buildHtml(comanda, opts) });
      return 'pc';
    }
  }

  function update(id, fields) {
    const keys = Object.keys(fields);
    native.prepare(`UPDATE print_jobs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => fields[k]), Date.now(), id);
  }

  async function drain() {
    native.prepare("UPDATE print_jobs SET status = 'expired' WHERE status = 'pending' AND created_at < ?").run(Date.now() - EXPIRES_MS);
    const blocked = new Set(); // si una impresora falla, no se traba la otra ni se altera el orden
    for (;;) {
      const job = native.prepare("SELECT * FROM print_jobs WHERE status = 'pending' ORDER BY id").all()
        .find((j) => !blocked.has(j.area));
      if (!job || stopped) break;
      if (job.next_at > Date.now()) { blocked.add(job.area); continue; }
      try {
        const method = await deliver(job);
        update(job.id, { status: 'done', method, error: null, attempts: job.attempts + 1 });
      } catch (err) {
        const attempts = job.attempts + 1;
        const failed = attempts >= MAX_ATTEMPTS;
        update(job.id, {
          status: failed ? 'error' : 'pending', attempts, error: String(err.message || err).slice(0, 300),
          next_at: Date.now() + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)],
        });
        logger.warn(`[Comandas] ${job.area} pedido #${job.order_id} intento ${attempts}: ${err.message}`);
        if (attempts === 1 || failed) {
          notify('comanda:alerta', {
            tipo: 'impresora', area: job.area, orderId: job.order_id, final: failed,
            error: String(err.message || err).slice(0, 200),
          });
        }
        if (!failed) blocked.add(job.area);
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    const next = native.prepare("SELECT MIN(next_at) AS t FROM print_jobs WHERE status = 'pending'").get().t;
    if (next == null) return;
    timer = setTimeout(kick, Math.max(250, next - Date.now()));
    if (timer.unref) timer.unref();
  }

  let again = false;
  function kick() {
    if (stopped) return Promise.resolve();
    if (working) { again = true; return working; }
    working = (async () => {
      do { again = false; await drain(); } while (again && !stopped);
    })()
      .catch((err) => logger.error('[Comandas] Error en la cola:', err.message))
      .finally(() => { working = null; schedule(); });
    return working;
  }

  function retry(id) {
    const sql = "UPDATE print_jobs SET status = 'pending', attempts = 0, error = NULL, next_at = 0, created_at = ?, updated_at = ? WHERE status IN ('error','expired','pending')";
    const now = Date.now();
    const r = id ? native.prepare(`${sql} AND id = ?`).run(now, now, id) : native.prepare(sql.replace("'error','expired','pending'", "'error','pending'")).run(now, now);
    kick();
    return r.changes;
  }

  async function test(area) {
    const now = Date.now();
    const id = Number(native.prepare(
      "INSERT INTO print_jobs (order_id, area, kind, payload, status, next_at, created_at, updated_at) VALUES (0, ?, 'prueba', ?, 'testing', 0, ?, ?)"
    ).run(area, JSON.stringify({
      orderId: 0, area, kind: 'prueba', table: 'PRUEBA', type: 'dine-in', waiter: 'La Mente Maestra', createdAt: now,
      items: [{ qty: 1, name: area === 'bar' ? 'Limonada' : 'Milanesa con puré', note: 'Si leés esto, funciona: ñ á é ¿?' }],
    }), now, now).lastInsertRowid);
    try {
      const method = await deliver(native.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id));
      return { success: true, method };
    } catch (err) {
      return { success: false, error: err.message };
    } finally {
      native.prepare('DELETE FROM print_jobs WHERE id = ?').run(id);
    }
  }

  // ── Pantallas conectadas ──────────────────────────────────
  function screenOn(area, socketId) {
    if (!screens.has(area)) return;
    screens.get(area).add(socketId);
    clearTimeout(screenTimers.get(area));
    notify('comanda:estado', { area, screens: screens.get(area).size });
  }
  function screenOff(socketId) {
    for (const [area, set] of screens) {
      if (!set.delete(socketId)) continue;
      notify('comanda:estado', { area, screens: set.size });
      if (set.size === 0 && !stopped) {
        const t = setTimeout(() => {
          if (screens.get(area).size === 0) notify('comanda:alerta', { tipo: 'pantalla', area });
        }, SCREEN_GRACE_MS);
        if (t.unref) t.unref();
        clearTimeout(screenTimers.get(area));
        screenTimers.set(area, t);
      }
    }
  }

  function status() {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    return AREAS.map((area) => {
      const cfg = cfgOf(area);
      const last = native.prepare('SELECT status, method, error, updated_at FROM print_jobs WHERE area = ? ORDER BY id DESC LIMIT 1').get(area) || null;
      const n = (st) => native.prepare('SELECT COUNT(*) AS n FROM print_jobs WHERE area = ? AND status = ? AND created_at >= ?').get(area, st, since).n;
      return {
        area, screens: screens.get(area).size,
        printer: { enabled: cfg.enabled !== false, type: cfg.type || 'usb', printerName: cfg.printerName || '', ip: cfg.ip || '' },
        pending: n('pending'), failed: n('error'), printed: n('done'), last,
      };
    });
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    screenTimers.forEach(clearTimeout);
  }

  // Limpieza: las comandas viejas no sirven y harían crecer la base.
  native.prepare('DELETE FROM print_jobs WHERE created_at < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);

  return { enqueue, enqueueCancel, kick, retry, test, status, screenOn, screenOff, stop };
}

module.exports = { createComandas, diffItems, areaOf, AREAS, sendTcp };
