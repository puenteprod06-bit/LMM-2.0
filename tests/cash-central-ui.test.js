/**
 * Regresiones visuales de la Central de Caja: terminal oscura/dorada propia,
 * con métricas, tarjetas de cobro y modal, sin tocar la lógica de cobros.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const TABLES_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'tables-zones-module.js'), 'utf8');
const MESAS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-mesas.js'), 'utf8');
const UTILS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-utils.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

function loadMesas(orders) {
  const modals = [];
  const ctx = {
    S: {
      orders,
      tables: [],
      config: { name: 'Test', payMethods: { cash: true, card: true, transfer: true }, commissions: {}, taxRate: 0 },
    },
    window: {},
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, appendChild() {} }),
      body: { appendChild() {} },
      head: { appendChild() {} },
    },
    localStorage: { getItem: () => null, setItem() {} },
    confirm: () => true,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    setTimeout: () => 1,
    clearTimeout() {},
    toast() {},
    addNotif() {},
    render() {},
    saveState() {},
    syncAppData: () => Promise.resolve(),
    setTableStatus() {},
    closeModal() {},
    updateState() {},
    openModal: (title, body, footer) => modals.push({ title, body, footer }),
    escapeHtml: (value) => String(value),
    fmt: (value) => String(value),
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(MESAS_SRC, ctx);
  return { ctx, modals };
}

describe('Central de Caja — estilo único', () => {
  test('el panel de Mesas usa el bloque terminal con sus métricas', () => {
    expect(TABLES_SRC).toContain('<div class="cash-central">');
    expect(TABLES_SRC).toContain('class="cash-central__header" onclick="toggleCaja()"');
    expect(TABLES_SRC).toContain('class="caja-body cash-central__body" id="caja-body"');
    expect(TABLES_SRC).toContain('class="cash-central__strip"');
    expect(TABLES_SRC).toContain('class="table-card is-caja cash-central__action ${n.length>0?"cash-desk-busy":"cash-desk-clear"}" onclick="openCajaActions()"');
  });

  test('la modal mantiene las acciones existentes y usa clases de la terminal', () => {
    expect(MESAS_SRC).toContain('class="cc-summary"');
    expect(MESAS_SRC).toContain('class="cc-order ${isPaid?"is-paid":"is-pending"}"');
    expect(MESAS_SRC).toContain('class="cc-pay-hero"');
    expect(MESAS_SRC).toContain('openCajaGroupPayment(\'${g.key}\')');
    expect(MESAS_SRC).toContain('onclick="deleteGhostOrder(${o.id})"');
    expect(MESAS_SRC).toContain('document.getElementById("modal")?.classList.add("caja-central-modal")');
  });

  test('el CSS reserva estilos propios para panel, modal y cobro', () => {
    expect(CSS_SRC).toContain('.cash-central{');
    expect(CSS_SRC).toContain('.cash-central__header{');
    expect(CSS_SRC).toContain('.cash-central__strip{');
    expect(CSS_SRC).toContain('.cash-central__action{');
    expect(CSS_SRC).toContain('#modal.caja-central-modal{');
    expect(CSS_SRC).toContain('.cc-summary{');
    expect(CSS_SRC).toContain('.cc-order{');
    expect(CSS_SRC).toContain('.cc-pay-hero{');
  });

  test('abrir cualquier modal limpia el tema anterior de caja', () => {
    expect(UTILS_SRC).toContain('o.classList.remove("menu-modal","caja-central-modal")');
  });

  test('la modal de caja separa pendientes de cobrados sin cambiar cobros', () => {
    const h = loadMesas([
      { id: 1, type: 'delivery', status: 'pending', groupKey: 'g1', total: 300, createdAt: 2,
        items: [{ name: 'Pizza', qty: 1, price: 300, lineTotal: 300 }] },
      { id: 2, type: 'takeaway', status: 'pending', groupKey: 'g1', total: 200, createdAt: 1,
        items: [{ name: 'Café', qty: 1, price: 200, lineTotal: 200 }] },
      { id: 3, type: 'takeaway', status: 'delivered', paymentMethod: 'cash', total: 500, createdAt: 0,
        items: [{ name: 'Torta', qty: 1, price: 500, lineTotal: 500 }] },
    ]);

    h.ctx.openCajaActions();

    expect(h.modals).toHaveLength(1);
    expect(h.modals[0].body).toContain('cc-order is-pending');
    expect(h.modals[0].body).toContain('cc-order is-paid');
    expect(h.modals[0].body).toContain('2 pedidos unidos');
    expect(h.modals[0].body).toContain('cc-metric--amount');
    expect(h.modals[0].body).toContain('Cobrar</button>');
  });
});
