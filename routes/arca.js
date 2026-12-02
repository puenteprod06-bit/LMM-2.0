'use strict';

const { Router } = require('express');
const logger = require('../logger');
const {
  getConfig,
  getPublicConfig,
  saveConfig,
  createInvoiceForOrder,
  recoverInvoice,
  getInvoiceStatus,
  getInvoiceById,
} = require('../services/arca');
const { buildFiscalTicket } = require('../services/fiscal-ticket');

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function canIssueArca(session) {
  if (!session) return false;
  if (session.role === 'owner' && session.is_client !== 1) return true;
  // Cajero/admin de staff: permitido por defecto para facturación operativa.
  return ['cashier', 'admin'].includes(String(session.role || ''));
}

function requireArcaIssuer(db) {
  return function (req, res, next) {
    try {
      const session = db._native.prepare('SELECT * FROM local_session WHERE id = 1').get();
      if (!session) {
        return res.status(401).json({ success: false, error: 'Sesión requerida', code: 'NO_SESSION' });
      }
      if (!canIssueArca(session)) {
        return res.status(403).json({ success: false, error: 'Se requieren permisos de facturación', code: 'FORBIDDEN' });
      }
      req.session = session;
      next();
    } catch (err) {
      logger.error('[ARCA Auth] Error verificando permisos:', err.message);
      res.status(500).json({ success: false, error: 'Error interno de autenticación' });
    }
  };
}

module.exports = function arcaRoutes(db, ctx) {
  const router = Router();
  const { requireSession, requireOwner } = ctx;
  const native = db._native;
  const requireIssuer = requireArcaIssuer(db);

  router.get('/config', requireOwner, asyncHandler(async (req, res) => {
    res.json({ success: true, config: getPublicConfig(native) });
  }));

  router.post('/config', requireOwner, asyncHandler(async (req, res) => {
    const body = req.body || {};
    const next = {};
    const allowed = ['enabled','cuit','ptoVta','production','certPath','keyPath','cbteTipo','concepto','docTipo','ivaId','condicionIva','ingresosBrutos','inicioActividades'];
    for (const k of allowed) if (body[k] !== undefined) next[k] = body[k];

    if (next.cuit !== undefined) next.cuit = String(next.cuit).replace(/\D/g, '');
    if (next.ptoVta !== undefined) next.ptoVta = Number(next.ptoVta) || 0;
    if (next.cbteTipo !== undefined) next.cbteTipo = Number(next.cbteTipo) || 6;
    if (next.concepto !== undefined) next.concepto = Number(next.concepto) || 1;
    if (next.docTipo !== undefined) next.docTipo = Number(next.docTipo) || 99;
    if (next.ivaId !== undefined) next.ivaId = Number(next.ivaId) || 5;
    if (next.enabled !== undefined) next.enabled = !!next.enabled && String(next.enabled) !== '0';
    if (next.production !== undefined) next.production = !!next.production && String(next.production) !== '0';

    try {
      const result = saveConfig(native, next);
      logger.info('[ARCA] Configuración actualizada');
      res.json({ success: true, ...result });
    } catch (err) {
      return res.status(err.status || 400).json({
        success: false,
        error: err.message,
        code: err.code,
        details: err.details,
      });
    }
  }));

  router.get('/order/:id/status', requireSession, asyncHandler(async (req, res) => {
    const status = getInvoiceStatus(native, req.params.id);
    res.json({ success: true, ...status });
  }));

  router.post('/invoice', requireIssuer, asyncHandler(async (req, res) => {
    const { orderId } = req.body || {};
    if (!orderId) return res.status(400).json({ success: false, error: 'orderId requerido' });
    try {
      const result = await createInvoiceForOrder(native, orderId, { user: req.session || null });
      if (result.success) return res.json(result);
      const status = result.uncertain ? 202 : (result.pending ? 409 : 502);
      return res.status(status).json(result);
    } catch (err) {
      logger.warn('[ARCA] Error facturando:', err.message);
      return res.status(err.status || 500).json({
        success: false,
        error: err.message,
        code: err.code,
        details: err.details,
      });
    }
  }));

  router.post('/invoice/:id/recover', requireIssuer, asyncHandler(async (req, res) => {
    try {
      const result = await recoverInvoice(native, req.params.id, { user: req.session || null });
      if (result.success) return res.json(result);
      const status = result.conflict ? 409 : (result.retryable ? 202 : 502);
      return res.status(status).json(result);
    } catch (err) {
      logger.warn('[ARCA] Error recuperando factura:', err.message);
      return res.status(err.status || 500).json({
        success: false,
        error: err.message,
        code: err.code,
        details: err.details,
      });
    }
  }));

  // GET /api/arca/invoice/:id/ticket — comprobante fiscal imprimible (solo autorizados)
  router.get('/invoice/:id/ticket', requireIssuer, asyncHandler(async (req, res) => {
    const invoice = getInvoiceById(native, req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, error: 'Factura fiscal no encontrada', code: 'ARCA_INVOICE_NOT_FOUND' });
    }
    if (invoice.estado !== 'authorized') {
      return res.status(409).json({
        success: false,
        error: `La factura no está autorizada (${invoice.estado})`,
        code: 'ARCA_NOT_AUTHORIZED',
      });
    }

    const order = native.prepare('SELECT * FROM orders WHERE id = ?').get(invoice.order_id);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Orden asociada no encontrada', code: 'ORDER_NOT_FOUND' });
    }
    const items = native.prepare(
      'SELECT name, price, qty, lineTotal FROM order_items WHERE order_id = ? AND (deleted IS NULL OR deleted = 0)'
    ).all(invoice.order_id);
    const restaurant = native.prepare(
      'SELECT restaurant_name, address, phone, ticketFooter FROM config WHERE id = 1'
    ).get() || {};
    const arca = getConfig(native);

    const ticket = buildFiscalTicket({ invoice, order, items, restaurant, arca });
    res.json({ success: true, invoice, html: ticket.html, data: ticket.data });
  }));

  return router;
};
