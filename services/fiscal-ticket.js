'use strict';

// ============================================================
//  fiscal-ticket.js
//  Comprobante fiscal imprimible (ticket 80mm) para una factura
//  ARCA ya autorizada. No emite: sólo renderiza datos persistidos.
//
//  Incluye los datos mínimos de la Factura B:
//  emisor, punto de venta, número, fecha, receptor (consumidor
//  final), detalle, importes, CAE, vencimiento de CAE y QR ARCA.
// ============================================================

const qrImage = require('qr-image');

const CbteLabel = {
  1: 'FACTURA A',
  6: 'FACTURA B',
  11: 'FACTURA C',
  3: 'NOTA DE CRÉDITO A',
  8: 'NOTA DE CRÉDITO B',
  13: 'NOTA DE CRÉDITO C',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(value) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function padNumber(value, length) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.padStart(length, '0').slice(-length);
}

function formatCuit(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length !== 11) return digits || '-';
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}

function formatDate(value) {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatDateTime(value) {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return `${formatDate(date)} ${date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`;
}

function formatCaeVto(value) {
  const raw = String(value ?? '').replace(/\D/g, '');
  if (raw.length === 8) return `${raw.slice(6, 8)}/${raw.slice(4, 6)}/${raw.slice(0, 4)}`;
  return formatDate(value);
}

function readRequest(invoice) {
  try {
    const parsed = JSON.parse(invoice?.request_json || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function invoiceItems(invoice, orderItems = []) {
  const request = readRequest(invoice).request || {};
  const fiscalItems = Array.isArray(request.items) ? request.items : [];
  if (fiscalItems.length) {
    return fiscalItems.map((item) => ({
      qty: Number(item.qty) > 0 ? Number(item.qty) : 1,
      description: String(item.descripcion || 'Ítem'),
      total: Number(item.total) || 0,
    }));
  }
  return (Array.isArray(orderItems) ? orderItems : []).map((item) => ({
    qty: Number(item.qty) || 1,
    description: String(item.name || 'Ítem'),
    total: Number(item.lineTotal) || (Number(item.price) || 0) * (Number(item.qty) || 0),
  }));
}

function buildQrSvg(url) {
  if (!url) return '';
  try {
    return qrImage.imageSync(String(url), { type: 'svg', size: 3, margin: 0 }).toString('utf8');
  } catch {
    return '';
  }
}

function buildFiscalTicket({ invoice, order = {}, items = [], restaurant = {}, arca = {} }) {
  const request = readRequest(invoice).request || {};
  const cbteTipo = Number(invoice?.cbte_tipo) || 6;
  const cbteLabel = CbteLabel[cbteTipo] || `COMPROBANTE ${cbteTipo}`;
  const ptoVta = padNumber(invoice?.pto_vta ?? arca.ptoVta, 5);
  const cbteNro = padNumber(invoice?.cbte_nro, 8);
  const total = Number(invoice?.total) || Number(order?.total) || 0;
  const neto = Number(invoice?.neto);
  const iva = Number(invoice?.iva);
  const issuedAt = invoice?.issued_at || invoice?.created_at;
  const fecha = request.fecha ? formatDate(request.fecha) : formatDate(issuedAt);
  const qrUrl = invoice?.qr_url || '';
  const qrSvg = buildQrSvg(qrUrl);
  const emisorName = restaurant.restaurant_name || 'La Mente Maestra';
  const emisorAddress = restaurant.address || '';
  const emisorPhone = restaurant.phone || '';
  const condicionIva = arca.condicionIva || '';
  const ingresosBrutos = arca.ingresosBrutos || '';
  const inicioActividades = arca.inicioActividades || '';
  const footer = restaurant.ticketFooter || '';

  const itemRows = invoiceItems(invoice, items).map((item) => `
      <tr>
        <td class="qty">${escapeHtml(item.qty)}</td>
        <td class="desc">${escapeHtml(item.description)}</td>
        <td class="amount">${money(item.total)}</td>
      </tr>`).join('');

  const ivaRows = Number.isFinite(iva) && iva > 0
    ? `<div class="row"><span>IVA 21%</span><span>${money(iva)}</span></div>`
    : '';
  const netoRow = Number.isFinite(neto) && neto > 0
    ? `<div class="row"><span>Neto gravado</span><span>${money(neto)}</span></div>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${escapeHtml(cbteLabel)} ${ptoVta}-${cbteNro}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Courier New", Courier, monospace; color: #000; background: #fff; width: 72mm; padding: 2mm 1mm; font-size: 11px; line-height: 1.35; }
  .center { text-align: center; }
  .emisor { font-size: 14px; font-weight: 900; letter-spacing: .3px; }
  .muted { font-size: 10px; color: #222; }
  .cbte { border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 5px 0; margin: 6px 0; }
  .cbte-title { font-size: 17px; font-weight: 900; letter-spacing: .5px; }
  .cbte-code { font-size: 10px; font-weight: 700; margin-top: 2px; }
  .row { display: flex; justify-content: space-between; gap: 6px; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0; }
  th { font-size: 9px; text-align: left; border-bottom: 1px solid #000; padding-bottom: 2px; }
  td { font-size: 11px; padding: 2px 0; vertical-align: top; }
  td.qty { width: 14%; }
  td.desc { width: 62%; word-break: break-word; }
  td.amount { width: 24%; text-align: right; white-space: nowrap; }
  .totals { border-top: 1px dashed #000; margin-top: 4px; padding-top: 4px; }
  .total { font-size: 15px; font-weight: 900; }
  .fiscal { border-top: 1px dashed #000; margin-top: 6px; padding-top: 5px; text-align: center; }
  .cae { font-size: 11px; font-weight: 700; }
  .qr { margin: 4px auto 2px; width: 29mm; height: 29mm; }
  .qr svg { width: 100%; height: 100%; }
  .footer { margin-top: 6px; text-align: center; font-size: 10px; }
</style>
</head>
<body>
  <div class="center">
    <div class="emisor">${escapeHtml(emisorName)}</div>
    ${emisorAddress ? `<div class="muted">${escapeHtml(emisorAddress)}</div>` : ''}
    ${emisorPhone ? `<div class="muted">Tel: ${escapeHtml(emisorPhone)}</div>` : ''}
    <div class="muted">CUIT: ${escapeHtml(formatCuit(arca.cuit))}</div>
    ${condicionIva ? `<div class="muted">Condición IVA: ${escapeHtml(condicionIva)}</div>` : ''}
    ${ingresosBrutos ? `<div class="muted">Ingresos Brutos: ${escapeHtml(ingresosBrutos)}</div>` : ''}
    ${inicioActividades ? `<div class="muted">Inicio de actividades: ${escapeHtml(inicioActividades)}</div>` : ''}
  </div>

  <div class="cbte center">
    <div class="cbte-title">${escapeHtml(cbteLabel)}</div>
    <div class="cbte-code">Cód. ${String(cbteTipo).padStart(2, '0')}</div>
    <div>Punto de Venta: ${escapeHtml(ptoVta)} &nbsp; Comp. Nro: ${escapeHtml(cbteNro)}</div>
    <div>Fecha: ${escapeHtml(fecha)}</div>
  </div>

  <div>
    <div class="row"><span>Receptor</span><span>Consumidor Final</span></div>
    <div class="row"><span>Doc.</span><span>99 - 0</span></div>
  </div>

  <table>
    <thead>
      <tr><th>Cant.</th><th>Descripción</th><th style="text-align:right">Importe</th></tr>
    </thead>
    <tbody>${itemRows}
    </tbody>
  </table>

  <div class="totals">
    ${netoRow}
    ${ivaRows}
    <div class="row total"><span>TOTAL</span><span>$ ${money(total)}</span></div>
  </div>

  <div class="fiscal">
    ${qrSvg ? `<div class="qr">${qrSvg}</div>` : ''}
    ${qrUrl ? `<div class="muted" style="word-break:break-all">${escapeHtml(qrUrl)}</div>` : ''}
    <div class="cae">CAE Nº: ${escapeHtml(invoice?.cae || '-')}</div>
    <div class="cae">Fecha Vto. CAE: ${escapeHtml(formatCaeVto(invoice?.cae_vto))}</div>
    <div class="muted">Comprobante autorizado por ARCA</div>
  </div>

  ${footer ? `<div class="footer">${escapeHtml(footer)}</div>` : ''}
</body>
</html>`;

  return {
    html,
    data: {
      cbteTipo,
      cbteLabel,
      ptoVta,
      cbteNro,
      fecha,
      total,
      neto: Number.isFinite(neto) ? neto : 0,
      iva: Number.isFinite(iva) ? iva : 0,
      cae: invoice?.cae || null,
      caeVto: invoice?.cae_vto || null,
      qrUrl: qrUrl || null,
      emisor: {
        name: emisorName,
        cuit: arca.cuit || '',
        address: emisorAddress,
        phone: emisorPhone,
        condicionIva,
      },
    },
  };
}

module.exports = { buildFiscalTicket, escapeHtml, money, formatCuit, formatCaeVto };
