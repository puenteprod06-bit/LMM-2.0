/**
 * Regresiones del rediseño de Cocina / Bar: consola KDS oscura/dorada con
 * métricas por área, sin cambiar filtros, estados ni acciones de comanda.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const COCINA_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-cocina.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

function loadRenderKitchen() {
  const start = COCINA_SRC.indexOf('function renderKitchen(){');
  const end = COCINA_SRC.indexOf('async function bulkUpdateKitchenStatus(', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return COCINA_SRC.slice(start, end);
}

const RENDER_KITCHEN_SRC = loadRenderKitchen();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function makeHarness() {
  let html = '';
  const now = Date.now();
  const ctx = {
    Date,
    escapeHtml,
    S: {
      orders: [
        {
          id: 101,
          createdAt: now - 16 * 60000,
          type: 'dine-in',
          tableId: 7,
          status: 'pending',
          items: [
            { id: 1, name: '<Hamburguesa> & Queso', qty: 2, note: 'Sin <cebolla>', area: 'cocina', status: 'pending' },
            { id: 2, name: 'Cerveza', qty: 1, note: '', area: 'bar', status: 'preparing' },
          ],
        },
        {
          id: 102,
          createdAt: now - 3 * 60000,
          type: 'takeaway',
          status: 'ready',
          items: [
            { id: 3, name: 'Pizza', qty: 1, note: '', area: 'cocina', status: 'ready' },
          ],
        },
      ],
      tables: [{ id: 7, numero: 7 }],
    },
    window: {
      _kitchenAreaFilter: 'todas',
      _kitchenStatusFilter: 'all',
      _kitchenCardCollapsed: {},
    },
    document: {
      getElementById(id) {
        if (id !== 'content') throw new Error(`Unexpected element: ${id}`);
        return {
          set innerHTML(value) { html = value; },
        };
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${RENDER_KITCHEN_SRC}\nthis.renderKitchen=renderKitchen;`, ctx);
  return {
    ctx,
    render: ctx.renderKitchen,
    html: () => html,
  };
}

describe('Consola de Cocina / Bar', () => {
  test('dibuja métricas por área y mantiene los filtros activos', () => {
    const { render, html } = makeHarness();
    render();

    expect(html()).toContain('class="kds-console"');
    expect(html()).toContain('<strong>1</strong><span>Pendientes</span>');
    expect(html()).toContain('<strong>1</strong><span>En fuego</span>');
    expect(html()).toContain('<strong>1</strong><span>Listos</span>');
    expect(html()).toContain('class="kds-area-btn is-active" onclick="window._kitchenAreaFilter=\'todas\'; render()"');
    expect(html()).toContain('class="kds-status-btn is-active" onclick="window._kitchenStatusFilter=\'all\'; render()"');
    expect(html()).toContain("window._kitchenAreaFilter='cocina'; render()");
    expect(html()).toContain("window._kitchenAreaFilter='bar'; render()");
  });

  test('cada comanda conserva mesa, timer, area, notas escapadas y acciones originales', () => {
    const { render, html } = makeHarness();
    render();

    expect(html()).toContain('class="kitchen-card kds-card kds-card--bar kds-blink"');
    expect(html()).toContain('class="kds-card__rail"');
    expect(html()).toContain('class="kds-card__place"><span class="kds-card__place-label">Mesa</span><strong class="kds-card__table-num">7</strong></span>');
    expect(html()).toContain('class="timer kds-card__timer" style="margin:0">16m</span>');
    expect(html()).toContain('class="kds-card__num">#101</span>');
    expect(html()).toContain('class="ki-name kds-item__name">&lt;Hamburguesa&gt; &amp; Queso</span>');
    expect(html()).toContain('class="kds-item__note">📝 Sin &lt;cebolla&gt;</div>');
    expect(html()).toContain('class="badge badge-orange kds-item__area kds-item__area--cocina">COCINA</span>');
    expect(html()).toContain('class="badge badge-blue kds-item__area kds-item__area--bar">BAR</span>');
    expect(html()).toContain("onclick=\"updateItemStatus(101, 1, 'preparing')\"");
    expect(html()).toContain("onclick=\"updateItemStatus(101, 2, 'ready')\"");
    expect(html()).toContain("onclick=\"bulkUpdateKitchenStatus(101, 'todas', 'preparing')\"");
    expect(html()).toContain('class="ki-btn ki-btn-done kds-item__btn kds-item__btn--done" title="Hecho" disabled');
    expect(html()).toContain("onclick=\"confirmDialog('Cancelar Pedido','¿Seguro que querés cancelar este pedido?',()=>updOrderSt(101,'cancelled'),{danger:true,confirmText:'Sí, cancelar'})\"");
    expect(html()).toContain('class="kds-card__place">TAKEAWAY</span>');
  });

  test('el filtro por bar oculta ítems de cocina y recalcula las métricas', () => {
    const { ctx, render, html } = makeHarness();
    ctx.window._kitchenAreaFilter = 'bar';
    render();

    expect(html()).toContain('class="kds-area-btn kds-area-btn--bar is-active"');
    expect(html()).toContain('<strong>0</strong><span>Pendientes</span>');
    expect(html()).toContain('<strong>1</strong><span>En fuego</span>');
    expect(html()).toContain('<strong>0</strong><span>Listos</span>');
    expect(html()).toContain("onclick=\"updateItemStatus(101, 2, 'ready')\"");
    expect(html()).not.toContain("onclick=\"updateItemStatus(101, 1,");
    expect(html()).not.toContain("onclick=\"updateItemStatus(102, 3,");
  });

  test('el filtro por estado y el colapso siguen funcionando igual', () => {
    const ready = makeHarness();
    ready.ctx.window._kitchenStatusFilter = 'ready';
    ready.render();
    expect(ready.html()).toContain('class="kds-card__num">#102</span>');
    expect(ready.html()).not.toContain('class="kds-card__num">#101</span>');

    const collapsed = makeHarness();
    collapsed.ctx.window._kitchenCardCollapsed = { 101: true };
    collapsed.render();
    expect(collapsed.html()).toContain('class="kds-card__summary">2 items · 0✓</span>');
    expect(collapsed.html()).not.toContain("onclick=\"updateItemStatus(101, 1,");
  });

  test('el estado sin comandas usa el nuevo estado vacío', () => {
    const { ctx, render, html } = makeHarness();
    ctx.S.orders = [];
    render();
    expect(html()).toContain('class="kitchen-empty-state kds-empty"');
    expect(html()).toContain('Sin comandas en este filtro');
  });

  test('la pantalla completa conserva los ids de sync y usa el nuevo estilo', () => {
    const displayStart = COCINA_SRC.indexOf('function renderKitchenDisplay(){');
    expect(displayStart).toBeGreaterThan(-1);
    const displayEnd = COCINA_SRC.indexOf('setInterval(n,3e4)', displayStart);
    const wrapper = COCINA_SRC.slice(displayStart, displayEnd);

    expect(wrapper).toContain('class="kds-display"');
    expect(wrapper).toContain('class="kds-display__header"');
    expect(wrapper).toContain('id="kd-rest-name"');
    expect(wrapper).toContain('id="kd-pending"');
    expect(wrapper).toContain('id="kd-preparing"');
    expect(wrapper).toContain('id="kd-ready"');
    expect(wrapper).toContain('id="kd-clock"');
    expect(wrapper).toContain('id="kd-filters"');
    expect(wrapper).toContain('id="content"');
    expect(wrapper).not.toContain('🧑‍🍳');
  });

  test('el CSS propio cubre consola, comandas y pantalla completa', () => {
    expect(CSS_SRC).toContain('.kds-console{');
    expect(CSS_SRC).toContain('.kds-console__metric--pending strong{');
    expect(CSS_SRC).toContain('.kitchen-grid.kds-grid{');
    expect(CSS_SRC).toContain('.kitchen-card.kds-card{');
    expect(CSS_SRC).toContain('.kds-card__rail{');
    expect(CSS_SRC).toContain('.kitchen-item.kds-item{');
    expect(CSS_SRC).toContain('.kds-item__btn--prep{');
    expect(CSS_SRC).toContain('.kds-bulk--ready{');
    expect(CSS_SRC).toContain('.kds-display__header{');
    expect(CSS_SRC).toContain('.kds-card__place-label{');
    expect(CSS_SRC).toContain('.kds-card__table-num{');
    expect(CSS_SRC).toMatch(/\.kds-card__table-num\{[\s\S]*?font-size:2rem/);
    // "Mesa" y el número deben tener el mismo tamaño.
    expect(CSS_SRC).toMatch(/\.kds-card__place-label\{[\s\S]*?font-size:2rem/);
    // Los productos van a la izquierda: la regla vieja traía flex-direction:column
    // y align-items:center, que centraba cada producto dentro de la comanda.
    expect(CSS_SRC).toMatch(/\.kitchen-item\.kds-item\{[\s\S]*?flex-direction:row/);
    expect(CSS_SRC).toMatch(/\.kitchen-item\.kds-item\{[\s\S]*?text-align:left/);
    expect(CSS_SRC).toContain('@keyframes kds-card-alert{');
  });
});
