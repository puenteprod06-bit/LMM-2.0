'use strict';
// Cada archivo de prueba usa su propia carpeta de datos temporal. Sin esto,
// `npm test` abría la base real del local instalada en esa PC.
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'lmm-test-'));
