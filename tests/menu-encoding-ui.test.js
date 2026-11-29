/**
 * Regresión de codificación del Menú: los textos deben estar en UTF-8 real,
 * sin símbolos doble-codificados ni palabras ilegibles.
 */
const fs = require('fs');
const path = require('path');

const MENU_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-menu.js'), 'utf8');

describe('Codificación del Menú', () => {
  test('no quedan caracteres doble-codificados', () => {
    expect(MENU_SRC).not.toMatch(/Ã|Â|ðŸ|â€|ï¸|ï¿½/);
  });

  test('los textos visibles están escritos correctamente', () => {
    expect(MENU_SRC).toContain('>Menú</h3>');
    expect(MENU_SRC).toContain('Categorías');
    expect(MENU_SRC).toContain('Primero creá una categoría');
    expect(MENU_SRC).toContain('Nueva Categoría');
    expect(MENU_SRC).toContain('Sin subcategoría');
    expect(MENU_SRC).toContain('Gestor de Promociones');
    expect(MENU_SRC).toContain('No hay promos activas ahora');
    expect(MENU_SRC).toContain('Escandallo / Ingredientes');
  });

  test('los emojis de estado son válidos', () => {
    expect(MENU_SRC).toContain('📂');
    expect(MENU_SRC).toContain('🏷️');
    expect(MENU_SRC).toContain('✕ Desactivar');
  });
});
