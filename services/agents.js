// ============================================================
//  services/agents.js — Puente Node -> agentes Python
//  Solo lectura: los scripts abren la SQLite y emiten JSON.
// ============================================================

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const AGENTS_DIR = path.join(__dirname, '..', 'agents');

const AGENTS = Object.freeze({
  pedido_sugerido: { file: 'pedido_sugerido.py', label: 'Pedido sugerido', icon: 'shopping_cart', priority: 'alta' },
  costo_por_plato: { file: 'costo_por_plato.py', label: 'Costo por plato', icon: 'restaurant_menu', priority: 'alta' },
  demanda: { file: 'demanda.py', label: 'Demanda', icon: 'trending_up', priority: 'media' },
  turnos: { file: 'turnos.py', label: 'Turnos', icon: 'calendar_month', priority: 'media' },
  comisiones_delivery: { file: 'comisiones_delivery.py', label: 'Comisiones delivery', icon: 'moped', priority: 'media' },
  reputacion: { file: 'reputacion.py', label: 'Reputación', icon: 'reviews', priority: 'baja' }
});

function listAgents() {
  return Object.entries(AGENTS).map(([name, meta]) => ({ name, ...meta }));
}

function isKnownAgent(name) {
  return Object.prototype.hasOwnProperty.call(AGENTS, name);
}

function getDbPath() {
  if (process.env.LMM_AGENTS_DB) return process.env.LMM_AGENTS_DB;
  const appData = process.env.APPDATA
    || (process.platform === 'darwin'
      ? path.join(process.env.HOME, 'Library', 'Preferences')
      : path.join(process.env.HOME, '.local', 'share'));
  return path.join(appData, 'la-mente-maestra', 'database.sqlite');
}

function getPythonCommand() {
  return process.env.LMM_AGENTS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

/**
 * Ejecuta un agente y resuelve con el JSON que imprimió en stdout.
 * `spawnFn` y `dbPath` son inyectables para tests.
 */
function runAgent(name, { dbPath = getDbPath(), timeoutMs = 30000, spawnFn = spawn } = {}) {
  if (!isKnownAgent(name)) {
    return Promise.reject(Object.assign(new Error(`Agente desconocido: ${name}`), { code: 'UNKNOWN_AGENT' }));
  }

  const script = path.join(AGENTS_DIR, AGENTS[name].file);
  if (!fs.existsSync(script)) {
    return Promise.reject(Object.assign(new Error(`No se encontró ${AGENTS[name].file}`), { code: 'AGENT_FILE_MISSING' }));
  }

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(getPythonCommand(), [script, '--db', dbPath], {
        cwd: AGENTS_DIR,
        windowsHide: true
      });
    } catch (err) {
      return reject(err);
    }

    let out = '';
    let errOut = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      if (child && typeof child.kill === 'function') child.kill();
      finish(reject, Object.assign(new Error(`Timeout ejecutando agente ${name}`), { code: 'AGENT_TIMEOUT' }));
    }, timeoutMs);

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', chunk => { out += chunk.toString(); });
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', chunk => { errOut += chunk.toString(); });
    }

    child.on('error', err => finish(reject, err));

    child.on('close', code => {
      if (code !== 0) {
        return finish(reject, Object.assign(
          new Error(errOut.trim() || `El agente ${name} terminó con código ${code}`),
          { code: 'AGENT_FAILED' }
        ));
      }

      try {
        const parsed = JSON.parse(out.trim());
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.hallazgos)) {
          throw new Error('Salida inválida');
        }
        finish(resolve, parsed);
      } catch (parseErr) {
        finish(reject, Object.assign(
          new Error(`Salida JSON inválida del agente ${name}: ${parseErr.message}`),
          { code: 'AGENT_BAD_OUTPUT' }
        ));
      }
    });
  });
}

module.exports = { AGENTS_DIR, AGENTS, listAgents, isKnownAgent, getDbPath, getPythonCommand, runAgent };
