'use strict';

const logger = require('../logger');
const { resolveBackupDir, listSnapshots, createSnapshot } = require('./db-backup');

// ============================================================
//  SERVICIO DE BACKUP AUTOMÁTICO
//  Ejecuta una copia consistente de la DB cada 24hs mientras el
//  proceso esté activo. Mantiene un máximo de 14 copias
//  automáticas rotando las más antiguas.
// ============================================================

const AUTO_PREFIX = 'backup';
const AUTO_KEEP = 14;

async function runAutoBackupLogic(native, opts = {}) {
  const dbPath = opts.dbPath;
  const backupDir = opts.backupDir || (dbPath ? resolveBackupDir(dbPath) : null);
  if (!native || !backupDir) {
    logger.warn('📦 [Backup] Sin base de datos o ruta configurada; se omite el respaldo.');
    return { skipped: true };
  }

  logger.info('📦 [Backup] Verificando necesidad de respaldo...');
  try {
    const files = listSnapshots(backupDir)
      .filter((entry) => entry.file.startsWith(`${AUTO_PREFIX}-`));
    const now = Date.now();
    const oneDayMs = 24 * 60 * 60 * 1000;

    if (files.length === 0 || (now - files[0].createdAt) > oneDayMs) {
      const snapshot = await createSnapshot(native, {
        backupDir,
        prefix: AUTO_PREFIX,
        keep: AUTO_KEEP,
      });
      logger.info('✅ [Backup] Nuevo respaldo creado:', snapshot.file);
      return snapshot;
    }

    logger.info('⌛ [Backup] Respaldo reciente detectado. No es necesario crear uno nuevo.');
    return { skipped: true, latest: files[0].file };
  } catch (err) {
    logger.error('⚠️ [Backup] Error en el gestor de backups:', err.message);
    return { error: err.message };
  }
}

// ── Triggers de ejecución ─────────────────────────────────────
// A. Al arrancar (con delay de 5s para que el server esté estable)
// B. Cada 24 horas exactas mientras esté encendido
function startAutoBackup(native, opts = {}) {
  setTimeout(() => { runAutoBackupLogic(native, opts); }, 5000);
  setInterval(() => { runAutoBackupLogic(native, opts); }, 24 * 60 * 60 * 1000);
}

module.exports = { runAutoBackupLogic, startAutoBackup, AUTO_PREFIX };
