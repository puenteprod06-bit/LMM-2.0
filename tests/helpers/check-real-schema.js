'use strict';
// Abre una base NUEVA con db.js (como una PC recién instalada) y revisa que
// tenga todo lo que usan los tests y las consultas del programa.
// Lo ejecuta tests/real-schema.test.js en un proceso aparte.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..', '..');
process.chdir(root);
const { db } = require('../../db');
require('../../routes/mercadopago')(db, { requireSession: () => {}, requireOwner: () => {} });
require('../../services/comandas').createComandas({ db, getConfig: () => ({}) }).stop();
const real = db._native;
const problems = [];
// Columnas que solo existen en la base de prueba; el programa no las usa.
const TEST_ONLY = new Set(['local_session.user_id', 'menu_ingredients.id', 'tables.name', 'tables.zone_id']);

const model = new Database(':memory:');
const helper = fs.readFileSync(path.join(__dirname, 'testApp.js'), 'utf8');
for (const sql of helper.match(/`CREATE (?:TABLE|UNIQUE INDEX|INDEX)[\s\S]*?`/g)) model.exec(sql.slice(1, -1));
for (const { name } of model.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'").all()) {
  const have = real.pragma(`table_info(${name})`).map((c) => c.name);
  for (const c of model.pragma(`table_info(${name})`)) if (!have.includes(c.name) && !TEST_ONLY.has(`${name}.${c.name}`)) problems.push(`${name}.${c.name}`);
}

const files = ['routes', 'services', 'seeds', '.'].flatMap((dir) =>
  fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f)));
let checked = 0;
for (const file of files) {
  if (/sync-engine|printer-modules|(^|[\\/])db\.js/.test(file)) continue; // solo corren con la nube activada
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  for (const [, , sql] of text.matchAll(/(['"`])((?:SELECT|INSERT|UPDATE|DELETE)\b(?:(?!\1)[\s\S])*)\1/g)) {
    if (sql.includes('${')) continue;
    checked++;
    try { real.prepare(sql); } catch (err) {
      if (/no such (column|table)|has no column/.test(err.message)) problems.push(`${file}: ${err.message}`);
    }
  }
}
process.stdout.write(`\nRESULT ${JSON.stringify({ checked, problems: [...new Set(problems)] })}\n`);
process.exit(0);
