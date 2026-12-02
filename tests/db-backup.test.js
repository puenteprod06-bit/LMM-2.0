'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const request = require('supertest');
const { buildTestApp } = require('./helpers/testApp');

const {
  createSnapshot,
  verifyDatabaseFile,
  stageRestore,
  applyPendingRestore,
  cancelPendingRestore,
  hasPendingRestore,
  resolveBackupDir,
  listSnapshots,
} = require('../services/db-backup');

function createTestDb(dbPath, marker = 'original') {
  const native = new Database(dbPath);
  native.pragma('journal_mode = WAL');
  native.exec(`
    CREATE TABLE config (id INTEGER PRIMARY KEY, restaurant_name TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL);
    CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER);
    CREATE TABLE menu_items (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE inventory (id INTEGER PRIMARY KEY, name TEXT);
  `);
  native.prepare('INSERT INTO config (id, restaurant_name) VALUES (1, ?)').run(marker);
  native.prepare('INSERT INTO orders (id, total) VALUES (1, 1500)').run();
  return native;
}

describe('db-backup - copias SQLite consistentes', () => {
  let tmp, dbPath, backupDir;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmm-backup-test-'));
    dbPath = path.join(tmp, 'database.sqlite');
    backupDir = resolveBackupDir(dbPath);
  });

  afterEach(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  test('crea una copia verificable con los datos actuales', async () => {
    const native = createTestDb(dbPath, 'La Mente Maestra');
    const snapshot = await createSnapshot(native, { dbPath, prefix: 'manual', keep: 5 });
    native.close();

    expect(fs.existsSync(snapshot.path)).toBe(true);
    expect(snapshot.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.size).toBeGreaterThan(512);

    const verified = verifyDatabaseFile(snapshot.path);
    expect(verified.ok).toBe(true);
    expect(verified.tables).toEqual(expect.arrayContaining(['config', 'orders', 'order_items', 'menu_items', 'inventory']));

    const copy = new Database(snapshot.path, { readonly: true });
    expect(copy.prepare('SELECT restaurant_name FROM config WHERE id=1').get().restaurant_name).toBe('La Mente Maestra');
    copy.close();
  });

  test('rechaza archivos que no son SQLite y copias sin tablas mínimas', () => {
    const notSqlite = path.join(tmp, 'nota.txt');
    fs.writeFileSync(notSqlite, 'esto no es una base de datos');
    expect(() => verifyDatabaseFile(notSqlite)).toThrow(/SQLite/i);

    const emptyDbPath = path.join(tmp, 'empty.sqlite');
    const empty = new Database(emptyDbPath);
    empty.exec('CREATE TABLE otra (id INTEGER)');
    empty.close();
    expect(() => verifyDatabaseFile(emptyDbPath)).toThrow(/tablas requeridas/i);
  });

  test('rota copias viejas del mismo prefijo', async () => {
    const native = createTestDb(dbPath);
    for (let i = 0; i < 3; i += 1) {
      await createSnapshot(native, { dbPath, prefix: 'manual', keep: 2 });
    }
    native.close();

    const manual = listSnapshots(backupDir).filter((s) => s.file.startsWith('manual-'));
    expect(manual).toHaveLength(2);
  });

  test('stageRestore valida, deja pendiente y applyPendingRestore reemplaza la base', async () => {
    const native = createTestDb(dbPath, 'version-vieja');
    const snapshot = await createSnapshot(native, { dbPath, prefix: 'manual', keep: 5 });

    // Después de la copia la base cambia: la restauración debe volver a "version-vieja".
    native.prepare('UPDATE config SET restaurant_name=? WHERE id=1').run('version-nueva');
    native.close();

    const staged = stageRestore(native, { dbPath, backupDir, sourceFile: snapshot.file });
    expect(staged.ok).toBe(true);
    expect(staged.source).toBe(snapshot.file);
    expect(hasPendingRestore(dbPath)).toBe(true);

    const applied = applyPendingRestore({ dbPath, backupDir });
    expect(applied.applied).toBe(true);
    expect(applied.safetyBackup).toBeTruthy();
    expect(fs.existsSync(applied.safetyBackup)).toBe(true);
    expect(hasPendingRestore(dbPath)).toBe(false);

    const restored = new Database(dbPath, { readonly: true });
    expect(restored.prepare('SELECT restaurant_name FROM config WHERE id=1').get().restaurant_name).toBe('version-vieja');
    restored.close();

    // El respaldo de seguridad conserva el estado previo a restaurar.
    const safety = new Database(applied.safetyBackup, { readonly: true });
    expect(safety.prepare('SELECT restaurant_name FROM config WHERE id=1').get().restaurant_name).toBe('version-nueva');
    safety.close();
  });

  test('stageRestore no acepta archivos fuera de la carpeta de backups', () => {
    const native = createTestDb(dbPath);
    const outside = path.join(tmp, 'otra.sqlite');
    fs.copyFileSync(dbPath, outside);
    expect(() => stageRestore(native, { dbPath, backupDir, sourceFile: '../otra.sqlite' }))
      .toThrow(/carpeta de backups/i);
    native.close();
  });

  test('cancelPendingRestore descarta la restauración pendiente', async () => {
    const native = createTestDb(dbPath);
    const snapshot = await createSnapshot(native, { dbPath, prefix: 'manual', keep: 5 });
    native.close();

    stageRestore(native, { dbPath, backupDir, sourceFile: snapshot.file });
    expect(hasPendingRestore(dbPath)).toBe(true);
    expect(cancelPendingRestore(dbPath)).toBe(true);
    expect(hasPendingRestore(dbPath)).toBe(false);
    expect(applyPendingRestore({ dbPath, backupDir }).applied).toBe(false);
  });
});

