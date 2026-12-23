// Panel de agentes de inteligencia local (solo lectura).
const AGENTS_UI = [
  { name: 'pedido_sugerido', label: 'Pedido sugerido', icon: 'shopping_cart', priority: 'alta', desc: 'Qué comprar para la semana, según tu stock y lo que vendés.' },
  { name: 'costo_por_plato', label: 'Costo por plato', icon: 'restaurant_menu', priority: 'alta', desc: 'Cuánto te cuesta y cuánto te deja cada plato.' },
  { name: 'demanda', label: 'Demanda', icon: 'trending_up', priority: 'media', desc: 'Cuánto vas a vender cada día de la próxima semana.' },
  { name: 'turnos', label: 'Turnos', icon: 'calendar_month', priority: 'media', desc: 'A quién poner cada día, según el trabajo esperado.' },
  { name: 'comisiones_delivery', label: 'Comisiones delivery', icon: 'moped', priority: 'media', desc: 'Cuánto te deja el delivery después de la comisión.' }
];

function agentsPriorityLabel(p) {
  return { alta: 'ALTA', media: 'MEDIA', baja: 'BAJA' }[p] || String(p || '').toUpperCase();
}

function agentsHallazgoHTML(h) {
  if (!h || typeof h !== 'object') return '';
  const tipo = escapeHtml(String(h.tipo || 'info'));
  const detalle = escapeHtml(String(h.detalle || ''));
  const fuente = h.fuente ? `<span class="agent-hallazgo__fuente">${escapeHtml(String(h.fuente))}</span>` : '';
  return `<li class="agent-hallazgo agent-hallazgo--${tipo}">
    <span class="agent-hallazgo__tipo">${tipo}</span>
    <span class="agent-hallazgo__detalle">${detalle}</span>
    ${fuente}
  </li>`;
}

function agentsResultHTML(result) {
  if (!result) return '<p class="agent-result__empty">Ejecutá un agente para ver sus hallazgos.</p>';
  const estado = escapeHtml(String(result.estado || 'ok'));
  const hallazgos = Array.isArray(result.hallazgos) && result.hallazgos.length
    ? `<ul class="agent-hallazgos">${result.hallazgos.map(agentsHallazgoHTML).join('')}</ul>`
    : '<p class="agent-result__empty">Sin hallazgos.</p>';
  return `<div class="agent-result__head">
      <span class="agent-result__agent">${escapeHtml(AGENTS_UI.find((a) => a.name === result.agente)?.label || String(result.agente || ''))}</span>
      <span class="agent-result__estado agent-result__estado--${estado}">${estado === 'warning' ? 'para revisar' : 'todo bien'}</span>
      <span class="agent-result__time">${escapeHtml(result.generado ? new Date(result.generado).toLocaleString('es-AR') : '')}</span>
    </div>
    <p class="agent-result__resumen">${escapeHtml(String(result.resumen || ''))}</p>
    ${hallazgos}
    <div class="agent-help">
      <span>¿Querés que lo resolvamos juntos?</span>
      <button class="agent-help__btn" onclick="askAgentHelp('${escapeHtml(String(result.agente || ''))}')">
        <span class="material-symbols-rounded">chat</span> Quiero que me ayuden con esto
      </button>
    </div>`;
}

// Abre WhatsApp con un mensaje escrito. No manda datos del negocio: el
// dueño ve el texto y decide si lo envía.
function askAgentHelp(name) {
  const agent = AGENTS_UI.find((a) => a.name === name);
  openWhatsAppHelp(`Hola, uso La Mente Maestra y quiero ayuda con ${agent ? agent.label.toLowerCase() : 'mi local'}.`);
}

async function renderAgents() {
  $('content').innerHTML = `
    <div class="agents-console">
      <header class="agents-hero">
        <div>
          <span class="agents-hero__eyebrow">Análisis en tu PC · solo lectura</span>
          <h1>Agentes de La Mente Maestra</h1>
          <p id="agents-note">Analizá la base actual sin modificar ventas, precios ni stock.</p>
        </div>
        <span class="material-symbols-rounded agents-hero__icon">smart_toy</span>
      </header>
      <div class="agents-grid" id="agents-grid">
        ${AGENTS_UI.map(a => `<article class="agent-card" data-agent="${a.name}">
          <div class="agent-card__top">
            <span class="material-symbols-rounded agent-card__icon">${a.icon}</span>
            <span class="agent-card__priority agent-card__priority--${a.priority}">${agentsPriorityLabel(a.priority)}</span>
          </div>
          <h2>${escapeHtml(a.label)}</h2>
          <p>${escapeHtml(a.desc)}</p>
          ${a.name === 'comisiones_delivery' ? `<label class="agent-card__field">Comisión de tu app
            <input id="agent-comision" type="number" min="0" max="99" inputmode="decimal" placeholder="30"> %</label>` : ''}
          <button class="agent-card__btn" onclick="runAgentUI('${a.name}', this)">
            <span class="material-symbols-rounded">play_arrow</span> EJECUTAR
          </button>
        </article>`).join('')}
      </div>
      <section class="agent-result" id="agent-result">
        ${agentsResultHTML(null)}
      </section>
    </div>`;

  try {
    const res = await fetch('/api/agents');
    if (!res.ok) throw new Error('No autorizado');
    const data = await res.json();
    const note = $('agents-note');
    if (note && Array.isArray(data.agents) && data.agents.length) {
      note.textContent = `${data.agents.length} agentes disponibles · análisis sobre la base local, sin escrituras.`;
    }
  } catch (e) {
    const note = $('agents-note');
    if (note) note.textContent = 'Los agentes están disponibles solo para el propietario.';
  }
}

async function runAgentUI(name, btn) {
  const resultBox = $('agent-result');
  if (resultBox) resultBox.innerHTML = '<p class="agent-result__empty">Analizando…</p>';

  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-running');
  }

  try {
    const comision = name === 'comisiones_delivery' ? ($('agent-comision')?.value || '') : '';
    const res = await fetch(`/api/agents/${encodeURIComponent(name)}` + (comision ? `?comision=${encodeURIComponent(comision)}` : ''));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (resultBox) resultBox.innerHTML = agentsResultHTML(data);
    toast('Análisis listo', 'success');
  } catch (e) {
    if (resultBox) resultBox.innerHTML = `<p class="agent-result__empty agent-result__empty--error">${escapeHtml(String(e.message || 'Error'))}</p>`;
    toast(`No se pudo ejecutar ${name}: ${e.message || 'error'}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('is-running');
    }
  }
}

function goToAgents() {
  if (typeof window.canAccess === 'function' && !window.canAccess('agents')) {
    if (typeof toast === 'function') toast('Los agentes están disponibles solo para el propietario', 'error');
    return;
  }
  updateState('currentPage', 'agents', 'agents-topbar');
  render();
}

window.renderAgents = renderAgents;
window.runAgentUI = runAgentUI;
window.askAgentHelp = askAgentHelp;
window.goToAgents = goToAgents;
