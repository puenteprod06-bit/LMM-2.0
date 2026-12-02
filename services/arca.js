'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../logger');

const INTEGRATION_KEYS = {
  enabled: 'arca_enabled',
  cuit: 'arca_cuit',
  ptoVta: 'arca_pto_vta',
  production: 'arca_production',
  certPath: 'arca_cert_path',
  keyPath: 'arca_key_path',
  cbteTipo: 'arca_cbte_tipo',
  concepto: 'arca_concepto',
  docTipo: 'arca_doc_tipo',
  ivaId: 'arca_iva_id',
  condicionIva: 'arca_condicion_iva',
  ingresosBrutos: 'arca_ingresos_brutos',
  inicioActividades: 'arca_inicio_actividades',
};

const DEFAULTS = {
  enabled: '0',
  production: '0',
  cbteTipo: '6', // Factura B
  concepto: '1', // Productos
  docTipo: '99', // Consumidor final
  ivaId: '5', // 21%
};

// MVP guardrails: hoy se soporta emisión simple para consumidor final.
// La estructura queda preparada para receptor/A-C, pero se rechaza explícitamente
// hasta implementar captura fiscal completa.
const MVP_SUPPORTED = {
  cbteTipos: new Set([6]), // Factura B
  docTipos: new Set([99]), // Consumidor final
  conceptos: new Set([1, 2, 3]),
  ivaIds: new Set([3, 4, 5, 6, 8, 9]),
};

let _arcaModPromise = null;
let _clientCache = null;

function getArcaModule() {
  if (!_arcaModPromise) {
    _arcaModPromise = import('@ramiidv/arca-facturacion');
  }
  return _arcaModPromise;
}

function _setArcaModuleForTesting(mod) {
  _arcaModPromise = Promise.resolve(mod);
  _clientCache = null;
}

function _clearArcaModuleForTesting() {
  _arcaModPromise = null;
  _clientCache = null;
}

function ensureIntegrationsTable(nativeDb) {
  nativeDb.exec(`
    CREATE TABLE IF NOT EXISTS integrations (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    )
  `);
}

function getConfig(nativeDb) {
  ensureIntegrationsTable(nativeDb);
  const keys = Object.values(INTEGRATION_KEYS);
  const placeholders = keys.map(() => '?').join(',');
  const rows = nativeDb.prepare(
    `SELECT key, value FROM integrations WHERE key IN (${placeholders})`
  ).all(...keys);
  const raw = {};
  for (const row of rows) raw[row.key] = row.value;

  const cfg = {
    enabled: raw[INTEGRATION_KEYS.enabled] ?? DEFAULTS.enabled,
    cuit: raw[INTEGRATION_KEYS.cuit] || '',
    ptoVta: raw[INTEGRATION_KEYS.ptoVta] || '',
    production: raw[INTEGRATION_KEYS.production] ?? DEFAULTS.production,
    certPath: raw[INTEGRATION_KEYS.certPath] || '',
    keyPath: raw[INTEGRATION_KEYS.keyPath] || '',
    cbteTipo: raw[INTEGRATION_KEYS.cbteTipo] ?? DEFAULTS.cbteTipo,
    concepto: raw[INTEGRATION_KEYS.concepto] ?? DEFAULTS.concepto,
    docTipo: raw[INTEGRATION_KEYS.docTipo] ?? DEFAULTS.docTipo,
    ivaId: raw[INTEGRATION_KEYS.ivaId] ?? DEFAULTS.ivaId,
    condicionIva: raw[INTEGRATION_KEYS.condicionIva] || '',
    ingresosBrutos: raw[INTEGRATION_KEYS.ingresosBrutos] || '',
    inicioActividades: raw[INTEGRATION_KEYS.inicioActividades] || '',
  };
  cfg.enabled = cfg.enabled === '1' || cfg.enabled === 'true';
  cfg.production = cfg.production === '1' || cfg.production === 'true';
  cfg.ptoVta = Number(cfg.ptoVta) || 0;
  cfg.cbteTipo = Number(cfg.cbteTipo) || 6;
  cfg.concepto = Number(cfg.concepto) || 1;
  cfg.docTipo = Number(cfg.docTipo) || 99;
  cfg.ivaId = Number(cfg.ivaId) || 5;
  return cfg;
}

