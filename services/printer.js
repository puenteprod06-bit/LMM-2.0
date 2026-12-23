'use strict';

// ============================================================
//  SERVICIO DE IMPRESIÓN — Motor ESC/POS + Fallback HTML
//  Soporta: USB (Epson TM-T20III), Red TCP/IP, Fallback web
//
//  Las comandas de cocina y bar salen por services/comandas.js;
//  acá queda el ticket de caja y la configuración por área.
// ============================================================

const logger = require('../logger');
const { sendTcp } = require('./comandas');
const { encode, escapeHtml } = require('./escpos-ticket');

// El USB directo es opcional: en Windows necesita un driver especial, por
// eso lo normal es usar la impresora instalada en Windows (type 'windows').
let EscposUSB;
try {
  EscposUSB = require('escpos-usb');
} catch (_) {
  logger.warn('🖨️  [Printer] escpos-usb no instalado — USB directo desactivado');
}

// ── Configuración por defecto ─────────────────────────────────
//   type: 'windows' → impresora instalada en Windows (printerName)
//   type: 'network' → impresora de red (ip, port)
//   type: 'usb'     → USB directo (usbId opcional)
const DEFAULT_PRINTER_CONFIG = {
  cocina: { type: 'usb', enabled: true, encoding: 'CP858' },
  bar:    { type: 'usb', enabled: true, encoding: 'CP858' },
  caja:   { type: 'usb', enabled: true, encoding: 'CP858' }
};

// PRINTER_CONFIG se inicializa con el default y se sobreescribe desde la DB al arrancar
let PRINTER_CONFIG = JSON.parse(JSON.stringify(DEFAULT_PRINTER_CONFIG));

function loadPrinterConfigFromDB(dbInstance) {
  try {
    const row = dbInstance.prepare('SELECT printer_config FROM config WHERE id = 1').get();
    if (row && row.printer_config) {
      const saved = JSON.parse(row.printer_config);
      for (const area of ['cocina', 'bar', 'caja']) {
        if (saved[area]) {
          PRINTER_CONFIG[area] = Object.assign({}, DEFAULT_PRINTER_CONFIG[area], saved[area]);
        }
      }
      logger.info('🖨️  [Printer] Config cargada desde DB ✓');
    } else {
      logger.info('🖨️  [Printer] Sin config en DB → usando defaults');
    }
  } catch (e) {
    logger.warn('🖨️  [Printer] Error cargando config desde DB:', e.message, '→ usando defaults');
  }
}

function getPrinterConfig() { return PRINTER_CONFIG; }
function getDefaultPrinterConfig() { return DEFAULT_PRINTER_CONFIG; }

// ── Helpers de formato ────────────────────────────────────────
function _padLine(left, right, width = 48) {
  const sp = width - left.length - right.length;
  return left + ' '.repeat(Math.max(1, sp)) + right;
}
function _center(text, width = 48) {
  const pad = Math.max(0, Math.floor((width - text.length) / 2));
  return ' '.repeat(pad) + text;
}
function _divider(c = '-', w = 48) { return c.repeat(w); }

// ── Texto plano ESC/POS para impresoras físicas ───────────────
function _buildEscposText(order, area, config = {}) {
  const W        = 48;
  const now      = new Date();
  const timeStr  = now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const dateStr  = now.toLocaleDateString('es-AR');
  const restaurant = config.restaurant_name || 'Restaurante';

  let headerLine;
  if (order.type === 'delivery') {
    headerLine = _center('*** DELIVERY ***', W);
  } else if (order.type === 'takeaway') {
    headerLine = _center('*** PARA LLEVAR ***', W);
  } else {
    const mesaVisual = order.tableNumber || order.tableId;
    headerLine = _center(`*** MESA ${mesaVisual} ***`, W);
  }

  const areaLabel = { cocina: '[ COCINA ]', bar: '[ BAR ]', caja: '[ CAJA ]' }[area] || `[ ${area.toUpperCase()} ]`;

  const items = (order.items || []).filter(i =>
    area === 'all' || area === 'caja' || (i.area || 'cocina').toLowerCase() === area.toLowerCase()
  );

  const itemLines = items.map(i => {
    const line = `  x${i.qty}  ${i.name.toUpperCase()}`;
    const note = i.note ? `      -> ${i.note}` : '';
    return note ? `${line}\n${note}` : line;
  }).join('\n');

  const customerLine = order.customer ? `Cliente: ${order.customer.toUpperCase()}\n` : '';

  return [
    _center(restaurant, W),
    _divider('-', W),
    _center(areaLabel, W),
    _divider('-', W),
    `Pedido #${order.id}`,
    headerLine,
    customerLine,
    `Fecha: ${dateStr}  Hora: ${timeStr}`,
    `Mozo: ${order.waiterName || 'Staff'}`,
    _divider('-', W),
    itemLines,
    _divider('=', W),
    ''
  ].join('\n');
}

