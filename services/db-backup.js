'use strict';

// ============================================================
//  db-backup.js
//  Copias consistentes de la base SQLite y restauración segura.
//
//  - createSnapshot(): usa la API de backup online de better-sqlite3
//    (o VACUUM INTO) en vez de copiar el archivo vivo, que con WAL
//    puede quedar inconsistente.
//  - verifyDatabaseFile(): valida cabecera, integrity_check y tablas
//    mínimas antes de aceptar una copia.
//  - stageRestore(): deja la copia validada como "pendiente".
//  - applyPendingRestore(): se ejecuta antes de abrir la DB al
//    arrancar; respalda la base actual y aplica la pendiente.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REQUIRED_TABLES = ['config', 'orders', 'order_items', 'menu_items', 'inventory'];
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'binary');

function resolveBackupDir(dbPath) {
  return path.join(path.dirname(dbPath), 'backups');
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertSafeFileInside(dir, filePath) {
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(filePath);
  if (path.dirname(resolvedFile) !== resolvedDir) {
    throw Object.assign(new Error('La copia debe estar dentro de la carpeta de backups'), {
      status: 400,
      code: 'BACKUP_PATH_INVALID',
    });
  }
  return resolvedFile;
}

function verifyDatabaseFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 512) {
    throw Object.assign(new Error('El archivo no es una base SQLite válida'), {
      status: 400,
      code: 'BACKUP_INVALID',
    });
  }

  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(16);
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!header.equals(SQLITE_HEADER)) {
    throw Object.assign(new Error('El archivo no tiene cabecera SQLite'), {
      status: 400,
      code: 'BACKUP_INVALID',
    });
  }

  // better-sqlite3 se carga recién acá: la app principal ya lo tiene
  // compilado para Electron y los tests también.
  const Database = require('better-sqlite3');
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check');
    const first = Array.isArray(integrity) ? integrity[0] : integrity;
    const value = first && (first.integrity_check || Object.values(first)[0]);
    if (String(value).toLowerCase() !== 'ok') {
      throw Object.assign(new Error('La copia falló integrity_check'), {
        status: 400,
        code: 'BACKUP_CORRUPT',
      });
    }
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all().map((row) => row.name);
    const missing = REQUIRED_TABLES.filter((name) => !tables.includes(name));
    if (missing.length) {
      throw Object.assign(new Error(`La copia no tiene las tablas requeridas: ${missing.join(', ')}`), {
        status: 400,
        code: 'BACKUP_SCHEMA_INVALID',
      });
    }
    return { ok: true, size: stat.size, sha256: sha256File(filePath), tables };
  } finally {
    db.close();
  }
}

