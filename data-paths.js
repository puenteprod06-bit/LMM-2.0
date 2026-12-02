'use strict';

// ============================================================
//  data-paths.js — Rutas de datos compartidas
//  Centraliza la carpeta de datos de la app para que db.js, main.js
//  y cualquier rutina de backup/restore resuelvan el mismo archivo.
// ============================================================

const path = require('path');

function getAppDataPath() {
  return process.env.APPDATA
    || (process.platform === 'darwin'
      ? path.join(process.env.HOME, 'Library', 'Preferences')
      : path.join(process.env.HOME, '.local', 'share'));
}

function getDbDir() {
  return path.join(getAppDataPath(), 'la-mente-maestra');
}

function getDbPath() {
  return path.join(getDbDir(), 'database.sqlite');
}

module.exports = { getAppDataPath, getDbDir, getDbPath };
