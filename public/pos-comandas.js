// ============================================================
//  pos-comandas.js — Conectar cocina, bar e impresoras
//  Panel con el estado de cada área y avisos si algo se corta.
// ============================================================

const COMANDA_AREAS = { cocina: { label: 'Cocina', icon: 'skillet' }, bar: { label: 'Bar', icon: 'local_bar' } };
let _comandasPrinters = null;

const comandasIsOwner = () => typeof isOwner === 'function' && isOwner();

function comandaPrinterText(p) {
  if (!p.enabled) return 'Sin impresora';
  if (p.type === 'windows') return p.printerName || 'Falta elegir la impresora';
  if (p.type === 'network') return p.ip ? `Red: ${p.ip}` : 'Falta la dirección IP';
  return 'USB directo o impresora de esta PC';
}

function comandaCardHTML(a, urls) {
  const meta = COMANDA_AREAS[a.area];
  const url = urls[0] ? `${urls[0]}/${a.area}` : '';
  const problem = a.failed > 0 || (a.pending > 0 && a.last && a.last.error);
  return `<section class="cmd-card">
    <h4><span class="material-symbols-rounded">${meta.icon}</span> ${meta.label}</h4>
    <div class="cmd-row">
      <span class="cmd-dot ${a.screens ? 'is-on' : ''}"></span>
      <div><strong>Pantalla</strong><small>${a.screens ? `${a.screens} conectada${a.screens > 1 ? 's' : ''}` : 'Ninguna conectada'}</small></div>
      <button class="btn btn-sm btn-secondary" onclick="window.open('/${a.area}','_blank')">Abrir acá</button>
    </div>
    ${url ? `<div class="cmd-qr"><img src="/api/comandas/qr/${a.area}" alt="Código QR de ${meta.label}">
      <div>Desde un celular, tablet o PC conectado al mismo wifi, escaneá el código o abrí:<br><code>${escapeHtml(url)}</code></div></div>`
      : '<p class="cmd-note">Conectá esta PC a la red del local para usar otras pantallas.</p>'}
    <div class="cmd-row">
      <span class="cmd-dot ${problem ? 'is-bad' : a.printer.enabled ? 'is-on' : ''}"></span>
      <div><strong>Impresora</strong><small>${escapeHtml(comandaPrinterText(a.printer))}</small></div>
      ${comandasIsOwner() ? `<button class="btn btn-sm btn-secondary" onclick="testComandaPrinter('${a.area}')">Probar</button>` : ''}
    </div>
    ${problem ? `<div class="cmd-problem"><span>${a.pending + a.failed} comanda(s) sin imprimir. ${escapeHtml(a.last?.error || '')}</span>
      <button class="btn btn-sm btn-primary" onclick="retryComandas()">Reintentar</button></div>` : ''}
    ${comandasIsOwner() ? comandaConfigHTML(a) : ''}
  </section>`;
}

function comandaConfigHTML(a) {
  const p = a.printer;
  const type = p.enabled ? p.type : 'off';
  const option = (value, text) => `<option value="${value}" ${type === value ? 'selected' : ''}>${text}</option>`;
  const names = _comandasPrinters?.printers || [];
  const known = names.some((n) => n.name === p.printerName);
  return `<details class="cmd-config"><summary>Cambiar impresora</summary>
    <label>Conexión<select id="cmd-type-${a.area}" onchange="toggleComandaFields('${a.area}')">
      ${option('windows', 'Impresora instalada en Windows')}${option('network', 'Impresora de red (IP)')}${option('usb', 'USB directo')}${option('off', 'No imprimir')}
    </select></label>
    <label data-for="windows">Impresora<select id="cmd-name-${a.area}">
      ${!known ? `<option value="${escapeHtml(p.printerName)}">${escapeHtml(p.printerName || 'Elegir…')}</option>` : ''}
      ${names.map((n) => `<option value="${escapeHtml(n.name)}" ${n.name === p.printerName ? 'selected' : ''}>${escapeHtml(n.name)}</option>`).join('')}
    </select></label>
    <label data-for="network">Dirección IP<input id="cmd-ip-${a.area}" value="${escapeHtml(p.ip)}" placeholder="192.168.1.50" inputmode="decimal"></label>
    <label>Papel<select id="cmd-width-${a.area}"><option value="80">80 mm</option><option value="58" ${Number(p.width) === 58 ? 'selected' : ''}>58 mm</option></select></label>
    <button class="btn btn-sm btn-primary" onclick="saveComandaPrinter('${a.area}')">Guardar</button>
  </details>`;
}

