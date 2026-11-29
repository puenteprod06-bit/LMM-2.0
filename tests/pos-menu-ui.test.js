/**
 * Regresiones de la pantalla Menú: las categorías filtran la tabla sin salir
 * de Menú y los platos muestran su imagen en lugar del emoji.
 */
const fs = require('fs');
const path = require('path');

const MENU_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-menu.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

describe('UI del Menú', () => {
  test('tocar una categoría filtra la tabla y no abre Venta', () => {
    expect(MENU_SRC).toContain('<div class="pos-cat ${Number(window._menuActiveCat)===Number(e.id)?"active":""}" onclick="fmCat(\'${e.id}\',this)"');
    expect(MENU_SRC).not.toContain('window._posCat=\'${e.id}\'; window._posSubcat=null; renderPOS()');
    expect(MENU_SRC).toContain('function fmCat');
    expect(MENU_SRC).toContain('document.querySelectorAll("#menu-tabs .tab, #menu-tabs .pos-cat")');
    expect(MENU_SRC).toContain('const cat=e?Number(e):null');
    expect(MENU_SRC).toContain('window._menuActiveCat=cat');
    expect(MENU_SRC).toContain('window._menuSubcat=null');
    expect(MENU_SRC).toContain('_menuShowSubcatBar(e)');
    expect(MENU_SRC).toContain('<div class="tab ${window._menuActiveCat?"":"active"}" onclick="fmCat(0,this)">Todos</div>');
  });

  test('los platos del menú usan la misma imagen resuelta que Venta', () => {
    expect(MENU_SRC).toContain('function menuProductImageHTML');
    expect(MENU_SRC).toContain('getProductImagePriority({type:"menu",origId:e&&e.id})');
    expect(MENU_SRC).toContain('${menuProductImageHTML(t)}');
    expect(MENU_SRC).not.toContain('style="font-size:2rem; color:var(--accent)">${t.emoji||"restaurant"}');
    expect(MENU_SRC).toContain('data-placeholder="1"');
  });

  test('la miniatura del menú mantiene cover y atenúa el logo de respaldo', () => {
    expect(CSS_SRC).toContain('.menu-product-thumb{');
    expect(CSS_SRC).toContain('object-fit:cover!important');
    expect(CSS_SRC).toContain('.menu-product-thumb img[data-placeholder]{');
    expect(CSS_SRC).toContain('opacity:.28!important');
    expect(CSS_SRC).toContain('object-fit:contain!important');
  });
});
