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
  };
  vm.createContext(ctx);
  vm.runInContext(`${TABLES_SRC.slice(start, end)}\nthis.buildTableCard = buildTableCard;`, ctx);
  return ctx.buildTableCard;
}

function countChairs(html) {
  return (html.match(/class="table-miniplan__chair"/g) || []).length;
}

describe('Miniplano de Mesas', () => {
  const buildTableCard = loadBuildTableCard();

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
});
