/**
 * Regresión del fondo global: la foto debe verse más oscura/opaca en todas
 * las secciones, sin perder el efecto vidrio de paneles y tarjetas.
 */
const fs = require('fs');
const path = require('path');

const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

function rulesFor(selector) {
  let out = '';
  let start = -1;
  while ((start = CSS_SRC.indexOf(selector, start + 1)) >= 0) {
    out += CSS_SRC.slice(start, CSS_SRC.indexOf('}', start) + 1);
  }
  return out;
}

describe('Fondo global', () => {
  test('la foto de fondo sigue fija y aplicada al body', () => {
    const body = rulesFor('body{') + rulesFor('[data-theme=dark] body{');
    expect(body).toContain("url('assets/fondo.jpg')");
    expect(body).toContain('background-attachment:fixed');
    expect(body).toContain('var(--g-overlay)');
    expect(body).toContain('background-attachment:fixed');
  });

  test('Venta usa la misma foto de fondo que el resto de secciones', () => {
    const posBody = rulesFor('body:has(.pos-layout){');
    expect(posBody).toContain("url('assets/fondo.jpg')!important");
    expect(posBody).toContain('var(--g-overlay)');
    expect(posBody).toContain('background-attachment:fixed!important');
    expect(posBody).not.toContain('linear-gradient(135deg,#0b1018 0%,#111a28 100%)');
  });

  test('el velo oscuro es mucho más opaco en tema claro y oscuro', () => {
    expect(CSS_SRC).toContain('--g-overlay:linear-gradient(135deg,rgba(8,12,20,.78),rgba(8,12,20,.90))');
    expect(CSS_SRC).toContain('--g-overlay:linear-gradient(135deg,rgba(8,12,20,.86),rgba(8,12,20,.96))');
    expect(CSS_SRC).not.toContain('rgba(250,244,234,.28)');
    expect(CSS_SRC).not.toContain('rgba(235,228,216,.38)');
    expect(CSS_SRC).not.toContain('rgba(8,12,20,.24)');
    expect(CSS_SRC).not.toContain('rgba(8,12,20,.34)');
  });

  test('los paneles siguen legibles sobre el fondo oscuro sin perder el blur', () => {
    expect(CSS_SRC).toContain('--g-fill:rgba(255,255,255,.72)');
    expect(CSS_SRC).toContain('--g-fill-strong:rgba(255,255,255,.86)');
    expect(CSS_SRC).toContain('--g-fill:rgba(18,26,40,.28)');
    expect(CSS_SRC).toContain('--g-fill-strong:rgba(10,15,24,.42)');
    expect(CSS_SRC).toContain('--g-blur:blur(22px) saturate(160%)');
    expect(CSS_SRC).toContain('backdrop-filter:var(--g-blur)');
  });

  test('las manchas de color no aclaran el fondo oscurecido', () => {
    expect(CSS_SRC.split('radial-gradient(700px 450px at 8% 4%,rgba(197,160,89,.06),transparent 62%)').length - 1).toBe(3);
    expect(CSS_SRC.split('radial-gradient(650px 450px at 96% 92%,rgba(214,96,60,.04),transparent 62%)').length - 1).toBe(3);
    expect(CSS_SRC).not.toContain('radial-gradient(700px 450px at 8% 4%,rgba(197,160,89,.16),transparent 62%)');
    expect(CSS_SRC).not.toContain('radial-gradient(650px 450px at 96% 92%,rgba(214,96,60,.12),transparent 62%)');
  });
});
