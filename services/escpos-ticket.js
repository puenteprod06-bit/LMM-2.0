'use strict';

// ============================================================
//  escpos-ticket.js — Arma la comanda en el idioma de las
//  impresoras térmicas (ESC/POS). Sin dependencias externas.
// ============================================================

const ESC = 0x1b;
const GS  = 0x1d;

// Página de códigos CP858 (la que traen casi todas las térmicas).
const CP858 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»' +
  '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈ€ÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0';
const CODE = new Map([...CP858].map((ch, i) => [ch, 0x80 + i]));

function encode(text) {
  const bytes = [];
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code === 0x0a || (code >= 0x20 && code < 0x7f)) bytes.push(code);
    else if (CODE.has(ch)) bytes.push(CODE.get(ch));
    else {
      const plain = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (/^[\x20-\x7e]+$/.test(plain)) bytes.push(...Buffer.from(plain, 'ascii'));
      // Emojis y símbolos que la impresora no tiene se omiten.
    }
  }
  return Buffer.from(bytes);
}

function wrap(text, width) {
  const lines = [];
  let line = '';
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    while (word.length > width) {
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const KIND_TITLE = {
  nueva: null,
  agregado: 'AGREGADO',
  cambio: 'CAMBIO EN EL PEDIDO',
  anulado: 'PEDIDO ANULADO',
  reimpresion: 'REIMPRESION',
  prueba: 'PRUEBA DE IMPRESORA',
};
const AREA_TITLE = { cocina: 'COCINA', bar: 'BAR', caja: 'CAJA' };

function placeOf(c) {
  if (c.type === 'delivery') return 'DELIVERY';
  if (c.type === 'takeaway' || c.type === 'rapida') return 'PARA LLEVAR';
  return `MESA ${c.table || '-'}`;
}

/** comanda: { orderId, area, kind, table, type, waiter, customer, createdAt, items:[{qty,name,note,action}] } */
function buildEscpos(comanda, { width = 48, copies = 1 } = {}) {
  const out = [];
  const raw  = (...bytes) => out.push(Buffer.from(bytes));
  const line = (text = '') => { out.push(encode(text)); raw(0x0a); };
  const size = (n) => raw(GS, 0x21, n);          // 0x00 normal · 0x11 doble
  const bold = (on) => raw(ESC, 0x45, on ? 1 : 0);
  const center = (on) => raw(ESC, 0x61, on ? 1 : 0);
  const rule = (ch = '-') => line(ch.repeat(width));
  const big = Math.floor(width / 2);

  const when = new Date(comanda.createdAt || Date.now());
  const hour = when.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });

  raw(ESC, 0x40);            // reiniciar
  raw(ESC, 0x74, 19);        // CP858
  center(true);
  bold(true);
  line(AREA_TITLE[comanda.area] || String(comanda.area).toUpperCase());
  if (KIND_TITLE[comanda.kind]) { size(0x11); wrap(KIND_TITLE[comanda.kind], big).forEach(line); }
  size(0x11);
  wrap(placeOf(comanda), big).forEach(line);
  size(0x00);
  bold(false);
  line(`Pedido #${comanda.orderId}   ${hour}`);
  if (comanda.waiter) line(`Atiende: ${comanda.waiter}`);
  if (comanda.customer) wrap(`Cliente: ${comanda.customer}`, width).forEach(line);
  center(false);
  rule('=');
  for (const it of comanda.items || []) {
    const mark = it.action === 'quitar' ? 'NO VA: ' : '';
    bold(true);
    size(0x11);
    wrap(`${mark}${it.qty} x ${it.name}`, big).forEach(line);
    size(0x00);
    bold(false);
    if (it.note) { bold(true); wrap(`>> ${it.note}`, width).forEach(line); bold(false); }
  }
  rule('=');
  raw(ESC, 0x64, 4);         // avanzar papel
  raw(GS, 0x56, 0x42, 0x00); // cortar

  const ticket = Buffer.concat(out);
  return Buffer.concat(Array(Math.min(5, Math.max(1, Number(copies) || 1))).fill(ticket));
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** La misma comanda para impresoras instaladas en Windows. */
function buildHtml(comanda, { width = 48 } = {}) {
  const mm = width <= 32 ? 48 : 72;
  const when = new Date(comanda.createdAt || Date.now());
  const hour = when.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const kind = KIND_TITLE[comanda.kind];
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><style>
  *{margin:0;padding:0;box-sizing:border-box}
  @page{margin:0}
  body{width:${mm}mm;padding:2mm;font-family:Arial,Helvetica,sans-serif;color:#000;font-size:13px}
  .c{text-align:center}.area{font-weight:700;letter-spacing:.12em}
  .kind{font-size:20px;font-weight:800;border:2px solid #000;padding:2px 0;margin:4px 0}
  .place{font-size:26px;font-weight:800;line-height:1.1}
  hr{border:0;border-top:2px solid #000;margin:6px 0}
  .it{font-size:19px;font-weight:700;line-height:1.2;margin:5px 0}
  .no{text-decoration:line-through}.note{font-size:15px;font-weight:700;padding-left:6px}
</style></head><body>
<div class="c"><div class="area">${escapeHtml(AREA_TITLE[comanda.area] || comanda.area)}</div>
${kind ? `<div class="kind">${escapeHtml(kind)}</div>` : ''}
<div class="place">${escapeHtml(placeOf(comanda))}</div>
<div>Pedido #${escapeHtml(comanda.orderId)} &nbsp; ${hour}</div>
${comanda.waiter ? `<div>Atiende: ${escapeHtml(comanda.waiter)}</div>` : ''}
${comanda.customer ? `<div>Cliente: ${escapeHtml(comanda.customer)}</div>` : ''}</div>
<hr>
${(comanda.items || []).map((it) => `<div class="it">${it.action === 'quitar' ? 'NO VA: ' : ''}<span class="${it.action === 'quitar' ? 'no' : ''}">${escapeHtml(it.qty)} x ${escapeHtml(it.name)}</span></div>${it.note ? `<div class="note">&raquo; ${escapeHtml(it.note)}</div>` : ''}`).join('')}
<hr></body></html>`;
}

module.exports = { buildEscpos, buildHtml, encode, wrap, placeOf, escapeHtml };
