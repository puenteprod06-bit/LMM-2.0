'use strict';
// Borra las carpetas temporales de las pruebas al terminar.
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = async () => {
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith('lmm-test-')) continue;
    try { fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true }); } catch { /* en uso: lo limpia el sistema */ }
  }
};
