'use strict';
// Las demás pruebas usan una base armada a mano. Esta usa la que db.js crea en
// una PC nueva: en la 2.3.3 le faltaban columnas y la app no mostraba nada.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('una instalación nueva tiene todas las tablas y columnas que usa el programa', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmm-nueva-'));
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'helpers', 'check-real-schema.js')], {
      env: { ...process.env, APPDATA: dir, LMM_INVENTORY_SYNC_V8: '0', ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8',
    });
    const result = JSON.parse(out.match(/RESULT (.*)/)[1]);
    expect(result.checked).toBeGreaterThan(200);
    expect(result.problems).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
