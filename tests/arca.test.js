'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { buildTestApp } = require('./helpers/testApp');

const arcaService = require('../services/arca');

function makeTempCertFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arca-test-'));
  const certPath = path.join(dir, 'cert.pem');
  const keyPath = path.join(dir, 'key.pem');
  fs.writeFileSync(certPath, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');
  fs.writeFileSync(keyPath, '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n');
  return { dir, certPath, keyPath };
}

function seedArcaConfig(native, overrides = {}) {
  const now = Date.now();
  const defaults = {
    arca_enabled: '1',
    arca_cuit: '20123456789',
    arca_pto_vta: '1',
    arca_production: '0',
    arca_cert_path: overrides.arca_cert_path || '',
    arca_key_path: overrides.arca_key_path || '',
    arca_cbte_tipo: '6',
    arca_concepto: '1',
    arca_doc_tipo: '99',
    arca_iva_id: '5',
  };
  const cfg = { ...defaults, ...overrides };
  const stmt = native.prepare(
    `INSERT INTO integrations (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
  );
  for (const [k, v] of Object.entries(cfg)) stmt.run(k, String(v), now);
}

function makeOrder(native, overrides = {}) {
  const r = native.prepare(`
    INSERT INTO orders (subtotal, tax, total, discount, discountAmt, type, tableId,
      customer, status, createdAt, waiterName, openedAt, paymentMethod)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    overrides.subtotal ?? 100,
    overrides.tax ?? 21,
    overrides.total ?? 121,
    overrides.discount ?? 0,
    overrides.discountAmt ?? 0,
    overrides.type ?? 'takeaway',
    overrides.tableId ?? null,
    overrides.customer ?? 'CF',
    overrides.status ?? 'delivered',
    overrides.createdAt ?? Date.now(),
    overrides.waiterName ?? 'Mozo',
    overrides.openedAt ?? Date.now(),
    overrides.paymentMethod ?? 'cash'
  );
  const orderId = Number(r.lastInsertRowid);
  native.prepare(`
    INSERT INTO order_items (order_id, name, price, qty, lineTotal, note, itemType, area, status, deleted)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `).run(orderId, overrides.itemName ?? 'Cafe', overrides.itemPrice ?? 121, 1, overrides.total ?? 121, '', 'menu', 'cocina', 'delivered');
  return orderId;
}

function mockArcaModule(impl = {}) {
  class ArcaResultadoIncierto extends Error {
    constructor(message = 'incierto', intento = { cbteNro: 1 }) {
      super(message);
      this.name = 'ArcaResultadoIncierto';
      this.code = 'ARCA_RESULTADO_INCIERTO';
      this.intento = intento;
    }
  }
  class ArcaRechazoError extends Error {
    constructor(message = 'rechazado') {
      super(message);
      this.name = 'ArcaRechazoError';
      this.code = 'ARCA_RECHAZO';
      this.observaciones = [{ code: 10000, msg: message }];
    }
  }

  class FileTicketStorage {
    constructor(dir) { this.dir = dir; }
  }

  const mod = {
    ArcaResultadoIncierto,
    ArcaRechazoError,
    FileTicketStorage,
    CbteTipo: { FACTURA_B: 6 },
    IvaTipo: { IVA_21: 5 },
    armarComprobante: impl.armarComprobante || ((req) => ({ intento: { cbteTipo: req.cbteTipo, ptoVta: req.ptoVta, cbteNro: req.cbteNro, fecha: req.fecha || '20261130', docTipo: req.docTipo, docNro: req.docNro, total: req.items?.[0]?.total || 0 }, request: req })),
    requiereRecuperacion: impl.requiereRecuperacion || ((err) => err?.code === 'ARCA_RECHAZO_10016'),
    ArcaFacturacion: class {
      constructor(opts) { this.opts = opts; this.wsaa = { now: () => new Date('2026-11-30T12:00:00-03:00') }; }
      async siguienteComprobante() { return impl.siguienteComprobante ? impl.siguienteComprobante() : 10; }
      async facturar(req) { return impl.facturar ? impl.facturar(req) : { cbteNro: req.cbteNro, cbteTipo: req.cbteTipo, ptoVta: req.ptoVta, docTipo: req.docTipo, docNro: req.docNro, cae: '12345678901234', caeVencimiento: '20261210', resultado: 'A', importes: { neto: 100, iva: 21, total: 121 } }; }
      async recuperarComprobante(intento) { return impl.recuperarComprobante ? impl.recuperarComprobante(intento) : { estado: 'autorizado', resultado: { cbteNro: intento.cbteNro, cbteTipo: intento.cbteTipo, ptoVta: intento.ptoVta, docTipo: intento.docTipo, docNro: intento.docNro, cae: 'RECUP123', caeVencimiento: '20261210', resultado: 'A', importes: { neto: 100, iva: 21, total: 121 } } }; }
      urlQR() { return 'https://arca.test/qr'; }
    },
  };
  arcaService._setArcaModuleForTesting(mod);
  return mod;
}

