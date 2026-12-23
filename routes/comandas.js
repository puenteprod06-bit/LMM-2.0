'use strict';

// ============================================================
//  routes/comandas.js — Pantallas de cocina/bar y estado del canal
// ============================================================

const os = require('os');
const { Router } = require('express');
const qr = require('qr-image');
const { AREAS } = require('../services/comandas');
const { getSystemPrinter } = require('../services/system-printer');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const PAID_WINDOW_MS = 3 * 60 * 60 * 1000;

/** Direcciones de esta PC en la red del local, para abrir desde otra pantalla. */
function lanAddresses(port) {
  const virtual = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|Tailscale|ZeroTier|docker|br-/i;
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4) || a.address.startsWith('169.254.')) continue;
      list.push({ ip: a.address, order: virtual.test(name) ? 1 : 0 });
    }
  }
  return list.sort((x, y) => x.order - y.order).map((x) => `http://${x.ip}:${port}`);
}

module.exports = function comandasRoutes(db, { requireSession, requireOwner, comandas }) {
  const router = Router();
  const native = db._native;

  // Estado del canal: pantallas conectadas, impresoras y comandas con problemas.
  router.get('/estado', requireSession, (req, res) => {
    const port = (req.socket && req.socket.localPort) || process.env.PORT || 3000;
    res.json({ success: true, areas: comandas.status(), urls: lanAddresses(port) });
  });

  // QR local (sin mandar la dirección a ningún servicio de internet).
  router.get('/qr/:area', requireSession, (req, res) => {
    if (!AREAS.includes(req.params.area)) return res.status(404).end();
    const [base] = lanAddresses((req.socket && req.socket.localPort) || 3000);
    if (!base) return res.status(503).end();
    res.type('svg').send(qr.imageSync(`${base}/${req.params.area}`, { type: 'svg', margin: 1 }));
  });

  router.get('/impresoras', requireOwner, asyncHandler(async (req, res) => {
    const system = getSystemPrinter();
    res.json({ success: true, available: !!system, printers: system ? await system.list() : [] });
  }));

  router.post('/reintentar', requireSession, (req, res) => {
    const id = Number(req.body && req.body.id) || null;
    res.json({ success: true, count: comandas.retry(id) });
  });

  router.post('/probar/:area', requireOwner, asyncHandler(async (req, res) => {
    if (!AREAS.includes(req.params.area)) return res.status(404).json({ success: false, error: 'Área inválida' });
    res.json(await comandas.test(req.params.area));
  }));

  // Pedidos vivos de un área, para su pantalla.
  router.get('/area/:area', requireSession, (req, res) => {
    const { area } = req.params;
    if (!AREAS.includes(area)) return res.status(404).json({ success: false, error: 'Área inválida' });

    // Lo que se cobra por adelantado (para llevar, delivery) también hay que
    // cocinarlo: sigue en pantalla hasta marcarlo listo.
    const orders = native.prepare(
      `SELECT o.id, o.type, o.status, o.customer, o.waiterName, o.tableId, o.createdAt,
              COALESCE(o.tableNumber, t.numero, o.tableId) AS mesa
         FROM orders o LEFT JOIN tables t ON t.id = o.tableId
        WHERE COALESCE(o.deleted, 0) = 0
          AND (o.status NOT IN ('delivered', 'cancelled')
               OR (o.status = 'delivered' AND o.type IN ('takeaway', 'delivery', 'rapida') AND o.createdAt > ?))
        ORDER BY o.createdAt`
    ).all(Date.now() - PAID_WINDOW_MS);

    const items = native.prepare(
      `SELECT id, name, qty, note, COALESCE(status, 'pending') AS status, createdAt
         FROM order_items
        WHERE order_id = ? AND COALESCE(deleted, 0) = 0 AND (CASE WHEN LOWER(area) = 'bar' THEN 'bar' ELSE 'cocina' END) = ?
        ORDER BY id`
    );
    const result = orders
      .map((o) => ({ ...o, items: items.all(o.id, area) }))
      .filter((o) => o.items.length && !(o.status === 'delivered' && o.items.every((i) => ['ready', 'delivered'].includes(i.status))));
    const cfg = native.prepare('SELECT restaurant_name FROM config WHERE id = 1').get() || {};
    res.json({ success: true, area, restaurant: cfg.restaurant_name || '', now: Date.now(), orders: result });
  });

  return router;
};
