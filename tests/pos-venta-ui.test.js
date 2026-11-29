/**
 * Regresiones de la pantalla Venta: texto legible, una sola pestaña por
 * categoría, tarjetas grandes y uniformes, carrito compacto y controles visibles.
 */
const fs = require('fs');
const path = require('path');

const VENTA_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pos-venta.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

function ruleContaining(selector, marker) {
  let start = -1;
  while ((start = CSS_SRC.indexOf(selector, start + 1)) >= 0) {
    const block = CSS_SRC.slice(start, CSS_SRC.indexOf('}', start) + 1);
    if (block.includes(marker)) return block;
  }
  return '';
}

describe('UI de Venta', () => {
  test('selector de mesa y estados usan texto legible, sin mojibake ni emojis', () => {
    expect(VENTA_SRC).not.toMatch(/ðŸ|Ã³|Ã¡|Ã­|â”€|â€œ|â€/);
    expect(VENTA_SRC).toContain('<option value="">Seleccionar mesa...</option>');
    expect(VENTA_SRC).toContain('<option value="">Seleccionar mesero...</option>');
    expect(VENTA_SRC).toContain('"Ocupada":"billing"===t.status?"En cuenta":"Libre"');
  });

  test('las categorías de inventario se fusionan con las del menú por nombre', () => {
    expect(VENTA_SRC).toContain('function normalizePOSCategoryName');
    expect(VENTA_SRC).toContain('catId:posCategoryIdForInventory(t.category)');
    expect(VENTA_SRC).toContain('if(e.has(o))return;e.add(o);a.push(');
  });

  test('carrito vacío usa un estado compacto y los botones siguen visibles', () => {
    expect(VENTA_SRC).toContain('pos-order-items${0===s.items.length?" is-empty":""}');
    expect(VENTA_SRC).toContain('classList.toggle("is-empty"');
    expect(CSS_SRC).toContain('.pos-order-items.is-empty{');
    expect(CSS_SRC).toContain('.btn-pos.btn-cobrar{');
    expect(CSS_SRC).toContain('body:has(.pos-layout){');
  });

  test('las cards usan un único generador y ajustan el texto sin tocar ventas', () => {
    expect(VENTA_SRC).toContain('function posProductCardHTML');
    expect(VENTA_SRC).toContain('r.map(t=>posProductCardHTML(');
    expect(VENTA_SRC).toContain('return posProductCardHTML(t,{stock:stock,stockColor:stockColor})');
    expect(VENTA_SRC).toContain('function fitPOSCardText');
    expect(VENTA_SRC.split('fitPOSCardText()').length - 1).toBe(3);
    expect(VENTA_SRC).toContain('class="price-main"');
    expect(VENTA_SRC).toContain('window.addEventListener("resize"');
    expect(VENTA_SRC).toContain('new ResizeObserver');
    expect(VENTA_SRC).not.toContain('object-fit:cover');
  });

  test('la imagen llena el cuadro fijo con object-fit cover', () => {
    expect(CSS_SRC).toContain('.pos-card-media{');
    expect(CSS_SRC).toContain('object-fit:cover!important');
    expect(CSS_SRC).toContain('object-position:center!important');
    expect(CSS_SRC).toContain('background:#070c13');
    expect(ruleContaining('.pos-card-media img', 'object-fit:cover')).toContain('height:100%');
    expect(VENTA_SRC).toContain('class="pos-card-media"');
    expect(CSS_SRC).toContain('.pos-card-media img[data-placeholder]{');
    expect(CSS_SRC).toContain('opacity:.24!important');
    expect(VENTA_SRC).toContain('data-placeholder="1"');
    expect(VENTA_SRC).toContain('function posLogoPlaceholder()');
    expect(VENTA_SRC).toContain('S.config&&S.config.logo');
  });

  test('grilla uniforme, nombre de hasta 3 líneas y precio dorado alineado', () => {
    expect(CSS_SRC).toContain('--card-h:312px');
    expect(CSS_SRC).toContain('height:var(--card-h)');
    expect(CSS_SRC).toContain('grid-template-columns:repeat(auto-fill,minmax(180px,1fr))');
    const nameRule = ruleContaining('.pos-item .name{', 'height:var(--name-h)');
    expect(nameRule).toContain('height:var(--name-h)');
    expect(nameRule).toContain('line-height:1');
    expect(nameRule).toContain('font-size:1.25rem');
    expect(nameRule).toContain('font-weight:800');
    expect(nameRule).toContain('color:#fff!important');
    expect(nameRule).not.toContain('-webkit-line-clamp');
    expect(VENTA_SRC).toContain('size>12');
    const priceRule = ruleContaining('.pos-item .price{', 'height:var(--price-h)');
    expect(priceRule).toContain('height:var(--price-h)');
    expect(priceRule).toContain('font-size:1.25rem');
    expect(priceRule).toContain('white-space:nowrap');
    expect(priceRule).toContain('color:var(--accent)!important');
    expect(VENTA_SRC).toContain('size>11');
  });

  test('distribución responsive sin deformar tarjetas', () => {
    for (const query of [
      '@media (max-width:1200px)',
      '@media (max-width:900px)',
      '@media (max-width:768px)',
      '@media (max-width:520px)',
    ]) {
      expect(CSS_SRC).toContain(query);
    }
    expect(CSS_SRC).toContain('grid-template-columns:repeat(3,minmax(0,1fr))');
    expect(CSS_SRC).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
    expect(CSS_SRC).toContain('--card-h:292px');
    expect(CSS_SRC).toContain('--card-h:274px');
    expect(CSS_SRC).toContain('--card-h:286px');
    expect(CSS_SRC).toContain('--media-h:calc(var(--card-h)/2)');
    expect(CSS_SRC).toContain('--name-h:98px');
    expect(CSS_SRC).toContain('--name-h:88px');
    expect(CSS_SRC).toContain('--name-h:79px');
    expect(CSS_SRC).toContain('--name-h:85px');
    expect(CSS_SRC).toContain('--price-h:32px');
  });

  test('imágenes automáticas por variantes del nombre del producto', () => {
    for (const file of [
      'hamburguesa-doble.jpg',
      'hamburguesa-simple.jpg',
      'Pizza-chica.jpg',
      'Pizza-grande.jpg',
    ]) {
      expect(fs.existsSync(path.join(__dirname, '..', 'public', 'assets', 'productos', file))).toBe(true);
    }
    expect(VENTA_SRC).toContain('const POS_PRODUCT_IMAGES');
    expect(VENTA_SRC).toContain('const POS_PRODUCT_IMAGE_VARIANTS');
    expect(VENTA_SRC).toContain('function normalizePOSProductImageName');
    expect(VENTA_SRC).toContain('function posAutoProductImage');
    expect(VENTA_SRC).toContain('const auto=posAutoProductImage(item.name)');
    expect(VENTA_SRC.indexOf('if(item.image_url)')).toBeLessThan(VENTA_SRC.indexOf('const auto=posAutoProductImage(item.name)'));
    for (const variant of [
      'hamburguesa doble',
      'hamburguesa simple',
      'hamburguesa clasica',
      'pizza grande',
      'pizza familiar',
      'pizza chica',
      'pizza pequeña',
      'pizza',
    ]) {
      expect(VENTA_SRC).toContain(variant);
    }
  });

  test('el carrito muestra la misma imagen del producto en cada ítem', () => {
    expect(VENTA_SRC).toContain('function posCartItemImageHTML');
    expect(VENTA_SRC).toContain('${posCartItemImageHTML(e.sample)}');
    expect(VENTA_SRC.split('posCartItemsHTML(').length - 1).toBeGreaterThanOrEqual(3);
    expect(VENTA_SRC).toContain('getProductImagePriority({type:type,origId:origId})');
    expect(CSS_SRC).toContain('.pos-cart-thumb{');
    expect(CSS_SRC).toContain('.pos-cart-thumb img');
    expect(CSS_SRC).toContain('object-fit:cover!important');
    expect(CSS_SRC).toContain('.pos-cart-thumb-placeholder img');
    expect(CSS_SRC).toContain('opacity:.28!important');
  });

  test('productos eliminados no se muestran ni se pueden agregar desde el POS', () => {
    expect(VENTA_SRC).toContain('S.menuItems.filter(t=>t.available&&!t.deleted)');
    expect(VENTA_SRC).toContain('if(!e||!e.available||e.deleted)return;');
    expect(VENTA_SRC).toContain('if(!o||!e&&o.deleted)');
  });

  test('la subcategoría define la imagen de hamburguesas y pizzas', () => {
    expect(VENTA_SRC).toContain('const POS_SUBCATEGORY_IMAGES');
    expect(VENTA_SRC).toContain('function posSubcategoryForItem');
    expect(VENTA_SRC).toContain('function posSubcategoryImage');
    expect(VENTA_SRC).toContain('const bySubcat=posSubcategoryImage(item)');
    expect(VENTA_SRC.indexOf('const subcat=posSubcategoryForItem(item);')).toBeLessThan(
      VENTA_SRC.indexOf('const auto=posAutoProductImage(item.name)')
    );
    for (const name of ['simple', 'sencilla', 'doble', 'grande', 'familiar', 'chica', 'pequena', 'mini']) {
      expect(VENTA_SRC).toContain(name);
    }
  });
});