async function writeSnapshot(native, dest) {
  try {
    await native.backup(dest);
  } catch (err) {
    // Fallback sincrónico: VACUUM INTO genera una copia consistente.
    try { fs.rmSync(dest, { force: true }); } catch {}
    const escaped = String(dest).replace(/'/g, "''");
    native.exec(`VACUUM INTO '${escaped}'`);
  }
}

async function createSnapshot(native, opts = {}) {
  const backupDir = opts.backupDir || (opts.dbPath ? resolveBackupDir(opts.dbPath) : null);
  if (!backupDir) throw Object.assign(new Error('Ruta de base de datos no disponible'), { status: 500 });
  if (!native) throw Object.assign(new Error('Base de datos no disponible'), { status: 500 });

  fs.mkdirSync(backupDir, { recursive: true });
  const prefix = String(opts.prefix || 'backup');
  const dest = path.join(backupDir, `${prefix}-${timestamp()}-${crypto.randomBytes(3).toString('hex')}.sqlite`);

  await writeSnapshot(native, dest);
  const info = verifyDatabaseFile(dest);
  const keep = Number.isInteger(opts.keep) && opts.keep > 0 ? opts.keep : 14;
  rotateSnapshots(backupDir, prefix, keep);

  return {
    ok: true,
    file: path.basename(dest),
    path: dest,
    size: info.size,
    sha256: info.sha256,
    createdAt: Date.now(),
  };
}

/**
 * Copia de seguridad antes de que una versión nueva agregue su tabla.
 * Se hace una sola vez, solo si la base ya tiene pedidos, y es sincrónica:
 * la tabla no se crea hasta que la copia terminó.
 */
function snapshotBeforeUpgrade(native, { dbPath, table }) {
  try {
    const exists = native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (exists || !dbPath || !fs.existsSync(dbPath)) return null;
    if (!native.prepare('SELECT 1 FROM orders LIMIT 1').get()) return null;
    const dir = resolveBackupDir(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `antes-de-actualizar-${timestamp()}.sqlite`);
    native.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return dest;
  } catch (err) {
    require('../logger').warn('[Backup] No se pudo copiar la base antes de actualizar:', err.message);
    return null;
  }
}

function listSnapshots(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) return [];
  return fs.readdirSync(backupDir)
    .filter((name) => /^[A-Za-z0-9._-]+\.sqlite$/.test(name))
    .map((name) => {
      const filePath = path.join(backupDir, name);
      let stat = null;
      try { stat = fs.statSync(filePath); } catch { return null; }
      if (!stat.isFile()) return null;
      return {
        file: name,
        size: stat.size,
        createdAt: stat.mtimeMs,
        label: name.replace(/\.sqlite$/, ''),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

function rotateSnapshots(backupDir, prefix, keep) {
  const files = fs.readdirSync(backupDir)
    .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.sqlite'))
    .map((name) => ({ name, path: path.join(backupDir, name), time: fs.statSync(path.join(backupDir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of files.slice(keep)) {
    try {
      fs.unlinkSync(old.path);
    } catch {}
  }
}

function pendingPaths(dbPath) {
  return {
    pending: `${dbPath}.restore-pending`,
    metadata: `${dbPath}.restore-pending.json`,
  };
}

function hasPendingRestore(dbPath) {
  return !!dbPath && fs.existsSync(pendingPaths(dbPath).pending);
}

function cancelPendingRestore(dbPath) {
  if (!dbPath) return false;
  const { pending, metadata } = pendingPaths(dbPath);
  let removed = false;
  for (const file of [pending, metadata]) {
    try {
      if (fs.existsSync(file)) { fs.rmSync(file, { force: true }); removed = true; }
    } catch {}
  }
  return removed;
}

function stageRestore(native, { dbPath, backupDir, sourceFile }) {
  if (!dbPath) throw Object.assign(new Error('Ruta de base de datos no disponible'), { status: 500 });
  const dir = backupDir || resolveBackupDir(dbPath);
  const raw = String(sourceFile || '');
  // Solo se aceptan nombres simples dentro de la carpeta de backups:
  // cualquier separador o ".." se rechaza antes de tocar el filesystem.
  if (!raw || raw !== path.basename(raw)) {
    throw Object.assign(new Error('La copia debe estar dentro de la carpeta de backups'), {
      status: 400,
      code: 'BACKUP_PATH_INVALID',
    });
  }
  const source = assertSafeFileInside(dir, path.join(dir, raw));
  if (!fs.existsSync(source)) {
    throw Object.assign(new Error('La copia seleccionada no existe'), { status: 404, code: 'BACKUP_NOT_FOUND' });
  }

  const verified = verifyDatabaseFile(source);
  const { pending, metadata } = pendingPaths(dbPath);
  fs.copyFileSync(source, pending);
  verifyDatabaseFile(pending);

  const meta = {
    source: path.basename(source),
    sha256: verified.sha256,
    stagedAt: Date.now(),
    size: verified.size,
  };
  fs.writeFileSync(metadata, JSON.stringify(meta, null, 2), 'utf8');

  return { ok: true, ...meta, pendingFile: path.basename(pending) };
}

function applyPendingRestore({ dbPath, backupDir } = {}) {
  if (!dbPath) return { applied: false, reason: 'no-db-path' };
  const { pending, metadata } = pendingPaths(dbPath);
  if (!fs.existsSync(pending)) return { applied: false, reason: 'no-pending' };

  verifyDatabaseFile(pending);

  const dir = backupDir || resolveBackupDir(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  let safetyBackup = null;

  if (fs.existsSync(dbPath)) {
    // Al arrancar nadie más tiene abierta la base: forzamos checkpoint
    // del WAL y recién después copiamos el archivo.
    try {
      const Database = require('better-sqlite3');
      const current = new Database(dbPath);
      try { current.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
      current.close();
    } catch {}
    safetyBackup = path.join(dir, `pre-restore-${timestamp()}.sqlite`);
    fs.copyFileSync(dbPath, safetyBackup);
    try { verifyDatabaseFile(safetyBackup); } catch { safetyBackup = null; }
  }

  for (const suffix of ['-wal', '-shm']) {
    try { fs.rmSync(`${dbPath}${suffix}`, { force: true }); } catch {}
  }

  fs.renameSync(pending, dbPath);
  try { fs.rmSync(metadata, { force: true }); } catch {}

  return { applied: true, safetyBackup, restoredAt: Date.now() };
}

module.exports = {
  snapshotBeforeUpgrade,
  resolveBackupDir,
  verifyDatabaseFile,
  createSnapshot,
  listSnapshots,
  stageRestore,
  applyPendingRestore,
  hasPendingRestore,
  cancelPendingRestore,
  assertSafeFileInside,
  REQUIRED_TABLES,
};
