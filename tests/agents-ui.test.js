'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Agentes — integración en la UI', () => {
  test('existe la pestaña Agentes y su script', () => {
    const html = read('public/index.html');
    expect(html).toContain('<div class="nav-item" data-page="agents">');
    expect(html).toContain('<script src="pos-agents.js">');
    expect(html).toContain('id="agents-topbar-btn"');

    // Debe quedar arriba del todo para no esconderse en el scroll del sidebar.
    expect(html.indexOf('data-page="agents"')).toBeLessThan(html.indexOf('data-page="pos"'));
  });

  test('el dispatcher y los permisos incluyen agents', () => {
    expect(read('public/pos-nav.js')).toContain('agents:()=>renderAgents()');

    const auth = read('public/pos-auth.js');
    expect(auth).toContain('"reports","agents","settings","history"');
    expect(auth).toContain('[data-page="agents"]');
    expect(auth).toContain('#agents-topbar-btn');
  });

  test('el panel llama a la API y pinta hallazgos', () => {
    const js = read('public/pos-agents.js');
    expect(js).toContain('async function renderAgents()');
    expect(js).toContain("fetch('/api/agents')");
    expect(js).toContain('fetch(`/api/agents/${encodeURIComponent(name)}`');
    expect(js).toContain('agentsResultHTML');
    expect(js).toContain('window.runAgentUI = runAgentUI;');
    expect(js).toContain('window.goToAgents = goToAgents;');
  });

  test('los estilos propios están presentes', () => {
    const css = read('public/styles.css');
    expect(css).toContain('.agents-console{');
    expect(css).toContain('.agent-card__btn{');
    expect(css).toContain('.agent-result__estado--warning{');
  });

  test('los agentes no dependen de Python ni de archivos sueltos', () => {
    const service = read('services/agents.js');
    expect(service).not.toMatch(/child_process|spawn\(/);
    expect(service).toContain('readonly: true');
    expect(fs.existsSync(path.join(root, 'agents'))).toBe(false);
  });

  test('pedir ayuda abre WhatsApp sin mandar datos del negocio', () => {
    const js = read('public/pos-agents.js');
    const fn = js.slice(js.indexOf('function askAgentHelp'), js.indexOf('async function renderAgents'));
    expect(fn).toContain('openWhatsAppHelp(');
    expect(fn).not.toMatch(/resumen|hallazgos|fetch\(/);
  });

  test('la app no carga nada de internet para dibujarse', () => {
    const remote = /(?:src|href)=["']https?:|url\(["']?https?:/;
    for (const f of ['public/index.html', 'public/comandas.html', 'public/styles.css', 'public/comandas.css', 'public/vendor/fonts.css']) {
      expect(read(f)).not.toMatch(remote);
    }
  });
});