describe('db-backup - rutas /api/system', () => {
  let app, db, tmp, dbPath;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmm-backup-routes-'));
    dbPath = path.join(tmp, 'database.sqlite');
    ({ app, db } = buildTestApp({ withOwnerSession: true, dbFile: dbPath }));
    // Contraseña de propietario que usan los tests del helper.
    db._native.prepare('UPDATE config SET master_pass=? WHERE id=1')
      .run(require('bcrypt').hashSync('testpass123', 10));
  });

  afterEach(() => {
    try { db._native.close(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  test('crea una copia y la lista', async () => {
    const created = await request(app).post('/api/system/backup').send({});
    expect(created.status).toBe(200);
    expect(created.body.success).toBe(true);
    expect(created.body.backup.file).toMatch(/^manual-.*\.sqlite$/);
    expect(fs.existsSync(created.body.backup.path)).toBe(true);

    const list = await request(app).get('/api/system/backups');
    expect(list.status).toBe(200);
    expect(list.body.success).toBe(true);
    expect(list.body.pendingRestore).toBe(false);
    expect(list.body.backups.map((b) => b.file)).toContain(created.body.backup.file);
  });

  test('rechaza restaurar con contraseña incorrecta y acepta la correcta', async () => {
    const created = await request(app).post('/api/system/backup').send({});
    const file = created.body.backup.file;

    const wrong = await request(app)
      .post('/api/system/restore')
      .send({ file, password: 'incorrecta' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_PASSWORD');

    const ok = await request(app)
      .post('/api/system/restore')
      .send({ file, password: 'testpass123' });
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body.restartRequired).toBe(true);
    expect(hasPendingRestore(dbPath)).toBe(true);

    const list = await request(app).get('/api/system/backups');
    expect(list.body.pendingRestore).toBe(true);

    const cancel = await request(app).post('/api/system/restore/cancel').send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.removed).toBe(true);
    expect(hasPendingRestore(dbPath)).toBe(false);
  });

  test('solo owner puede crear o restaurar copias', async () => {
    db._native.prepare('UPDATE local_session SET role=?, is_client=1 WHERE id=1').run('cashier');

    const backup = await request(app).post('/api/system/backup').send({});
    expect(backup.status).toBe(403);
    expect(backup.body.code).toBe('FORBIDDEN');

    const restore = await request(app)
      .post('/api/system/restore')
      .send({ file: 'manual-x.sqlite', password: 'testpass123' });
    expect(restore.status).toBe(403);
  });

  test('descarga solo nombres simples dentro de la carpeta de backups', async () => {
    const created = await request(app).post('/api/system/backup').send({});
    const file = created.body.backup.file;

    const ok = await request(app).get(`/api/system/backups/${encodeURIComponent(file)}/download`);
    expect(ok.status).toBe(200);

    const traversal = await request(app).get('/api/system/backups/..%2Fdatabase.sqlite/download');
    expect([400, 404]).toContain(traversal.status);
    expect(traversal.status).not.toBe(200);
  });

  test('diagnóstico incluye estado de base, copias y fiscal sin secretos', async () => {
    await request(app).post('/api/system/backup').send({});
    const res = await request(app).get('/api/system/diagnostics');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const d = res.body.diagnostics;
    expect(d.app.version).toBeTruthy();
    expect(d.database.path).toBe(dbPath);
    expect(d.database.exists).toBe(true);
    expect(d.database.sizeBytes).toBeGreaterThan(0);
    expect(d.backups.count).toBeGreaterThanOrEqual(1);
    expect(d.fiscal.enabled).toBe(false);
    expect(d.fiscal).not.toHaveProperty('keyPath');
    expect(JSON.stringify(d)).not.toContain('testpass123');
  });
});