function toggleComandaFields(area) {
  const select = document.getElementById(`cmd-type-${area}`);
  select.closest('details').querySelectorAll('[data-for]').forEach((el) => {
    el.style.display = el.dataset.for === select.value ? '' : 'none';
  });
}

async function openComandasPanel() {
  openModal('Cocina, bar e impresoras', '<div id="cmd-panel"><p class="cmd-note">Cargando…</p></div>',
    '<button class="btn btn-secondary" onclick="closeModal()">Cerrar</button>');
  if (comandasIsOwner()) {
    _comandasPrinters = await fetch('/api/comandas/impresoras').then((r) => r.json()).catch(() => null);
  }
  await refreshComandasPanel();
}

async function refreshComandasPanel() {
  const panel = document.getElementById('cmd-panel');
  if (!panel) return;
  try {
    const res = await fetch('/api/comandas/estado');
    if (!res.ok) throw new Error();
    const { areas, urls } = await res.json();
    panel.innerHTML = `<div class="cmd-grid">${areas.map((a) => comandaCardHTML(a, urls)).join('')}</div>`;
    if (comandasIsOwner()) areas.forEach((a) => toggleComandaFields(a.area));
  } catch {
    panel.innerHTML = '<p class="cmd-note">No se pudo leer el estado. Probá de nuevo.</p>';
  }
}

async function saveComandaPrinter(area) {
  const value = (id) => document.getElementById(`cmd-${id}-${area}`)?.value.trim() || '';
  const type = value('type');
  if (type === 'windows' && !value('name')) return toast('Elegí la impresora', 'warning');
  if (type === 'network' && !/^[\w.-]+$/.test(value('ip'))) return toast('Escribí la dirección IP de la impresora', 'warning');
  const config = type === 'off'
    ? { enabled: false }
    : { enabled: true, type, printerName: value('name'), ip: value('ip'), port: 9100, width: Number(value('width')) };
  const res = await fetch('/api/printer-config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: { [area]: config } }),
  });
  toast(res.ok ? 'Impresora guardada' : 'No se pudo guardar', res.ok ? 'success' : 'error');
  refreshComandasPanel();
}

async function testComandaPrinter(area) {
  toast('Enviando prueba…', 'info');
  const r = await fetch(`/api/comandas/probar/${area}`, { method: 'POST' }).then((x) => x.json()).catch(() => ({}));
  if (!r.success) return toast(r.error || 'No se pudo imprimir la prueba', 'error');
  toast(r.method === 'pc' ? 'Prueba enviada a la impresora de la PC' : 'Prueba enviada. Fijate si salió el papel.', 'success');
}

async function retryComandas() {
  await fetch('/api/comandas/reintentar', { method: 'POST' });
  toast('Reintentando…', 'info');
  setTimeout(refreshComandasPanel, 1500);
}

// Avisos: impresora que falla o pantalla que se desconecta.
function hookComandasSocket(socket) {
  socket.on('comanda:estado', refreshComandasPanel);
  socket.on('comanda:alerta', ({ tipo, area, orderId, final, error }) => {
    const label = COMANDA_AREAS[area]?.label || area;
    const text = tipo === 'pantalla'
      ? `Se desconectó la pantalla de ${label}`
      : `${label}: el pedido #${orderId} no se imprimió${final ? '' : ', sigo intentando'}. ${error || ''}`;
    toast(text, 'error');
    if (typeof addNotif === 'function') addNotif('⚠️', text, 'error');
    refreshComandasPanel();
  });
}

window.openKitchenDisplay = openComandasPanel;
