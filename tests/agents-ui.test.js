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
    expect(js).toContain('fetch(`/api/agents/${encodeURIComponent(name)}`)');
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

  test('base.py adapta el esquema real sin escribir en la base', () => {
    const base = read('agents/base.py');
    expect(base).toContain('CREATE TEMP VIEW sales AS');
    expect(base).toContain('CREATE TEMP VIEW recipes AS');
    expect(base).toContain("o.status = 'delivered'");
    expect(base).toContain('agents.suppliers');
    expect(base).toContain('agents.holidays');
  });

  test('el instalador incluye el directorio agents', () => {
    expect(read('package.json')).toContain('"agents/**/*"');
  });
});
