'use strict';

// ============================================================
//  check-release-env.js
//  Valida `.env.runtime` antes de empaquetar un instalador.
//
//  - Falla si el flag V8 viene activado (debe quedar 0/ausente en release).
//  - Falla si se intentan empaquetar secretos de servidor.
//  - Advierte si faltan credenciales de Firebase/administrador.
//
//  Uso: node scripts/check-release-env.js
// ============================================================

const fs   = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, '..', '.env.runtime');

const RECOMMENDED = [
  'FIREBASE_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_DATABASE_URL',
  'FIREBASE_PROJECT_ID',
  'ADMIN_EMAIL'
];

// Nunca deben viajar dentro del instalador.
const FORBIDDEN = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_AUTH_PASSWORD',
  'DATABASE_URL',
  'TELEMETRY_API_KEY',
  'ADMIN_KEY',
  'RESET_TOKEN'
];

function parseEnv(contents) {
  const env = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    env[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

function main() {
  if (!fs.existsSync(ENV_PATH)) {
    console.error('❌ Falta .env.runtime. Copiá .env.runtime.example y completá la configuración.');
    process.exit(1);
  }

  const contents = fs.readFileSync(ENV_PATH, 'utf8');
  const env = parseEnv(contents);
  const errors = [];
  const warnings = [];

  if (env.LMM_INVENTORY_SYNC_V8 && env.LMM_INVENTORY_SYNC_V8 !== '0') {
    errors.push('LMM_INVENTORY_SYNC_V8 debe ser 0 o estar ausente en .env.runtime (release).');
  }

  for (const key of FORBIDDEN) {
    if (env[key]) errors.push(`${key} no debe incluirse en el instalador.`);
  }

  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(contents)) {
    errors.push('.env.runtime contiene una clave privada; usá fiscal-secrets/ fuera del paquete.');
  }

  for (const key of RECOMMENDED) {
    if (!env[key]) warnings.push(`${key} está vacío en .env.runtime.`);
  }

  for (const warning of warnings) console.warn(`⚠️  ${warning}`);
  for (const error of errors) console.error(`❌ ${error}`);

  if (errors.length) {
    console.error('\nBuild de release abortado.');
    process.exit(1);
  }

  if (warnings.length) {
    console.warn('\n⚠️  El instalador se generará sin esas credenciales. Revisalo antes de distribuir.');
  } else {
    console.log('✅ .env.runtime listo para release.');
  }
}

main();