// ── HTML para fallback web (impresión en navegador) ───────────
function buildTicketHTML(order, area, config = {}) {
  const now        = new Date();
  const timeStr    = now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const dateStr    = now.toLocaleDateString('es-AR');
  const currency   = config.currency || '$';
  const restaurant = config.restaurant_name || 'Restaurante';

  const areaColors = { cocina: '#e74c3c', bar: '#2980b9', caja: '#27ae60', all: '#2c3e50' };
  const areaColor  = areaColors[area] || '#333';
  const areaLabel  = { cocina: '🍳 COCINA', bar: '🍹 BAR', caja: '💰 CAJA', all: '📋 COMANDA' }[area] || area.toUpperCase();

  let encabezadoPrincipal = '';
  let colorFondoEtiqueta  = '#000';

  if (order.type === 'delivery') {
    encabezadoPrincipal = 'DELIVERY 🛵';
    colorFondoEtiqueta  = '#2b6cb0';
  } else if (order.type === 'takeaway') {
    encabezadoPrincipal = 'PARA LLEVAR 🥡';
    colorFondoEtiqueta  = '#c05621';
  } else {
    const mesaVisual = order.tableNumber || order.tableId;
    encabezadoPrincipal = `MESA ${escapeHtml(mesaVisual)}`;
    colorFondoEtiqueta  = '#000';
  }

  const items = (order.items || []).filter(item => {
    if (area === 'all' || area === 'caja') return true;
    return (item.area || 'cocina').toLowerCase() === area.toLowerCase();
  });

  if (items.length === 0 && area !== 'caja') return null;

  const itemsHTML = items.map(item => `
    <tr>
      <td colspan="2" style="padding:4px 0; font-size:15px; font-weight:700">
        ● x${escapeHtml(item.qty)} — ${escapeHtml(String(item.name || '').toUpperCase())}
        ${item.note ? '<br><span style="font-size:12px; font-weight:800; color:#000; display:block; padding:1px 0 2px 4px; letter-spacing:0.03em">&#8627; ' + escapeHtml(String(item.note).toUpperCase()) + '</span>' : ''}
      </td>
    </tr>`).join('');

  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Courier New', monospace; font-size:12px; color:#000; background:#fff; width:280px; padding:8px; }
  .header { text-align:center; margin-bottom:6px; }
  .restaurant { font-size:14px; font-weight:700; }
  .area-label { font-size:13px; font-weight:700; color:${areaColor}; border:1px solid ${areaColor}; border-radius:4px; display:inline-block; padding:2px 10px; margin:4px 0; }
  .order-id { font-size:16px; font-weight:900; margin:4px 0; }
  table { width:100%; border-collapse:collapse; }
  td { vertical-align:top; font-size:12px; }
  hr { border:none; border-top:1px dashed #999; margin:5px 0; }
  @media print { body { width:280px; } @page { margin:0; size:80mm auto; } }
</style>
</head><body>
<div class="header">
  <div class="restaurant">${escapeHtml(restaurant)}</div>
  <div class="area-label">${areaLabel}</div>
  <div class="order-id">Pedido #${escapeHtml(order.id)}</div>
  <div style="font-size:20px; font-weight:900; margin:5px 0; background: ${colorFondoEtiqueta}; color: #fff; display:inline-block; padding:5px 15px; border-radius: 5px; border:2px solid #000;">
    ${encabezadoPrincipal}
  </div>
  <div style="margin-top:5px;">${dateStr} — ${timeStr}</div>
  <div>Mozo: ${escapeHtml(order.waiterName || 'Staff')}</div>
  ${order.customer ? `<div style="font-weight:bold; margin-top:3px;">Cliente: ${escapeHtml(String(order.customer).toUpperCase())}</div>` : ''}
</div>
<hr>
<table>${itemsHTML}</table>
<hr>
</body></html>`;
}

// ── Impresión directa por USB ─────────────────────────────────
const usbIdOf = (d) => `${(d.deviceDescriptor?.idVendor || 0).toString(16)}:${(d.deviceDescriptor?.idProduct || 0).toString(16)}`.toUpperCase();

/** Envía bytes ESC/POS a la impresora USB del área (cfg.usbId) o a la primera. */
function sendUsb(buffer, cfg = {}) {
  return new Promise((resolve, reject) => {
    if (!EscposUSB) return reject(new Error('USB directo no disponible'));
    let device;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (device) device.close(); } catch { /* ya estaba cerrada */ }
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => finish(new Error('La impresora USB no responde')), 5000);
    try {
      const list = EscposUSB.findPrinter() || [];
      const chosen = cfg.usbId ? list.find((d) => usbIdOf(d) === String(cfg.usbId).toUpperCase()) : list[0];
      if (!chosen) return finish(new Error('No se encontró la impresora USB'));
      device = new EscposUSB(chosen);
      device.open((openErr) => {
        if (openErr) return finish(new Error(`USB: ${openErr.message}`));
        device.write(buffer, (writeErr) => finish(writeErr ? new Error(`USB: ${writeErr.message}`) : null));
      });
    } catch (err) {
      finish(new Error(`USB: ${err.message}`));
    }
  });
}

/** Texto plano → bytes con corte de papel (tickets de caja). */
const textToEscpos = (text) => Buffer.concat([
  Buffer.from([0x1b, 0x40, 0x1b, 0x74, 19]), encode(text), Buffer.from([0x0a, 0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0]),
]);

// ── printTicket: función principal ────────────────────────────
// Intenta impresora física primero; si falla → fallback HTML.
// Nunca lanza excepción (fire-and-forget seguro).
async function printTicket(order, area, config = {}) {
  const areas   = area === 'all' ? ['cocina', 'bar', 'caja'] : [area];
  const results = [];

  for (const a of areas) {
    const areaConfig = PRINTER_CONFIG[a] || {};
    const areaItems  = (order.items || []).filter(i =>
      a === 'all' || a === 'caja' || (i.area || 'cocina').toLowerCase() === a.toLowerCase()
    );
    if (areaItems.length === 0 && a !== 'caja') {
      results.push({ area: a, success: true, method: 'skipped' });
      continue;
    }
    const html = buildTicketHTML(order, a, config);
    if (html === null) {
      results.push({ area: a, success: true, method: 'skipped' });
      continue;
    }
    if (areaConfig.enabled) {
      const escText = _buildEscposText(order, a, config);
      try {
        if (areaConfig.type === 'usb') {
          await sendUsb(textToEscpos(escText), areaConfig);
          logger.info(`🖨️  [Printer] [${a}] ✓ USB`);
          results.push({ area: a, success: true, method: 'usb' });
          continue;
        }
        if (areaConfig.type === 'windows') {
          const system = require('./system-printer').getSystemPrinter();
          if (!system || !areaConfig.printerName) throw new Error('Falta elegir la impresora de Windows');
          const r = await system.print(html, areaConfig.printerName);
          if (!r || !r.success) throw new Error((r && r.errorType) || 'Windows no pudo imprimir');
          results.push({ area: a, success: true, method: 'windows' });
          continue;
        }
        if (areaConfig.type === 'network') {
          await sendTcp(textToEscpos(escText), areaConfig);
          logger.info(`🖨️  [Printer] [${a}] ✓ Network (${areaConfig.ip})`);
          results.push({ area: a, success: true, method: 'network' });
          continue;
        }
      } catch (hwErr) {
        logger.warn(`🖨️  [Printer] [${a}] Impresora física falló (${hwErr.message}) → fallback HTML`);
      }
    }
    if (!areaConfig.enabled) {
      results.push({ area: a, success: true, method: 'skipped' });
    } else {
      results.push({ area: a, success: true, method: 'fallback-web', html });
    }
  }
  return results;
}

// ── Anti-duplicado de impresión ───────────────────────────────
// Clave: String(orderId) → timestamp de primer registro
// TTL:   12 segundos (suficiente para cualquier round-trip)
const _printedOrderIds = new Map();

function _registerPrintJob(orderId) {
  if (!orderId) return;
  const key = String(orderId);
  if (_printedOrderIds.has(key)) return;
  _printedOrderIds.set(key, Date.now());
  setTimeout(() => _printedOrderIds.delete(key), 12000);
}

function _isPrintJobDuplicate(orderId) {
  if (!orderId) return false;
  const ts = _printedOrderIds.get(String(orderId));
  return !!ts && (Date.now() - ts) < 12000;
}

module.exports = {
  loadPrinterConfigFromDB,
  getPrinterConfig,
  getDefaultPrinterConfig,
  printTicket,
  buildTicketHTML,
  sendUsb,
  usbIdOf,
  _registerPrintJob,
  _isPrintJobDuplicate,
  EscposUSB: () => EscposUSB   // getter lazy para evitar problemas de referencia
};