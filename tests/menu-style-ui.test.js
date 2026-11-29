/**
 * Regresiones del nuevo estilo del Menú: botones de acción uniformes y
 * tarjetas oscuras/doradas dentro de los modales de categorías, promos y platos.
 */
const fs = require('fs');
const path = require('path');

const MENU_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-menu.js'), 'utf8');
const UTILS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-utils.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

describe('Estilo del Menú', () => {
  test('los botones de categorías, promos y nuevo plato comparten formato', () => {
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--cat" onclick="openCatModal()"');
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--promo" onclick="openPromoManager()"');
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--new" onclick="openMIModal()"');
    expect(MENU_SRC).not.toContain('style="background:linear-gradient(135deg,#f59e0b,#d97706);color:white;border:none"');
    expect(CSS_SRC).toContain('.menu-header-actions .menu-action-btn{flex:1 1 auto}');
  });

  test('los modales del Menú usan una clase propia que no se filtra a otras pantallas', () => {
    expect(UTILS_SRC).toContain('o.classList.remove("menu-modal","caja-central-modal")');
    expect(MENU_SRC.split('document.getElementById("modal").classList.add("menu-modal")').length - 1).toBe(4);
    expect(CSS_SRC).toContain('#modal.menu-modal{');
  });

  test('las tarjetas de gestión tienen estilo oscuro con borde dorado', () => {
    expect(MENU_SRC).toContain('class="menu-manager-list"');
    expect(MENU_SRC).toContain('class="menu-manager-card menu-cat-row"');
    expect(MENU_SRC).toContain('class="menu-manager-card menu-promo-card"');
    expect(MENU_SRC).toContain('class="menu-manager-card menu-subcat-row"');
    expect(MENU_SRC).toContain('class="form-group menu-manager-card menu-form-card"');
    expect(CSS_SRC).toContain('.menu-modal .menu-manager-card{');
    expect(CSS_SRC).toContain('border:1px solid rgba(197,160,89,.24)!important');
  });

  test('los controles internos y las pestañas siguen la misma paleta', () => {
    expect(CSS_SRC).toContain('#menu-tabs .pos-cat.active{');
    expect(CSS_SRC).toContain('#menu-subcat-bar .pos-subcat-btn.active{');
    expect(CSS_SRC).toContain('.menu-modal .icon-option.active{');
    expect(CSS_SRC).toContain('.menu-modal input:not([type=hidden]):not([type=checkbox]),');
    expect(CSS_SRC).toContain('.menu-promotion-badge{');
  });

  test('los botones del pie de los modales también se unifican', () => {
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--close" onclick="closeModal()"');
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--save" onclick="saveMI(');
    expect(MENU_SRC).toContain('class="menu-action-btn menu-action-btn--promo" onclick="_saveNewPromo()"');
  });
});
