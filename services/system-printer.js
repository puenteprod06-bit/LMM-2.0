'use strict';

// Puente entre el servidor y la app de escritorio: main.js registra acá
// cómo imprimir en las impresoras instaladas en Windows. Si el servidor
// corre solo (sin la app), no hay puente y devuelve null.
let bridge = null;

module.exports = {
  /** { print(html, printerName) → { success, errorType }, list() → [{ name, isDefault }] } */
  setSystemPrinter(value) { bridge = value || null; },
  getSystemPrinter() { return bridge; },
};