describe('ARCA - guardrails y config', () => {
  let app, db, tmp;
  beforeEach(() => {
    ({ app, db } = buildTestApp({ withOwnerSession: true }));
    tmp = makeTempCertFiles();
  });
  afterEach(() => {
    arcaService._clearArcaModuleForTesting();
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  });

  test('POST /api/arca/config rechaza habilitar sin CUIT/cert/key/PV válidos', async () => {
    const res = await request(app).post('/api/arca/config').send({ enabled: true, cuit: '123', ptoVta: 1 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('ARCA_CONFIG_INVALID');
  });

  test('POST /api/arca/config rechaza tipo A/C en MVP', async () => {
    const res = await request(app).post('/api/arca/config').send({
      enabled: false, cuit: '20123456789', ptoVta: 1, cbteTipo: 1, docTipo: 80,
    });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(String(res.body.error)).toMatch(/Factura B|consumidor final|MVP/i);
  });

  test('POST /api/arca/config guarda config válida habilitada', async () => {
    const res = await request(app).post('/api/arca/config').send({
      enabled: true, cuit: '20-12345678-9', ptoVta: 2, production: false,
      certPath: tmp.certPath, keyPath: tmp.keyPath, cbteTipo: 6, docTipo: 99, concepto: 1, ivaId: 5,
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.config.enabled).toBe(true);
    expect(res.body.config.cuit).toBe('20123456789');
    expect(res.body.config.hasCertPath).toBe(true);
    expect(res.body.config.hasKeyPath).toBe(true);
  });

  test('GET /api/arca/config requiere owner', async () => {
    const { app: noSession } = buildTestApp({ withOwnerSession: false });
    const res = await request(noSession).get('/api/arca/config');
    expect(res.status).toBe(401);
  });
});

describe('ARCA - emisión y recuperación', () => {
  let app, db, tmp;
  beforeEach(() => {
    ({ app, db } = buildTestApp({ withOwnerSession: true }));
    tmp = makeTempCertFiles();
    seedArcaConfig(db._native, { arca_cert_path: tmp.certPath, arca_key_path: tmp.keyPath });
  });
  afterEach(() => {
    arcaService._clearArcaModuleForTesting();
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  });

  test('emite factura autorizada y persiste CAE/intento', async () => {
    mockArcaModule({
      siguienteComprobante: async () => 55,
      facturar: async (req) => ({ cbteNro: req.cbteNro, cbteTipo: req.cbteTipo, ptoVta: req.ptoVta, docTipo: req.docTipo, docNro: req.docNro, cae: 'CAEOK', caeVencimiento: '20261231', resultado: 'A', importes: { neto: 100, iva: 21, total: 121 } }),
    });
    const orderId = makeOrder(db._native, { total: 121, subtotal: 100, tax: 21 });
    const res = await request(app).post('/api/arca/invoice').send({ orderId });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.invoice.estado).toBe('authorized');
    expect(res.body.invoice.cae).toBe('CAEOK');
    expect(res.body.invoice.cbte_nro).toBe(55);
    expect(res.body.invoice.issued_by_role).toBe('owner');
    const stored = db._native.prepare('SELECT * FROM fiscal_invoices WHERE order_id=?').get(orderId);
    expect(stored.estado).toBe('authorized');
    expect(JSON.parse(stored.request_json).intento.cbteNro).toBe(55);
  });

  test('resultado incierto se guarda como uncertain y no como éxito', async () => {
    mockArcaModule({
      siguienteComprobante: async () => 77,
      facturar: async () => { const e = new Error('timeout'); e.name = 'ArcaResultadoIncierto'; e.code = 'ARCA_RESULTADO_INCIERTO'; e.intento = { ptoVta: 1, cbteTipo: 6, cbteNro: 77 }; throw e; },
    });
    const orderId = makeOrder(db._native);
    const res = await request(app).post('/api/arca/invoice').send({ orderId });
    expect(res.status).toBe(202);
    expect(res.body.success).toBe(false);
    expect(res.body.uncertain).toBe(true);
    expect(res.body.invoice.estado).toBe('uncertain');
  });

  test('idempotencia: segunda emisión devuelve authorized existente', async () => {
    mockArcaModule({ siguienteComprobante: async () => 88 });
    const orderId = makeOrder(db._native);
    const r1 = await request(app).post('/api/arca/invoice').send({ orderId });
    const r2 = await request(app).post('/api/arca/invoice').send({ orderId });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.body.alreadyExists).toBe(true);
    const count = db._native.prepare('SELECT COUNT(*) n FROM fiscal_invoices WHERE order_id=?').get(orderId).n;
    expect(count).toBe(1);
  });

  test('pending activo bloquea reemisión concurrente', async () => {
    mockArcaModule();
    const orderId = makeOrder(db._native);
    const now = Date.now();
    db._native.prepare(`INSERT INTO fiscal_invoices (order_id,cbte_tipo,pto_vta,cbte_nro,doc_tipo,doc_nro,concepto,moneda,cotizacion,total,estado,request_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, 6, 1, 99, 99, '0', 1, 'PES', 1, 121, 'pending', '{}', now, now);
    const res = await request(app).post('/api/arca/invoice').send({ orderId });
    expect(res.status).toBe(409);
    expect(res.body.pending).toBe(true);
  });

  test('recover endpoint autoriza factura incierta', async () => {
    mockArcaModule({
      recuperarComprobante: async (intento) => ({ estado: 'autorizado', resultado: { cbteNro: intento.cbteNro, cbteTipo: 6, ptoVta: 1, docTipo: 99, docNro: 0, cae: 'CAEREC', caeVencimiento: '20261231', resultado: 'A', importes: { neto: 100, iva: 21, total: 121 } } }),
    });
    const orderId = makeOrder(db._native);
    const now = Date.now();
    const intento = { ptoVta: 1, cbteTipo: 6, cbteNro: 501, docTipo: 99, docNro: 0, fecha: '20261130', total: 121 };
    const info = db._native.prepare(`INSERT INTO fiscal_invoices (order_id,cbte_tipo,pto_vta,cbte_nro,doc_tipo,doc_nro,concepto,moneda,cotizacion,total,estado,request_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, 6, 1, 501, 99, '0', 1, 'PES', 1, 121, 'uncertain', JSON.stringify({ intento }), now, now);
    const res = await request(app).post(`/api/arca/invoice/${info.lastInsertRowid}/recover`).send();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.invoice.estado).toBe('authorized');
    expect(res.body.invoice.cae).toBe('CAEREC');
  });

  test('recover no_emitido deja factura rechazada retryable', async () => {
    mockArcaModule({ recuperarComprobante: async () => ({ estado: 'no_emitido' }) });
    const orderId = makeOrder(db._native);
    const now = Date.now();
    const intento = { ptoVta: 1, cbteTipo: 6, cbteNro: 502, docTipo: 99, docNro: 0, fecha: '20261130', total: 121 };
    const info = db._native.prepare(`INSERT INTO fiscal_invoices (order_id,cbte_tipo,pto_vta,cbte_nro,doc_tipo,doc_nro,concepto,moneda,cotizacion,total,estado,request_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, 6, 1, 502, 99, '0', 1, 'PES', 1, 121, 'uncertain', JSON.stringify({ intento }), now, now);
    const res = await request(app).post(`/api/arca/invoice/${info.lastInsertRowid}/recover`).send();
    expect(res.status).toBe(202);
    expect(res.body.retryable).toBe(true);
    expect(res.body.invoice.estado).toBe('rejected');
  });

  test('permisos: staff waiter no puede emitir ni recuperar', async () => {
    db._native.prepare('UPDATE local_session SET role=?, is_client=1, name=? WHERE id=1').run('waiter', 'Mozo');
    const res = await request(app).post('/api/arca/invoice').send({ orderId: 1 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});

describe('ARCA - comprobante fiscal imprimible', () => {
  let app, db, tmp;

  beforeEach(() => {
    ({ app, db } = buildTestApp({ withOwnerSession: true }));
    tmp = makeTempCertFiles();
    seedArcaConfig(db._native, {
      arca_cert_path: tmp.certPath,
      arca_key_path: tmp.keyPath,
      arca_condicion_iva: 'Responsable Inscripto',
      arca_ingresos_brutos: '901-234567-8',
      arca_inicio_actividades: '01/03/2020',
    });
    db._native.prepare(
      `UPDATE config SET restaurant_name=?, address=?, phone=?, ticketFooter=? WHERE id=1`
    ).run('La Mente Maestra', 'Av. Siempre Viva 123', '11 5555-5555', 'Gracias por su compra');
  });

  afterEach(() => {
    arcaService._clearArcaModuleForTesting();
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  });

  async function emitAuthorized(orderId) {
    mockArcaModule({
      siguienteComprobante: async () => 321,
      facturar: async (req) => ({
        cbteNro: req.cbteNro, cbteTipo: req.cbteTipo, ptoVta: req.ptoVta,
        docTipo: req.docTipo, docNro: req.docNro, cae: 'CAETICKET',
        caeVencimiento: '20261231', resultado: 'A',
        importes: { neto: 100, iva: 21, total: 121 },
      }),
    });
    const res = await request(app).post('/api/arca/invoice').send({ orderId });
    expect(res.status).toBe(200);
    return res.body.invoice.id;
  }

  test('genera Factura B con CAE, vencimiento, QR y datos del emisor', async () => {
    const orderId = makeOrder(db._native, { total: 121, subtotal: 100, tax: 21 });
    const invoiceId = await emitAuthorized(orderId);

    const res = await request(app).get(`/api/arca/invoice/${invoiceId}/ticket`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.cbteLabel).toBe('FACTURA B');
    expect(res.body.data.ptoVta).toBe('00001');
    expect(res.body.data.cbteNro).toBe('00000321');
    expect(res.body.data.cae).toBe('CAETICKET');
    const html = res.body.html;
    expect(html).toContain('FACTURA B');
    expect(html).toContain('CAE Nº: CAETICKET');
    expect(html).toContain('31/12/2026');
    expect(html).toContain('20-12345678-9');
    expect(html).toContain('Responsable Inscripto');
    expect(html).toContain('901-234567-8');
    expect(html).toContain('01/03/2020');
    expect(html).toContain('Av. Siempre Viva 123');
    expect(html).toContain('121,00');
    expect(html).toContain('<svg');
    expect(html).toContain('https://arca.test/qr');
    expect(html).toContain('Consumidor Final');
  });

  test('escapa HTML de nombres y descripciones', async () => {
    db._native.prepare('UPDATE config SET restaurant_name=? WHERE id=1').run('<script>alert(1)</script>');
    const orderId = makeOrder(db._native, {
      total: 50, subtotal: 50, tax: 0, itemName: '<img src=x onerror=alert(1)>', itemPrice: 50,
    });
    const invoiceId = await emitAuthorized(orderId);

    const res = await request(app).get(`/api/arca/invoice/${invoiceId}/ticket`);
    expect(res.status).toBe(200);
    expect(res.body.html).not.toContain('<script>alert(1)</script>');
    expect(res.body.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(res.body.html).not.toContain('<img src=x onerror=alert(1)>');
    expect(res.body.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('no permite imprimir comprobante no autorizado', async () => {
    const orderId = makeOrder(db._native);
    const now = Date.now();
    const info = db._native.prepare(`INSERT INTO fiscal_invoices (order_id,cbte_tipo,pto_vta,cbte_nro,doc_tipo,doc_nro,concepto,moneda,cotizacion,total,estado,request_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, 6, 1, 10, 99, '0', 1, 'PES', 1, 121, 'pending', '{}', now, now);

    const res = await request(app).get(`/api/arca/invoice/${info.lastInsertRowid}/ticket`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ARCA_NOT_AUTHORIZED');
  });

  test('waiter no puede obtener el comprobante fiscal', async () => {
    const orderId = makeOrder(db._native);
    const invoiceId = await emitAuthorized(orderId);
    db._native.prepare('UPDATE local_session SET role=?, is_client=1 WHERE id=1').run('waiter');

    const res = await request(app).get(`/api/arca/invoice/${invoiceId}/ticket`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
