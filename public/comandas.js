'use strict';
// Pantalla en vivo de un área. La dirección decide cuál: /cocina o /bar.
(function () {
  const AREA = location.pathname.replace(/\W/g, '') === 'bar' ? 'bar' : 'cocina';
  const LABEL = AREA === 'bar' ? 'Bar' : 'Cocina';
  const WARN_MIN = 10;
  const LATE_MIN = 20;
  const $ = (id) => document.getElementById(id);
  const isDone = (i) => i.status === 'ready' || i.status === 'delivered';

  let orders = [];
  let known = null;        // ítems ya vistos, para avisar solo lo nuevo
  let skew = 0;            // diferencia con el reloj de la PC
  let socket = null;
  let audio = null;
  let loading = false;
  let again = false;

  document.title = LABEL;
  $('title').textContent = LABEL;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 401 && !url.startsWith('/api/login')) showLogin();
    return res;
  }

  // ── Datos ──────────────────────────────────────────────────
  async function load() {
    if (loading) { again = true; return; }
    loading = true;
    try {
      const res = await fetch(`/api/comandas/area/${AREA}`, { cache: 'no-store' });
      if (res.status === 401) return showLogin();
      if (!res.ok) throw new Error();
      const data = await res.json();
      $('login').hidden = true;
      skew = data.now - Date.now();
      const ids = new Set(data.orders.flatMap((o) => o.items.filter((i) => !isDone(i)).map((i) => i.id)));
      const fresh = known ? [...ids].filter((id) => !known.has(id)) : [];
      orders = data.orders;
      render(new Set(fresh));
      if (fresh.length) beep();
      known = new Set([...(known || []), ...ids]);
      connect();
    } catch {
      online(false);
    } finally {
      loading = false;
      if (again) { again = false; load(); }
    }
  }

  // ── Dibujo ─────────────────────────────────────────────────
  function place(o) {
    if (o.type === 'delivery') return 'Delivery';
    if (o.type === 'takeaway' || o.type === 'rapida') return 'Para llevar';
    return `Mesa ${o.mesa ?? '-'}`;
  }
  // El tiempo corre desde lo último que se agregó y todavía falta.
  const since = (o) => Math.min(...o.items.filter((i) => !isDone(i)).map((i) => i.createdAt || o.createdAt));
  const minutes = (o) => Math.max(0, Math.floor((Date.now() + skew - since(o)) / 60000));

  function tone(card, o) {
    const m = minutes(o);
    card.classList.toggle('is-warn', m >= WARN_MIN && m < LATE_MIN);
    card.classList.toggle('is-late', m >= LATE_MIN);
    card.querySelector('.wait').textContent = `${m} min`;
  }

  function card(o, fresh) {
    const node = el('article', 'order');
    node.dataset.id = o.id;
    if (o.items.some((i) => fresh.has(i.id))) node.classList.add('is-new');
    const head = el('header');
    head.append(el('span', 'place', place(o)), el('span', 'wait'));
    node.append(head, el('p', 'info', [`#${o.id}`, o.waiterName, o.customer].filter(Boolean).join(' · ')));

    const list = el('ul', 'items');
    for (const i of o.items) {
      const li = el('li');
      const btn = el('button', isDone(i) ? 'is-ready' : i.status === 'preparing' ? 'is-preparing' : '');
      btn.type = 'button';
      const text = el('span');
      text.append(el('span', 'n', i.name));
      if (i.note) text.append(el('span', 'note', i.note));
      btn.append(el('span', 'q', String(i.qty)), text);
      btn.setAttribute('aria-label', `${i.qty} ${i.name}: ${isDone(i) ? 'volver a pendiente' : 'marcar listo'}`);
      btn.onclick = () => act(btn, '/api/orders/update-item-status', { itemId: i.id, status: isDone(i) ? 'pending' : 'ready' });
      li.append(btn);
      list.append(li);
    }
    node.append(list);

    const foot = el('footer');
    if (o.items.some((i) => i.status === 'pending')) {
      const go = el('button', 'go', 'Empezar');
      go.onclick = () => startAll(go, o);
      foot.append(go);
    }
    const ready = el('button', 'ready', 'Todo listo');
    ready.onclick = () => act(ready, '/api/orders/update-bulk-items', { orderId: o.id, area: AREA, status: 'ready' });
    foot.append(ready);
    node.append(foot);
    tone(node, o);
    return node;
  }

  function render(fresh = new Set()) {
    const active = orders.filter((o) => o.items.some((i) => !isDone(i))).sort((a, b) => since(a) - since(b));
    const done = orders.filter((o) => o.items.every(isDone));
    $('count').textContent = active.length ? `${active.length} pendiente${active.length > 1 ? 's' : ''}` : '';
    $('board').replaceChildren(...(active.length ? active.map((o) => card(o, fresh)) : [el('p', 'empty', 'Sin pedidos pendientes')]));
    $('done').hidden = !done.length;
    $('done-list').replaceChildren(...done.slice(-6).reverse().map((o) => {
      const b = el('button', '', `${place(o)} #${o.id} · volver`);
      b.type = 'button';
      b.onclick = () => act(b, '/api/orders/update-bulk-items', { orderId: o.id, area: AREA, status: 'pending' });
      return b;
    }));
  }

  // ── Acciones ───────────────────────────────────────────────
  async function act(btn, url, body) {
    btn.disabled = true;
    try {
      const res = await post(url, body);
      if (!res.ok) throw new Error();
    } catch {
      online(false);
    } finally {
      btn.disabled = false;
      load();
    }
  }
  async function startAll(btn, o) {
    btn.disabled = true;
    // Solo lo pendiente: no retrocede lo que ya está listo.
    for (const i of o.items.filter((x) => x.status === 'pending')) {
      await post('/api/orders/update-item-status', { itemId: i.id, status: 'preparing' }).catch(() => online(false));
    }
    load();
  }

  // ── Conexión ───────────────────────────────────────────────
  function online(ok) {
    $('link').textContent = ok ? 'Conectado' : 'Sin conexión con la PC';
    $('link').classList.toggle('is-off', !ok);
  }
  function connect() {
    if (socket) return;
    socket = io({ reconnectionDelayMax: 5000 });
    socket.on('connect', () => { online(true); socket.emit('comandas:pantalla', { area: AREA }); load(); });
    socket.on('disconnect', () => online(false));
    socket.on('connect_error', (e) => { online(false); if (e.message === 'NO_SESSION') showLogin(); });
    socket.on('data:updated', load);
  }

  async function showLogin() {
    if (socket) { socket.close(); socket = null; }
    if (!$('login').hidden) return;
    $('login').hidden = false;
    $('login-title').textContent = `Pantalla de ${LABEL}`;
    const s = await fetch('/api/auth/setup-status').then((r) => r.json()).catch(() => ({}));
    $('login-place').textContent = s.needsSetup ? 'Primero configurá el local en la PC principal.' : (s.restaurant || '');
    $('name').focus();
  }
  $('login').onsubmit = async (e) => {
    e.preventDefault();
    $('login-error').textContent = '';
    try {
      const res = await post('/api/login/staff', { name: $('name').value.trim(), pin: $('pin').value.trim() });
      const data = await res.json();
      $('pin').value = '';
      if (!res.ok) { $('login-error').textContent = data.message || 'No se pudo entrar'; return; }
      $('login').hidden = true;
      load();
    } catch { $('login-error').textContent = 'Sin conexión con la PC'; }
  };

  // ── Sonido (el navegador exige un toque para permitirlo) ───
  function beep() {
    if (!audio) return;
    [0, 0.25].forEach((t) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.5, audio.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.01, audio.currentTime + t + 0.2);
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + t);
      o.stop(audio.currentTime + t + 0.22);
    });
  }
  function unlock() {
    if (audio) return;
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
    audio.resume();
    $('sound').textContent = 'Sonido activado';
    $('sound').setAttribute('aria-pressed', 'true');
  }
  $('sound').onclick = () => { unlock(); beep(); };
  document.addEventListener('pointerdown', unlock, { once: true });

  // Que la tablet no se apague (donde el navegador lo permite).
  const awake = () => { if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {}); };
  document.addEventListener('visibilitychange', () => { awake(); load(); });
  awake();

  setInterval(() => {
    $('clock').textContent = new Date(Date.now() + skew).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
    for (const node of document.querySelectorAll('.order')) {
      const o = orders.find((x) => String(x.id) === node.dataset.id);
      if (o && o.items.some((i) => !isDone(i))) tone(node, o);
    }
  }, 5000);
  // Respaldo: cada 30 s, o cada 5 s si la conexión en vivo está cortada.
  let ticks = 0;
  setInterval(() => { if (++ticks % 6 === 0 || !(socket && socket.connected)) { if ($('login').hidden) load(); } }, 5000);
  load();
})();
