// ============================================================
//  pos-entry.js — Pantalla de entrada
//  · Primera vez en la PC: el dueño crea su contraseña. Sin cuentas,
//    sin internet y sin esperar que nadie active nada.
//  · Después: el dueño entra con su contraseña; el personal, con su PIN.
// ============================================================

const WHATSAPP_NUMBER = '5491176612221';
const REGISTRATION_KEY = 'mente_maestra_registration';

// btoa() solo no soporta ñ ni acentos: se codifica primero en UTF-8.
function encodeSecret(text) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

async function postJson(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data.success !== false, status: res.status, data };
}

function setEntryError(id, message = '') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message;
  el.style.display = message ? 'block' : 'none';
}

/** Abre WhatsApp con el texto escrito. La persona decide si lo manda. */
function openWhatsAppHelp(text) {
  window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`, '_blank');
}

// ── Mostrar la entrada ───────────────────────────────────────
function showEntry() {
  localStorage.removeItem(REGISTRATION_KEY);
  const wall = document.getElementById('register-wall');
  const wasOpen = wall.style.display === 'flex';
  wall.style.display = 'flex';
  document.getElementById('main-app').style.display = 'none';
  document.getElementById('sidebar').style.display = 'none';
  for (const id of ['onboarding-panel', 'onboarding-fab']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  const pass = document.getElementById('login-pass');
  if (pass) pass.value = '';
  if (typeof resetPinDisplay === 'function') resetPinDisplay();
  if (!wasOpen) window.electronAPI?.appLocked?.();
  refreshEntry();
}

function showEntryStep(step) {
  for (const id of ['owner-login-form', 'owner-setup-form', 'owner-setup-remote', 'owner-recovery-form', 'owner-code-panel']) {
    const el = document.getElementById(id);
    if (el) el.style.display = id === step ? '' : 'none';
  }
  const tabs = document.querySelector('#login-float-card .login-tabs');
  if (tabs) tabs.style.display = step === 'owner-login-form' ? '' : 'none';
  const focus = { 'owner-login-form': 'login-pass', 'owner-setup-form': 'setup-restaurant', 'owner-recovery-form': 'recovery-code' }[step];
  if (focus) setTimeout(() => document.getElementById(focus)?.focus(), 100);
}

async function refreshEntry() {
  try {
    const status = await (await fetch('/api/auth/setup-status')).json();
    if (status.needsSetup) {
      switchLoginTab('owner');
      showEntryStep(status.canSetup ? 'owner-setup-form' : 'owner-setup-remote');
      return;
    }
    showEntryStep('owner-login-form');
    const place = document.getElementById('login-place');
    if (place) place.textContent = status.restaurant || '';
    const forgot = document.getElementById('login-forgot');
    if (forgot) forgot.style.display = status.isMainPc ? '' : 'none';
    // Desde un celular o tablet casi siempre entra el personal.
    if (!status.isMainPc) switchLoginTab('client');
  } catch {
    showEntryStep('owner-login-form');
    setEntryError('login-error', 'No se pudo conectar con la PC principal.');
  }
}

// ── Primera vez ──────────────────────────────────────────────
let _pendingUser = null;

async function doOwnerSetup() {
  const restaurant = document.getElementById('setup-restaurant').value.trim();
  const pass = document.getElementById('setup-pass').value;
  const again = document.getElementById('setup-pass2').value;
  setEntryError('setup-error');
  if (!restaurant) return setEntryError('setup-error', 'Escribí el nombre del local.');
  if (pass.trim().length < 6) return setEntryError('setup-error', 'La contraseña tiene que tener al menos 6 caracteres.');
  if (pass !== again) return setEntryError('setup-error', 'Las contraseñas no son iguales.');

  const btn = document.getElementById('setup-btn');
  btn.disabled = true;
  try {
    const { ok, status, data } = await postJson('/api/auth/setup', { restaurant, password: encodeSecret(pass) });
    if (!ok) {
      setEntryError('setup-error', data.message || 'No se pudo guardar.');
      if (status === 409) refreshEntry();
      return;
    }
    _pendingUser = data.user;
    showRecoveryCode(data.recoveryCode, true);
  } catch {
    setEntryError('setup-error', 'Error de conexión con el servidor.');
  } finally {
    btn.disabled = false;
  }
}

function showRecoveryCode(code, firstTime) {
  document.getElementById('entry-code').textContent = code;
  document.getElementById('entry-help').style.display = firstTime ? '' : 'none';
  document.getElementById('entry-code-btn').textContent = firstTime ? 'Ya lo anoté, empezar' : 'Ya lo anoté, entrar';
  showEntryStep('owner-code-panel');
}

async function finishEntryCode() {
  const user = _pendingUser;
  _pendingUser = null;
  document.getElementById('entry-code').textContent = '';
  for (const id of ['setup-pass', 'setup-pass2', 'recovery-code', 'recovery-pass']) document.getElementById(id).value = '';
  if (user) return enterApp(user);
  refreshEntry();
}

function askFreeDiagnosis() {
  const name = document.getElementById('setup-restaurant').value.trim();
  openWhatsAppHelp(`Hola, instalé La Mente Maestra${name ? ` en ${name}` : ''} y quiero el diagnóstico gratis.`);
}

// ── Entrar ───────────────────────────────────────────────────
async function enterApp(user) {
  localStorage.setItem(REGISTRATION_KEY, JSON.stringify(user));
  // Cada rol empieza en su primera sección permitida.
  if (!canAccess(S.currentPage)) {
    const page = ROLES_CONFIG[user.role]?.access[0];
    if (page) {
      updateState('currentPage', page, 'pos-entry');
      const item = document.querySelector(`.nav-item[data-page="${page}"]`);
      document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n === item));
      document.getElementById('page-title').textContent = item?.querySelector('.nav-text')?.textContent || '';
    }
  }
  await bootApp(user);
  if (typeof reconnectSocket === 'function') reconnectSocket();
  if (user.role === 'owner' && typeof POSOnboarding !== 'undefined') POSOnboarding.init();
  render();
}

async function doOwnerLogin() {
  const input = document.getElementById('login-pass');
  setEntryError('login-error');
  if (!input.value) return setEntryError('login-error', 'Escribí tu contraseña.');
  try {
    const { ok, status, data } = await postJson('/api/login/owner', { password: encodeSecret(input.value) });
    if (!ok) {
      if (status === 409) return refreshEntry();
      return setEntryError('login-error', status === 429 ? data.message : 'La contraseña no es correcta.');
    }
    input.value = '';
    await enterApp(data.user);
  } catch (e) {
    console.error('[Entrada]', e);
    setEntryError('login-error', 'Error de conexión con el servidor.');
  }
}

async function doClientLogin() {
  const name = document.getElementById('client-name').value.trim();
  const pin = document.getElementById('client-pin').value.trim();
  setEntryError('client-error');
  const fail = (message) => {
    setEntryError('client-error', message);
    if (typeof _shakePinDots === 'function') _shakePinDots();
  };
  if (!name) return fail('Escribí tu nombre.');
  try {
    const { ok, data } = await postJson('/api/login/staff', { name, pin });
    if (!ok) return fail(data.message || 'Nombre o PIN incorrecto.');
    resetPinDisplay();
    await enterApp(data.user);
  } catch (e) {
    console.error('[Entrada]', e);
    fail('Error de conexión con la PC principal.');
  }
}

// ── Olvidé mi contraseña ─────────────────────────────────────
async function doOwnerRecovery() {
  const recoveryCode = document.getElementById('recovery-code').value.trim();
  const pass = document.getElementById('recovery-pass').value;
  setEntryError('recovery-error');
  if (!recoveryCode) return setEntryError('recovery-error', 'Escribí el código de recuperación.');
  if (pass.trim().length < 6) return setEntryError('recovery-error', 'La contraseña nueva tiene que tener al menos 6 caracteres.');
  try {
    const { ok, data } = await postJson('/api/auth/reset-local', { recoveryCode, password: encodeSecret(pass) });
    if (!ok) return setEntryError('recovery-error', data.message || 'No se pudo cambiar la contraseña.');
    const login = await postJson('/api/login/owner', { password: encodeSecret(pass) });
    _pendingUser = login.ok ? login.data.user : null;
    showRecoveryCode(data.recoveryCode, false);
  } catch {
    setEntryError('recovery-error', 'Error de conexión con el servidor.');
  }
}

async function recoverByEmail() {
  setEntryError('recovery-error');
  const { ok, data } = await postJson('/api/auth/recover-email').catch(() => ({ ok: false, data: {} }));
  setEntryError('recovery-error', ok
    ? 'Te mandamos un enlace a tu email. Cambiá la clave ahí y entrá con la nueva.'
    : data.message || 'No se pudo enviar el email.');
}

// ── Salir ────────────────────────────────────────────────────
async function confirmarLogout() {
  closeModal();
  await postJson('/api/auth/logout').catch(() => {});
  if (typeof reconnectSocket === 'function') reconnectSocket();
  showEntry();
}

// ── Sesión vencida: volver a la entrada en vez de mostrar errores ──
(function watchSession() {
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await original(...args);
    if (res.status === 401 && localStorage.getItem(REGISTRATION_KEY)) {
      const body = await res.clone().json().catch(() => ({}));
      if (body.code === 'NO_SESSION' && localStorage.getItem(REGISTRATION_KEY)) showEntry();
    }
    return res;
  };
})();

document.addEventListener('DOMContentLoaded', async () => {
  const enter = (id, fn) => document.getElementById(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') fn(); });
  enter('login-pass', doOwnerLogin);
  enter('setup-pass2', doOwnerSetup);
  enter('recovery-pass', doOwnerRecovery);

  const saved = JSON.parse(localStorage.getItem(REGISTRATION_KEY) || 'null');
  if (!saved) return refreshEntry();
  // La pantalla recuerda un rol, pero manda el servidor: si no coinciden
  // hay que volver a entrar.
  try {
    const { success, user } = await (await fetch('/api/auth/session')).json();
    if (!success || user.role !== saved.role) showEntry();
  } catch { /* sin conexión: la app muestra los datos guardados */ }
});
