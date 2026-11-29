/**
 * Regresiones del rediseño de Mesas: cada card dibuja un miniplano con
 * sillas según la capacidad, usando el mismo vidrio oscuro/dorado del Menú.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const TABLES_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'tables-zones-module.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

function loadBuildTableCard() {
  const start = TABLES_SRC.indexOf('function buildTableCard');
  const end = TABLES_SRC.indexOf('function buildZoneHeader', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const ctx = {
    Date,
    localStorage: { getItem: () => null },
    statusSpecialBg: {},
    statusSpecialBorder: {},
    S: {
      orders: [
        { id: 101, tableId: 2, total: 250, items: [{ name: '<Pizza> & Queso', qty: 2 }] },
        { id: 102, tableId: 3, total: 180, items: [{ name: 'Hamburguesa', qty: 1 }] },
      ],
    },
    escapeHtml: (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    fmt: (value) => `$ ${value}`,
    groupCartItems: (items) => {
      const groups = new Map();
      (items || []).forEach((item, index) => {
        const key = [item.itemType, item.origId ?? item.id, item.price, item.note || ''].join('|');
        const group = groups.get(key);
        if (group) {
          group.qty += Number(item.qty) || 0;
        } else {
          groups.set(key, { name: item.name, price: item.price, qty: Number(item.qty) || 0, note: item.note || '' });
        }
      });
      return [...groups.values()];
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${TABLES_SRC.slice(start, end)}\nthis.buildTableCard = buildTableCard;`, ctx);
  return { buildTableCard: ctx.buildTableCard, ctx };
}

function countChairs(html) {
  return (html.match(/class="table-miniplan__chair"/g) || []).length;
}

describe('Miniplano de Mesas', () => {
  const { buildTableCard, ctx } = loadBuildTableCard();

  test('cada mesa lleva un miniplano con el número dentro de la superficie', () => {
    const html = buildTableCard({ id: 7, numero: 7, capacity: 4, status: 'free', zona: 'Salón' });
    expect(html).toContain('class="table-miniplan"');
    expect(html).toContain('aria-label="Mesa 7, 4 lugares"');
    expect(html).toContain('<div class="table-miniplan__surface"><span class="tnum">7</span>');
    expect(html).not.toContain('      <div class="tnum">');
    expect(html).toContain('class="table-card status-free mm-draggable"');
  });

  test('los estados separan libre/ocupado y marcan las mesas inutilizables', () => {
    const free = buildTableCard({ id: 1, numero: 1, capacity: 4, status: 'free' });
    const occupied = buildTableCard({ id: 2, numero: 2, capacity: 4, status: 'occupied' });
    const billing = buildTableCard({ id: 3, numero: 3, capacity: 4, status: 'billing' });
    const blocked = buildTableCard({ id: 4, numero: 4, capacity: 4, status: 'blocked' });
    const maintenance = buildTableCard({ id: 5, numero: 5, capacity: 4, status: 'maintenance' });

    expect(free).toContain('table-card status-free mm-draggable');
    expect(free).not.toContain('is-unusable');
    expect(occupied).toContain('table-card status-occupied mm-draggable');
    expect(billing).toContain('table-card status-billing mm-draggable');
    expect(blocked).toContain('table-card status-blocked mm-draggable is-unusable');
    expect(maintenance).toContain('table-card status-maintenance mm-draggable is-unusable');
  });

  test('el número de sillas sigue la capacidad y se limita a 12', () => {
    expect(countChairs(buildTableCard({ id: 1, numero: 1, capacity: 2, status: 'free' }))).toBe(2);
    expect(countChairs(buildTableCard({ id: 2, numero: 2, capacity: 4, status: 'occupied' }))).toBe(4);
    expect(countChairs(buildTableCard({ id: 3, numero: 3, capacity: 6, status: 'billing' }))).toBe(6);
    const big = buildTableCard({ id: 4, numero: 4, capacity: 14, status: 'free' });
    expect(countChairs(big)).toBe(12);
    expect(big).toContain('class="table-miniplan__more">+2</span>');
  });

  test('las sillas se posicionan alrededor de la mesa con CSS variables', () => {
    const html = buildTableCard({ id: 5, numero: 5, capacity: 4, status: 'free' });
    expect(html).toMatch(/class="table-miniplan__chair" style="--x:[\d.]+%;--y:[\d.]+%;--r:-?\d+deg"/);
    expect((html.match(/--r:/g) || []).length).toBe(4);
  });

  test('el botón NUEVA MESA usa el mismo estilo que el Menú', () => {
    expect(TABLES_SRC).toContain('class="menu-action-btn menu-action-btn--new" onclick="addTable()"');
  });

  test('el CSS mantiene el vidrio oscuro/dorado y los acentos por estado', () => {
    expect(CSS_SRC).toContain('.table-card:not(.is-caja){');
    expect(CSS_SRC).toContain('background:linear-gradient(160deg,var(--table-bg-a),var(--table-bg-b))!important');
    expect(CSS_SRC).toContain('.table-miniplan__surface{');
    expect(CSS_SRC).toContain('.table-miniplan__chair{');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-free,');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-occupied{');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-billing{');
    expect(CSS_SRC).toContain('.table-miniplan__surface .tnum{');
    expect(CSS_SRC).toMatch(/\.table-miniplan__surface \.tnum\{\s*font-size:2rem!important/);
    expect(CSS_SRC).toContain('.table-miniplan__surface .tnum{font-size:1.55rem!important}');
  });

  test('el color verde marca disponibles y el rojo marca ocupadas/por cobrar', () => {
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-free,');
    expect(CSS_SRC).toContain('--table-accent:#22c55e');
    expect(CSS_SRC).toContain('--table-bg-a:rgba(16,46,34,.94)');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-occupied{');
    expect(CSS_SRC).toContain('--table-accent:#ff5c5c');
    expect(CSS_SRC).toContain('--table-bg-a:rgba(62,16,22,.95)');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).status-billing{');
    expect(CSS_SRC).toContain('--table-accent:#ff7a7a');
  });

  test('las mesas que no se pueden usar quedan apagadas', () => {
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).is-unusable{');
    expect(CSS_SRC).toContain('filter:saturate(.28) brightness(.62)');
    expect(CSS_SRC).toContain('opacity:.52!important');
    expect(CSS_SRC).toContain('.table-card:not(.is-caja).is-unusable .table-miniplan__chair{opacity:.5}');
  });

  test('al pasar el cursor por una mesa ocupada se ven sus pedidos', () => {
    const occupied = buildTableCard({ id: 2, numero: 2, capacity: 4, status: 'occupied' });
    const billing = buildTableCard({ id: 3, numero: 3, capacity: 4, status: 'billing' });
    const free = buildTableCard({ id: 1, numero: 1, capacity: 4, status: 'free' });

    expect(occupied).toContain('class="table-hover-card" role="tooltip"');
    expect(occupied).toContain('Lo que pidieron · Mesa 2');
    expect(occupied).toContain('&lt;Pizza&gt; &amp; Queso');
    expect(occupied).toContain('$ 250');
    expect(billing).toContain('Hamburguesa');
    expect(billing).toContain('$ 180');
    expect(free).not.toContain('table-hover-card');
  });

  test('el hover de pedidos oculta comandas canceladas o ya pagadas', () => {
    ctx.S.orders.push({ id: 103, tableId: 2, total: 99, status: 'cancelled', items: [] });
    ctx.S.orders.push({ id: 104, tableId: 2, total: 99, paymentMethod: 'cash', items: [] });
    const html = buildTableCard({ id: 2, numero: 2, capacity: 4, status: 'occupied' });
    expect((html.match(/table-hover-card__order/g) || []).length).toBe(1);
    ctx.S.orders.splice(-2);
  });

  test('toda la card es adaptable al arrastre y el clic derecho abre un menú de acciones', () => {
    expect(TABLES_SRC).toContain('${i?" mm-can-drag":""}');
    expect(TABLES_SRC).toContain('e.target.closest(".mm-draggable")');
    expect(TABLES_SRC).toContain('Math.hypot(e.clientX-_pendingDrag.startX,e.clientY-_pendingDrag.startY)<7');
    expect(TABLES_SRC).toContain('e.addEventListener("contextmenu",_onTableContextMenu)');
    expect(TABLES_SRC).toContain('function _tableContextItems(t)');
    expect(TABLES_SRC).toContain('fn:"goToPOSTable"');
    expect(TABLES_SRC).toContain('fn:"openEditTableModal"');
    expect(TABLES_SRC).toContain('fn:"openChangeWaiterModal"');
    expect(TABLES_SRC).toContain('fn:"closeTableWithBill"');
    expect(TABLES_SRC).toContain('fn:"confirmLiberarMesa"');
    expect(TABLES_SRC).toContain('fn:"desbloquearMesa"');
  });

  test('el CSS da cabida al detalle en hover y al menú contextual', () => {
    expect(CSS_SRC).toContain('.table-card.mm-can-drag{touch-action:none;cursor:grab;user-select:none}');
    expect(CSS_SRC).toContain('.table-card.status-occupied:hover .table-hover-card,');
    expect(CSS_SRC).toContain('.table-hover-card{');
    expect(CSS_SRC).toContain('.table-context-menu{');
    expect(CSS_SRC).toContain('.table-context-menu__item:hover,');
  });
});