function setConfigValue(nativeDb, key, value) {
  ensureIntegrationsTable(nativeDb);
  nativeDb.prepare(
    `INSERT INTO integrations (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
  ).run(key, String(value ?? ''), Date.now());
}

function validateMvpConfig(cfg, { forEnable = false } = {}) {
  const errors = [];
  const warnings = [];
  const cuitDigits = String(cfg.cuit || '').replace(/\D/g, '');
  if (forEnable || cfg.enabled) {
    if (!cuitDigits) errors.push('CUIT emisor requerido');
    if (cuitDigits && cuitDigits.length !== 11) errors.push('CUIT emisor debe tener 11 dígitos');
    if (!Number.isInteger(Number(cfg.ptoVta)) || Number(cfg.ptoVta) <= 0) errors.push('Punto de venta debe ser un entero mayor a 0');
  }
  if (cfg.cbteTipo !== undefined && !MVP_SUPPORTED.cbteTipos.has(Number(cfg.cbteTipo))) {
    errors.push('MVP ARCA soporta solo Factura B (cbteTipo=6). Tipos A/C requieren datos de receptor y condición IVA.');
  }
  if (cfg.docTipo !== undefined && !MVP_SUPPORTED.docTipos.has(Number(cfg.docTipo))) {
    errors.push('MVP ARCA soporta solo consumidor final (docTipo=99). Receptor identificado pendiente.');
  }
  if (cfg.concepto !== undefined && !MVP_SUPPORTED.conceptos.has(Number(cfg.concepto))) {
    errors.push('concepto ARCA inválido (use 1 productos, 2 servicios, 3 ambos)');
  }
  if (cfg.ivaId !== undefined && !MVP_SUPPORTED.ivaIds.has(Number(cfg.ivaId))) {
    errors.push('ivaId ARCA inválido');
  }
  if (Number(cfg.cbteTipo) === 6 && Number(cfg.docTipo) !== 99) {
    errors.push('Factura B MVP requiere consumidor final (docTipo=99)');
  }
  if (forEnable || cfg.enabled) {
    if (!cfg.certPath) errors.push('Ruta de certificado requerida para habilitar ARCA');
    if (!cfg.keyPath) errors.push('Ruta de clave privada requerida para habilitar ARCA');
  }
  if (cfg.production) warnings.push('Producción habilitada: verificar certificado, CUIT y punto de venta reales en ARCA.');
  return { ok: errors.length === 0, errors, warnings };
}

function saveConfig(nativeDb, input) {
  const mapping = {
    enabled: INTEGRATION_KEYS.enabled,
    cuit: INTEGRATION_KEYS.cuit,
    ptoVta: INTEGRATION_KEYS.ptoVta,
    production: INTEGRATION_KEYS.production,
    certPath: INTEGRATION_KEYS.certPath,
    keyPath: INTEGRATION_KEYS.keyPath,
    cbteTipo: INTEGRATION_KEYS.cbteTipo,
    concepto: INTEGRATION_KEYS.concepto,
    docTipo: INTEGRATION_KEYS.docTipo,
    ivaId: INTEGRATION_KEYS.ivaId,
    condicionIva: INTEGRATION_KEYS.condicionIva,
    ingresosBrutos: INTEGRATION_KEYS.ingresosBrutos,
    inicioActividades: INTEGRATION_KEYS.inicioActividades,
  };
  const current = getConfig(nativeDb);
  const merged = { ...current };
  for (const [k] of Object.entries(mapping)) {
    if (input[k] === undefined) continue;
    merged[k] = input[k];
  }
  // Normalizar booleanos/numéricos antes de validar.
  merged.enabled = merged.enabled === true || merged.enabled === '1' || merged.enabled === 'true';
  merged.production = merged.production === true || merged.production === '1' || merged.production === 'true';
  merged.ptoVta = Number(merged.ptoVta) || 0;
  merged.cbteTipo = Number(merged.cbteTipo) || 6;
  merged.concepto = Number(merged.concepto) || 1;
  merged.docTipo = Number(merged.docTipo) || 99;
  merged.ivaId = Number(merged.ivaId) || 5;
  merged.cuit = String(merged.cuit || '').replace(/\D/g, '');
  for (const key of ['condicionIva', 'ingresosBrutos', 'inicioActividades']) {
    merged[key] = String(merged[key] || '').trim().slice(0, 120);
  }

  const validation = validateMvpConfig(merged, { forEnable: merged.enabled });
  if (!validation.ok) {
    throw Object.assign(new Error(validation.errors[0]), { status: 400, code: 'ARCA_CONFIG_INVALID', details: validation });
  }

  // Validar archivos solo si se está habilitando o si se pasaron rutas.
  if (merged.enabled || input.certPath !== undefined) {
    if (merged.certPath) validateFileReadable(merged.certPath, 'Certificado ARCA');
  }
  if (merged.enabled || input.keyPath !== undefined) {
    if (merged.keyPath) validateFileReadable(merged.keyPath, 'Clave privada ARCA');
  }

  for (const [k, dbKey] of Object.entries(mapping)) {
    if (input[k] === undefined) continue;
    let val = merged[k];
    if (typeof val === 'boolean') val = val ? '1' : '0';
    setConfigValue(nativeDb, dbKey, val);
  }
  _clientCache = null;
  return { config: getPublicConfig(nativeDb), warnings: validation.warnings };
}

function maskPath(p) {
  if (!p) return '';
  const normalized = String(p);
  const base = path.basename(normalized);
  return base ? `.../${base}` : '***';
}

function getPublicConfig(nativeDb) {
  const cfg = getConfig(nativeDb);
  return {
    enabled: cfg.enabled,
    cuit: cfg.cuit,
    ptoVta: cfg.ptoVta || '',
    production: cfg.production,
    certPath: cfg.certPath ? maskPath(cfg.certPath) : '',
    keyPath: cfg.keyPath ? maskPath(cfg.keyPath) : '',
    hasCertPath: !!cfg.certPath,
    hasKeyPath: !!cfg.keyPath,
    cbteTipo: cfg.cbteTipo,
    concepto: cfg.concepto,
    docTipo: cfg.docTipo,
    ivaId: cfg.ivaId,
    condicionIva: cfg.condicionIva,
    ingresosBrutos: cfg.ingresosBrutos,
    inicioActividades: cfg.inicioActividades,
  };
}

function resolveUserDataPath(...parts) {
  const base = process.env.LMM_USER_DATA || process.cwd();
  return path.join(base, ...parts);
}

function validateFileReadable(filePath, label) {
  if (!filePath) throw Object.assign(new Error(`${label} es requerido`), { status: 400 });
  const resolved = path.resolve(String(filePath));
  if (!fs.existsSync(resolved)) {
    throw Object.assign(new Error(`${label} no existe: ${resolved}`), { status: 400 });
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw Object.assign(new Error(`${label} no es un archivo válido`), { status: 400 });
  }
  fs.accessSync(resolved, fs.constants.R_OK);
  return resolved;
}

async function getClient(nativeDb) {
  const cfg = getConfig(nativeDb);
  if (!cfg.enabled) throw Object.assign(new Error('Facturación ARCA deshabilitada'), { status: 400, code: 'ARCA_DISABLED' });
  if (!cfg.cuit) throw Object.assign(new Error('CUIT ARCA no configurado'), { status: 400 });
  if (!cfg.ptoVta) throw Object.assign(new Error('Punto de venta ARCA no configurado'), { status: 400 });

  const certPath = validateFileReadable(cfg.certPath, 'Certificado ARCA');
  const keyPath = validateFileReadable(cfg.keyPath, 'Clave privada ARCA');
  const cert = fs.readFileSync(certPath, 'utf8');
  const key = fs.readFileSync(keyPath, 'utf8');

  const cacheKey = JSON.stringify({
    cuit: cfg.cuit, ptoVta: cfg.ptoVta, production: cfg.production,
    certPath, keyPath, certM: fs.statSync(certPath).mtimeMs, keyM: fs.statSync(keyPath).mtimeMs,
  });
  if (_clientCache && _clientCache.key === cacheKey) return { client: _clientCache.client, cfg, mod: _clientCache.mod };

  const mod = await getArcaModule();
  const ticketDir = resolveUserDataPath('.arca-tickets');
  fs.mkdirSync(ticketDir, { recursive: true });

  const client = new mod.ArcaFacturacion({
    cuit: cfg.cuit,
    cert,
    key,
    production: cfg.production,
    ticketStorage: new mod.FileTicketStorage(ticketDir),
  });

  _clientCache = { key: cacheKey, client, cfg, mod };
  return { client, cfg, mod };
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function buildFiscalItems(order, ivaType) {
  const items = Array.isArray(order.items) ? order.items : [];
  const lines = [];
  for (const it of items) {
    const qty = Number(it.qty) || 0;
    const price = Number(it.price);
    const lineTotal = Number(it.lineTotal);
    const total = Number.isFinite(lineTotal) ? lineTotal : (Number.isFinite(price) ? round2(price * qty) : NaN);
    if (!(qty > 0) || !Number.isFinite(total) || !(total > 0)) continue;
    lines.push({
      total: round2(total),
      iva: ivaType,
      descripcion: String(it.name || 'Ítem').slice(0, 200),
    });
  }
  return lines;
}

function mapOrderToInvoiceRequest(order, cfg, mod) {
  const total = round2(Number(order.total) || 0);
  if (!(total > 0)) throw Object.assign(new Error('La orden debe tener total mayor a 0 para facturar'), { status: 400 });

  const validation = validateMvpConfig(cfg, { forEnable: true });
  if (!validation.ok) {
    throw Object.assign(new Error(validation.errors[0]), { status: 400, code: 'ARCA_CONFIG_INVALID', details: validation });
  }

  const cbteTipo = Number(cfg.cbteTipo) || mod.CbteTipo.FACTURA_B;
  const ivaType = Number(cfg.ivaId) || mod.IvaTipo.IVA_21;
  const concepto = Number(cfg.concepto) || 1;
  const docTipo = Number(cfg.docTipo) || 99;

  // MVP guardrails explícitos
  if (!MVP_SUPPORTED.cbteTipos.has(cbteTipo)) {
    throw Object.assign(new Error('MVP ARCA: solo Factura B soportada por ahora'), { status: 400, code: 'ARCA_UNSUPPORTED_CBTE' });
  }
  if (!MVP_SUPPORTED.docTipos.has(docTipo)) {
    throw Object.assign(new Error('MVP ARCA: solo consumidor final soportado por ahora'), { status: 400, code: 'ARCA_UNSUPPORTED_RECEPTOR' });
  }

  let fiscalItems = buildFiscalItems(order, ivaType);
  if (!fiscalItems.length) {
    fiscalItems = [{ total, iva: ivaType, descripcion: 'Consumo POS' }];
  }

  // Ajuste de centavos por redondeo para que la suma de ítems sea igual al total de la orden.
  const itemsSum = round2(fiscalItems.reduce((a, it) => a + Number(it.total || 0), 0));
  const diff = round2(total - itemsSum);
  if (Math.abs(diff) >= 0.01) {
    fiscalItems[fiscalItems.length - 1].total = round2(Number(fiscalItems[fiscalItems.length - 1].total) + diff);
  }
  if (fiscalItems.some(it => !(Number(it.total) > 0))) {
    fiscalItems = [{ total, iva: ivaType, descripcion: 'Consumo POS' }];
  }

  return {
    ptoVta: Number(cfg.ptoVta),
    cbteTipo,
    concepto,
    docTipo,
    docNro: 0,
    // Futuro: receptor { docTipo, docNro, nombre, condicionIva } para A/C.
    items: fiscalItems,
  };
}

function normalizeArcaError(err) {
  const base = {
    message: err?.message || 'Error ARCA',
    code: err?.code || err?.name,
  };
  if (err?.observaciones) base.observaciones = err.observaciones;
  if (err?.errors) base.errors = err.errors;
  if (err?.details) base.details = err.details;
  if (err?.intento) base.intento = err.intento;
  return base;
}

async function createInvoiceForOrder(nativeDb, orderId, opts = {}) {
  ensureFiscalTable(nativeDb);
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error('orderId inválido'), { status: 400 });

  const order = nativeDb.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) throw Object.assign(new Error('Orden no encontrada'), { status: 404 });
  if (order.status === 'cancelled') throw Object.assign(new Error('No se puede facturar una orden cancelada'), { status: 400 });

  const items = nativeDb.prepare(
    'SELECT name, price, qty, lineTotal, note, itemType, invId, menuItemId, deleted FROM order_items WHERE order_id = ? AND (deleted IS NULL OR deleted = 0)'
  ).all(id);
  order.items = items;
  if (!items.length) throw Object.assign(new Error('La orden no tiene ítems'), { status: 400 });

  const { client, cfg, mod } = await getClient(nativeDb);
  const baseRequest = mapOrderToInvoiceRequest(order, cfg, mod);

    const actor = {
    name: String(opts.user?.name || opts.user?.email || 'sistema').slice(0, 120),
    role: String(opts.user?.role || 'unknown').slice(0, 40),
  };

  const createTx = nativeDb.transaction(() => {
    const existing = nativeDb.prepare(
      `SELECT * FROM fiscal_invoices WHERE order_id = ? AND estado IN ('authorized','pending','uncertain') ORDER BY id DESC LIMIT 1`
    ).get(id);
    if (existing) return { existing };

    const now = Date.now();
    const info = nativeDb.prepare(
      `INSERT INTO fiscal_invoices (order_id, cbte_tipo, pto_vta, doc_tipo, doc_nro, concepto, moneda, cotizacion, total, estado, request_json, created_at, updated_at, issued_by_name, issued_by_role)
       VALUES (?, ?, ?, ?, ?, ?, 'PES', 1, ?, 'pending', ?, ?, ?, ?, ?)`
    ).run(id, baseRequest.cbteTipo, baseRequest.ptoVta, baseRequest.docTipo, String(baseRequest.docNro ?? 0), baseRequest.concepto, Number(order.total) || 0, JSON.stringify({ request: baseRequest, opts: { ...opts, actor }, phase: 'reserving' }), now, now, actor.name, actor.role);
    return { pendingId: Number(info.lastInsertRowid) };
  });

  let reservation;
  try {
    reservation = createTx();
  } catch (e) {
    if (String(e?.message || '').includes('UNIQUE constraint failed')) {
      const existing = nativeDb.prepare(
        `SELECT * FROM fiscal_invoices WHERE order_id = ? AND estado IN ('authorized','pending','uncertain') ORDER BY id DESC LIMIT 1`
      ).get(id);
      if (existing) reservation = { existing };
      else throw e;
    } else {
      throw e;
    }
  }

  if (reservation.existing) {
    const existing = reservation.existing;
    if (existing.estado === 'authorized') {
      logger.info(`[ARCA] Orden ${id} ya tiene comprobante autorizado (factura ${existing.id}).`);
      return { success: true, alreadyExists: true, invoice: existing };
    }
    if (existing.estado === 'uncertain') return { success: false, uncertain: true, invoice: existing, error: { message: 'Existe un comprobante con resultado incierto. Recuperalo antes de reintentar.', code: 'ARCA_RESULTADO_INCIERTO' } };
    if (existing.estado === 'pending') return { success: false, pending: true, invoice: existing, error: { message: 'Ya existe una emisión ARCA en curso para esta orden.', code: 'ARCA_PENDING' } };
  }

  const pendingId = reservation.pendingId;

  try {
    // Fijamos número antes de emitir para poder recuperar resultados inciertos.
    const cbteNro = await client.siguienteComprobante(baseRequest.ptoVta, baseRequest.cbteTipo);
    const fecha = client.wsaa?.now ? client.wsaa.now() : new Date();
    const request = { ...baseRequest, cbteNro, fecha };
    let intento;
    try {
      intento = mod.armarComprobante(request).intento;
    } catch (e) {
      throw Object.assign(new Error(e?.message || 'No se pudo armar comprobante ARCA'), { status: 400, code: e?.code || 'ARCA_ARMADO_INVALIDO', details: normalizeArcaError(e) });
    }

    nativeDb.prepare(
      `UPDATE fiscal_invoices SET cbte_nro=?, request_json=?, updated_at=? WHERE id=? AND estado='pending'`
    ).run(cbteNro, JSON.stringify({ request, intento, opts: { ...opts, actor } }), Date.now(), pendingId);

    const result = await client.facturar(request);
    const authorized = markInvoiceAuthorized(nativeDb, pendingId, result, request, client);
    logger.info(`[ARCA] Comprobante autorizado orden=${id} factura=${authorized.id} cbteNro=${authorized.cbte_nro} cae=${authorized.cae || '-'}`);
    return { success: true, invoice: authorized };
  } catch (err) {
    const normalized = normalizeArcaError(err);
    const uncertain = err?.name === 'ArcaResultadoIncierto' || err?.code === 'ARCA_RESULTADO_INCIERTO' || mod.requiereRecuperacion?.(err);
    let intento = null;
    try { intento = JSON.parse(nativeDb.prepare('SELECT request_json FROM fiscal_invoices WHERE id=?').get(pendingId)?.request_json || '{}').intento; } catch {}
    nativeDb.prepare(
      `UPDATE fiscal_invoices SET estado=?, error_code=?, error_message=?, response_json=?, updated_at=? WHERE id=?`
    ).run(
      uncertain ? 'uncertain' : 'rejected',
      normalized.code || null,
      normalized.message || null,
      JSON.stringify({ ...normalized, intento: intento || normalized.intento }),
      Date.now(),
      pendingId
    );
    const invoice = nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id = ?').get(pendingId);
    if (uncertain) {
      logger.warn(`[ARCA] Resultado incierto orden=${id} factura=${pendingId} code=${normalized.code || '-'}`);
      return { success: false, uncertain: true, invoice, error: normalized };
    }
    logger.error(`[ARCA] Emisión rechazada orden=${id} factura=${pendingId} code=${normalized.code || '-'}: ${normalized.message}`);
    throw Object.assign(new Error(normalized.message), { status: 502, code: normalized.code, details: normalized, invoiceId: pendingId });
  }
}

function safeQrUrl(client, result) {
  try { return client.urlQR(result); } catch { return null; }
}

function markInvoiceAuthorized(nativeDb, invoiceId, result, request, client = _clientCache?.client) {
  const qrUrl = client ? safeQrUrl(client, result) : null;
  nativeDb.prepare(
    `UPDATE fiscal_invoices
        SET cbte_nro=?, doc_tipo=?, doc_nro=?, neto=?, iva=?, cae=?, cae_vto=?, resultado=?, estado='authorized',
            error_code=NULL, error_message=NULL, response_json=?, qr_url=?, issued_at=?, updated_at=?
      WHERE id=?`
  ).run(
    result.cbteNro ?? request?.cbteNro ?? null,
    result.docTipo ?? request?.docTipo ?? null,
    String(result.docNro ?? request?.docNro ?? 0),
    Number(result.importes?.neto) || 0,
    Number(result.importes?.iva) || 0,
    result.cae || null,
    result.caeVencimiento || null,
    result.resultado || 'A',
    JSON.stringify(result),
    qrUrl,
    Date.now(),
    Date.now(),
    invoiceId
  );
  return nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id = ?').get(invoiceId);
}

function getStoredIntento(invoice) {
  try {
    const req = JSON.parse(invoice.request_json || '{}');
    return req.intento || null;
  } catch {
    return null;
  }
}

async function recoverInvoice(nativeDb, invoiceId, opts = {}) {
  ensureFiscalTable(nativeDb);
  const id = Number(invoiceId);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error('invoiceId inválido'), { status: 400 });

  const invoice = nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id = ?').get(id);
  if (!invoice) throw Object.assign(new Error('Factura fiscal no encontrada'), { status: 404 });
  if (invoice.estado === 'authorized') return { success: true, alreadyExists: true, invoice };

  if (invoice.estado !== 'uncertain' && invoice.estado !== 'pending') {
    throw Object.assign(new Error(`La factura no está en estado recuperable (${invoice.estado})`), { status: 400 });
  }

  const intento = getStoredIntento(invoice);
  if (!intento) {
    throw Object.assign(new Error('No hay intento ARCA guardado para recuperar este comprobante'), { status: 409, code: 'ARCA_INTENTO_MISSING' });
  }

  const { client, mod } = await getClient(nativeDb);
  try {
    const r = await client.recuperarComprobante(intento);
    const now = Date.now();
    const actor = opts?.user ? { name: String(opts.user.name || opts.user.email || '').slice(0,120), role: String(opts.user.role || '').slice(0,40) } : null;
    if (actor) {
      nativeDb.prepare(`UPDATE fiscal_invoices SET issued_by_name=COALESCE(issued_by_name, ?), issued_by_role=COALESCE(issued_by_role, ?), updated_at=? WHERE id=?`).run(actor.name, actor.role, now, id);
    }
    if (r.estado === 'autorizado') {
      const updated = markInvoiceAuthorized(nativeDb, id, r.resultado, intento, client);
      logger.info(`[ARCA] Comprobante recuperado factura=${id} cbteNro=${updated.cbte_nro} cae=${updated.cae || '-'}`);
      return { success: true, recovered: true, invoice: updated, recovery: { estado: r.estado } };
    }
    if (r.estado === 'no_emitido') {
      logger.warn(`[ARCA] Recuperación: comprobante factura=${id} no emitido; reintentable.`);
      nativeDb.prepare(
        `UPDATE fiscal_invoices SET estado='rejected', error_code='ARCA_NO_EMITIDO', error_message=?, response_json=?, updated_at=? WHERE id=?`
      ).run(
        'ARCA informó que el comprobante no fue emitido. Se puede reintentar con el mismo número.',
        JSON.stringify({ recovery: r }),
        Date.now(),
        id
      );
      return { success: false, recovered: true, retryable: true, invoice: nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id=?').get(id), recovery: r };
    }
    if (r.estado === 'conflicto') {
      logger.error(`[ARCA] Recuperación: conflicto en factura=${id}. Requiere revisión manual.`);
      nativeDb.prepare(
        `UPDATE fiscal_invoices SET estado='conflict', error_code='ARCA_CONFLICTO', error_message=?, response_json=?, updated_at=? WHERE id=?`
      ).run(
        'ARCA informó conflicto: el número existe con otros datos. Requiere revisión manual.',
        JSON.stringify({ recovery: r }),
        Date.now(),
        id
      );
      return { success: false, conflict: true, invoice: nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id=?').get(id), recovery: r };
    }
    throw Object.assign(new Error('Respuesta de recuperación ARCA desconocida'), { status: 502 });
  } catch (err) {
    if (err?.name === 'ArcaRechazoError') {
      const normalized = normalizeArcaError(err);
      nativeDb.prepare(
        `UPDATE fiscal_invoices SET estado='rejected', error_code=?, error_message=?, response_json=?, updated_at=? WHERE id=?`
      ).run(normalized.code || 'ARCA_RECHAZO', normalized.message, JSON.stringify({ recoveryError: normalized }), Date.now(), id);
      return { success: false, rejected: true, invoice: nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id=?').get(id), error: normalized };
    }
    const normalized = normalizeArcaError(err);
    nativeDb.prepare(
      `UPDATE fiscal_invoices SET error_code=?, error_message=?, response_json=?, updated_at=? WHERE id=?`
    ).run(normalized.code || 'ARCA_RECOVERY_ERROR', normalized.message, JSON.stringify({ recoveryError: normalized, intento }), Date.now(), id);
    throw Object.assign(new Error(normalized.message), { status: err.status || 502, code: normalized.code, details: normalized });
  }
}

function ensureFiscalTable(nativeDb) {
  nativeDb.exec(`
    CREATE TABLE IF NOT EXISTS fiscal_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      cbte_tipo INTEGER NOT NULL,
      pto_vta INTEGER NOT NULL,
      cbte_nro INTEGER,
      doc_tipo INTEGER DEFAULT 99,
      doc_nro TEXT DEFAULT '0',
      concepto INTEGER DEFAULT 1,
      moneda TEXT DEFAULT 'PES',
      cotizacion REAL DEFAULT 1,
      total REAL NOT NULL DEFAULT 0,
      neto REAL DEFAULT 0,
      iva REAL DEFAULT 0,
      cae TEXT,
      cae_vto TEXT,
      resultado TEXT,
      estado TEXT NOT NULL DEFAULT 'pending',
      error_code TEXT,
      error_message TEXT,
      request_json TEXT,
      response_json TEXT,
      qr_url TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      issued_at INTEGER,
      issued_by_name TEXT,
      issued_by_role TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_order_id ON fiscal_invoices(order_id);
    CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_estado ON fiscal_invoices(estado);
    CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_cbte ON fiscal_invoices(pto_vta, cbte_tipo, cbte_nro);
  `);
  try { nativeDb.exec(`ALTER TABLE fiscal_invoices ADD COLUMN issued_by_name TEXT`); } catch {}
  try { nativeDb.exec(`ALTER TABLE fiscal_invoices ADD COLUMN issued_by_role TEXT`); } catch {}
  try {
    nativeDb.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_fiscal_invoices_order_active
      ON fiscal_invoices(order_id)
      WHERE estado IN ('authorized','pending','uncertain')
    `);
  } catch (e) {
    logger.warn('[ARCA] No se pudo crear índice único fiscal activo (puede haber duplicados previos):', e.message);
  }
}

function listInvoicesByOrder(nativeDb, orderId) {
  ensureFiscalTable(nativeDb);
  return nativeDb.prepare(
    'SELECT * FROM fiscal_invoices WHERE order_id = ? ORDER BY id DESC'
  ).all(Number(orderId));
}

function getInvoiceById(nativeDb, invoiceId) {
  ensureFiscalTable(nativeDb);
  const id = Number(invoiceId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return nativeDb.prepare('SELECT * FROM fiscal_invoices WHERE id = ?').get(id) || null;
}

function getInvoiceStatus(nativeDb, orderId) {
  const rows = listInvoicesByOrder(nativeDb, orderId);
  const authorized = rows.find(r => r.estado === 'authorized') || null;
  return { authorized, invoices: rows };
}

module.exports = {
  INTEGRATION_KEYS,
  MVP_SUPPORTED,
  getConfig,
  getPublicConfig,
  saveConfig,
  validateMvpConfig,
  createInvoiceForOrder,
  recoverInvoice,
  getInvoiceStatus,
  getInvoiceById,
  ensureFiscalTable,
  getArcaModule,
  normalizeArcaError,
  _setArcaModuleForTesting,
  _clearArcaModuleForTesting,
};
