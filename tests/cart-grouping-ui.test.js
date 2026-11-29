/**
 * Regresiones del agrupado visual de productos repetidos.
 * El carrito y las vistas de mesa agrupan el mismo producto en una sola fila;
 * la comanda enviada a cocina sigue usando los ítems originales por separado.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const UTILS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-utils.js'), 'utf8');
const VENTA_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-venta.js'), 'utf8');
const MESAS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-mesas.js'), 'utf8');
const TABLES_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'tables-zones-module.js'), 'utf8');

function loadGrouping() {
  const start = UTILS_SRC.indexOf('function cartItemKey(');
  const end = UTILS_SRC.indexOf('function getRelativeTime(', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${UTILS_SRC.slice(start, end)}\nthis.cartItemKey = cartItemKey;this.groupCartItems = groupCartItems;`, ctx);
  return ctx;
}

function loadCartRenderer(groupCartItems) {
  const start = VENTA_SRC.indexOf('function posCartItemsHTML(');
  const end = VENTA_SRC.indexOf('function renderCart(', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const ctx = {
    groupCartItems,
    posCartItemImageHTML: () => '<span class="thumb"></span>',
    escapeHtml: (value) => String(value ?? ''),
    fmt: (value) => `$ ${value}`,
  };
  vm.createContext(ctx);
  vm.runInContext(`${VENTA_SRC.slice(start, end)}\nthis.posCartItemsHTML = posCartItemsHTML;`, ctx);
  return ctx.posCartItemsHTML;
}

const item = (overrides = {}) => ({
  id: 10,
  origId: 10,
  name: 'Hamburguesa',
  price: 100,
  qty: 1,
  note: '',
  itemType: 'menu',
  area: 'cocina',
  ...overrides,
});

describe('Agrupado visual de productos repetidos', () => {
  const { cartItemKey, groupCartItems } = loadGrouping();
  const posCartItemsHTML = loadCartRenderer(groupCartItems);

  test('dos productos iguales se agrupan en una sola fila con cantidad 2', () => {
    const groups = groupCartItems([item(), item()]);
    expect(groups).toHaveLength(1);
    expect(groups[0].qty).toBe(2);
    expect(groups[0].indexes).toEqual([0, 1]);
    expect(cartItemKey(item())).toBe(cartItemKey(item()));
  });

  test('notas, precios y tipos distintos siguen separados', () => {
    const groups = groupCartItems([
      item(),
      item({ note: 'Sin cebolla' }),
      item({ price: 120 }),
      item({ itemType: 'inventory', invId: 10, origId: 10 }),
    ]);
    expect(groups).toHaveLength(4);
    expect(groups.map((group) => group.qty)).toEqual([1, 1, 1, 1]);
  });

  test('el carrito dibuja una fila agrupada con controles de grupo', () => {
    const html = posCartItemsHTML([item(), item()]);
    expect((html.match(/class="pos-order-item"/g) || []).length).toBe(1);
    expect(html).toContain('<span>2</span>');
    expect(html).toContain('changeCartGroupQty(0,-1)');
    expect(html).toContain('changeCartGroupQty(0,1)');
    expect(html).toContain('deleteCartGroup(0)');
  });

  test('el carrito vacío mantiene su estado compacto', () => {
    expect(posCartItemsHTML([])).toContain('class="pos-cart-empty"');
  });

  test('las vistas de mesa agrupan, pero la cocina sigue recibiendo los ítems originales', () => {
    expect(VENTA_SRC).toContain('posCartItemsHTML(s.items)');
    expect(VENTA_SRC).toContain('l.innerHTML=posCartItemsHTML(t.items)');
    expect(VENTA_SRC).toContain('${groupCartItems(e).map(t=>');
    expect(MESAS_SRC).toContain('${groupCartItems(n.flatMap(e=>e.items)).map(e=>');
    expect(TABLES_SRC).toContain('const items=groupCartItems(t.items||[]).map(n=>');
    expect(VENTA_SRC).toContain('function splitOrderByArea(t){return t.reduce(');
    expect(VENTA_SRC).toContain('n.map(t=>`${t.qty}x ${t.name.toUpperCase()}');
  });

  test('los controles de grupo ajustan todos los ítems originales', () => {
    expect(VENTA_SRC).toContain('function changeCartGroupQty(t,e){const n=groupCartItems(S.currentOrder.items)[t]');
    expect(VENTA_SRC).toContain('function deleteCartGroup(t){const e=groupCartItems(S.currentOrder.items)[t]');
    expect(VENTA_SRC).toContain('new Set(e.indexes)');
  });
});
