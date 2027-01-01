'use strict';
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const REAL_TARGET = Date.parse('2027-01-01T00:00:00-03:00');
const $ = (s, r = document) => r.querySelector(s);
const params = new URLSearchParams(location.search);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('cr_' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cr_' + k, JSON.stringify(v)); } catch {} }
};
const validId = id => /^[\w-]{11}$/.test(id);
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ':' + (s % 60).toFixed(1).padStart(4, '0').replace('.', ','); };
function fmtCount(ms) {
  const t = Math.ceil(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
}

/* ---------- hora real ---------- */
let clockSkew = 0, clockSynced = false;
async function syncClock() {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    try {
      const a = Date.now();
      const txt = await (await fetch('https://cloudflare.com/cdn-cgi/trace', { cache: 'no-store' })).text();
      const b = Date.now();
      const ts = parseFloat(/ts=([\d.]+)/.exec(txt)[1]) * 1000;
      samples.push({ rtt: b - a, skew: ts - (a + b) / 2 });
    } catch {}
  }
  if (samples.length) { samples.sort((x, y) => x.rtt - y.rtt); clockSkew = samples[0].skew; clockSynced = true; }
}
const realNow = () => Date.now() + clockSkew;

/* ---------- links ---------- */
function parseLink(text) {
  const m = /https?:\/\/\S+/.exec(text.trim());
  if (!m) return null;
  let u; try { u = new URL(m[0]); } catch { return null; }
  if (!/(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname)) return null;
  const v = u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v');
  if (v && validId(v)) return { id: v };
  const list = u.searchParams.get('list');
  return list && /^[\w-]{10,}$/.test(list) ? { list } : null;
}
async function titleOf(id) {
  try {
    const r = await fetch('https://noembed.com/embed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
    const j = await r.json();
    if (j.title) return j.author_name ? `${j.title} · ${j.author_name.replace(/ - Topic$/, '')}` : j.title;
  } catch {}
  return 'Tema ' + id;
}

/* ---------- reproductor propio para marcar la explosión ---------- */
let ytLoading;
function loadYT() {
  return ytLoading ||= new Promise(res => {
    window.onYouTubeIframeAPIReady = res;
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.append(s);
  });
}
function makeStudio(host, onDrop) {
  host.replaceChildren($('#studioTpl').content.cloneNode(true));
  const q = n => $(`[data-s="${n}"]`, host);
  let player, ready = false, id = null, drop = 60, testing = false, timer = 0, edited = 0, pending = null;
  const time = () => ready && player.getCurrentTime ? player.getCurrentTime() || 0 : 0;
  const dur = () => (ready && player.getDuration ? player.getDuration() : 0) || 300;
  function set(v) { drop = Math.max(0, Math.round(v * 10) / 10); edited = Date.now(); onDrop(drop, id); }
  function test() { if (!ready) return; testing = true; player.loadVideoById({ videoId: id, startSeconds: Math.max(0, drop - 5) }); }
  async function load(newId, d) {
    if (newId === id) { if (Date.now() - edited > 3000) drop = d; return; }
    id = newId; drop = d; testing = false; pending = newId;
    await loadYT();
    if (!player) {
      player = new YT.Player(q('yt'), { width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: { onReady: () => { ready = true; player.cueVideoById(pending); }, onError: () => { q('info').textContent = 'Este tema no se puede reproducir acá.'; } } });
    } else if (ready) player.cueVideoById(pending);
  }
  q('play').onclick = () => { if (!ready) return; testing = false; player.getPlayerState() === 1 ? player.pauseVideo() : player.playVideo(); };
  q('back').onclick = () => { if (ready) player.seekTo(Math.max(0, time() - 5), true); };
  q('mark').onclick = () => { if (ready && time() > 0) { testing = false; set(time() - 0.15); } };
  q('test').onclick = test;
  q('track').onclick = e => { if (!ready) return; const r = q('track').getBoundingClientRect(); testing = false; player.seekTo((e.clientX - r.left) / r.width * dur(), true); player.playVideo(); };
  for (const b of host.querySelectorAll('[data-n]')) b.onclick = () => { set(drop + Number(b.dataset.n)); clearTimeout(timer); timer = setTimeout(test, 700); };
  setInterval(() => {
    if (!host.offsetParent) return;
    const t = time(), left = drop - t, d = dur();
    q('head').style.left = Math.min(100, t / d * 100) + '%';
    q('boom').style.left = Math.min(100, drop / d * 100) + '%';
    q('info').textContent = testing && left > 0 && left <= 5 ? String(Math.ceil(left)) : testing && left <= 0 && left > -3 ? '💥' : `${fmt(t)} · 💥 ${fmt(drop)}`;
    if (testing && left <= -6) { testing = false; player.pauseVideo(); }
  }, 100);
  const stop = () => { testing = false; if (ready) player.pauseVideo(); };
  return { load, test, stop, get drop() { return drop; }, get id() { return id; } };
}

/* ---------- panel de control (tele y celu) ---------- */
function buildPanel(container, send) {
  container.replaceChildren($('#panelTpl').content.cloneNode(true));
  const k = n => $(`[data-k="${n}"]`, container);
  let lastList = '', state = null, selecting = false;
  const picked = new Set();
  const redraw = () => { lastList = ''; api.render(state); };
  const go = tab => {
    for (const el of container.querySelectorAll('[data-tab]')) el.hidden = el.dataset.tab !== tab;
    for (const b of container.querySelectorAll('[data-go]')) b.setAttribute('aria-pressed', b.dataset.go === tab);
  };
  go('musica');
  const studio = makeStudio(k('studio'), (v, id) => send({ a: 'setdrop', v, id }));
  // arrastrar para ordenar
  let dragging = null;
  const list = k('list');
  list.addEventListener('pointerdown', e => {
    const grip = e.target.closest('.grip');
    if (!grip) return;
    e.preventDefault();
    dragging = grip.closest('li'); dragging.classList.add('drag'); list.setPointerCapture(e.pointerId);
  });
  list.addEventListener('pointermove', e => {
    if (!dragging) return;
    const after = [...list.children].find(li => li !== dragging && e.clientY < li.getBoundingClientRect().top + li.offsetHeight / 2);
    list.insertBefore(dragging, after || null);
    const scroller = container.id === 'drawer' ? container : document.scrollingElement;
    if (e.clientY < 70) scroller.scrollTop -= 12; else if (e.clientY > innerHeight - 70) scroller.scrollTop += 12;
  });
  const drop = () => {
    if (!dragging) return;
    const li = dragging; dragging = null; li.classList.remove('drag');
    send({ a: 'move', id: li.dataset.id, before: li.nextElementSibling?.dataset.id, after: li.previousElementSibling?.dataset.id });
    lastList = '';
  };
  list.addEventListener('pointerup', drop);
  list.addEventListener('pointercancel', drop);
  async function share() {
    if (!state?.share) { k('status').textContent = 'Primero tiene que estar abierta la pantalla principal.'; return; }
    const data = { title: 'Cuenta regresiva 2027', text: 'Mirá la cuenta regresiva con nosotros. Pedime la clave para entrar.', url: state.share };
    try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(state.share); k('status').textContent = 'Link copiado.'; } }
    catch { k('status').textContent = state.share; }
  }
  container.addEventListener('click', e => {
    const t = e.target.closest('button[data-go]');
    if (t) { go(t.dataset.go); return; }
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a.startsWith('sel') || a === 'pick') {
      if (!state) return;
      if (a === 'selmode') { selecting = !selecting; picked.clear(); }
      else if (a === 'pick') picked.has(b.dataset.id) ? picked.delete(b.dataset.id) : picked.add(b.dataset.id);
      else if (a === 'selall') state.list.filter(x => inList(state, x)).forEach(x => picked.add(x.id));
      else picked.clear();
      redraw(); return;
    }
    if (a === 'folder') picked.clear();
    if (a === 'help') showTour(MARK_STEPS);
    else if (a === 'share') share();
    else if (a === 'folder') send({ a, name: b.dataset.name });
    else if (a === 'newlist') {
      const name = prompt('Nombre de la lista nueva:')?.trim();
      if (name) send({ a, name });
    } else if (a === 'renlist') {
      const to = prompt('Nuevo nombre:', state.active)?.trim();
      if (to) send({ a, name: state.active, to });
    } else if (a === 'dellist') {
      if (confirm(`¿Borrar la lista “${state.active}” y sus temas?`)) send({ a, name: state.active });
    } else if (a === 'add') {
      const found = k('link').value.match(/https?:\/\/(?:(?!https?:\/\/)[^\s,;<>])+/g) || [];
      const links = found.map(parseLink).filter(Boolean);
      if (!links.length) { k('status').textContent = 'Ese link no es de YouTube o YouTube Music.'; return; }
      if (links.map(l => send({ a: 'add', ...l, g: state?.active || undefined })).every(Boolean)) {
        k('link').value = '';
        const skipped = found.length - links.length;
        k('status').textContent = `Enviados ${links.length} links, van apareciendo en la lista.` + (skipped ? ` ${skipped} no eran de YouTube.` : '');
      }
    } else if (a === 'exact') {
      const m = /^(?:(\d{1,2}):)?(\d{1,3}(?:[.,]\d)?)$/.exec(k('exact').value.trim());
      if (!m) { k('status').textContent = 'Escribí el tiempo así: 1:12,5'; return; }
      if (send({ a: 'setdrop', v: Number(m[1] || 0) * 60 + Number(m[2].replace(',', '.')) })) k('exact').value = '';
    } else if (a === 'mark') send({ a, t: realNow() });
    else if (a === 'cand') { if (send({ a, id: b.dataset.id })) go('doce'); }
    else send({ a, v: b.dataset.v !== undefined ? Number(b.dataset.v) : undefined, id: b.dataset.id });
  });
  list.addEventListener('change', e => {
    if (e.target.tagName !== 'SELECT' || !e.target.value) return;
    let to = e.target.value;
    if (to === '+') to = prompt('Nombre de la lista nueva:')?.trim();
    if (to) send({ a: 'tolist', id: e.target.dataset.id, to });
    e.target.value = '';
  });
  k('moveto').addEventListener('change', e => {
    let to = e.target.value;
    e.target.value = '';
    if (to === '+') to = prompt('Nombre de la lista nueva:')?.trim();
    if (!to || !picked.size) return;
    if (send({ a: 'tolist', ids: [...picked], to })) { selecting = false; picked.clear(); redraw(); }
  });
  const api = {
    status(t) { k('status').textContent = t; },
    render(s) {
      state = s;
      k('count').textContent = s.party ? '¡Feliz 2027!' : fmtCount(s.left);
      k('status').textContent = (s.rehearsal ? 'ENSAYO en curso. ' : '') + (s.error || (s.started ? 'Tele lista.' : 'Tocá “Empezar” en la tele.'));
      const cur = s.list.find(x => x.id === s.current);
      k('playing').textContent = cur ? `${cur.title} · ${fmt(s.pos)}` : 'Nada sonando';
      k('toggle').textContent = cur && !s.paused ? '⏸' : '▶';
      k('vol').textContent = `${s.vol}%`;
      k('chars').textContent = s.chars ? '🧑 Personajes en la tele: sí' : '🧑 Personajes en la tele: no';
      const ed = s.list.find(x => x.id === s.editId), mid = s.list.find(x => x.id === s.midId);
      k('midTools').hidden = !ed;
      k('mid').textContent = ed ? `Editando: ${ed.title}. ${mid ? 'A las 00 va: ' + mid.title : ''}` : 'En la lista, tocá “Candidata” en los temas que quieras para las 00.';
      if (ed && k('studio').offsetParent) studio.load(ed.id, ed.drop);
      if (!mid) k('mid').textContent += ' Todavía no hay tema elegido para las 00.';
      k('lag').textContent = `Retraso actual: ${String(s.lag).replace('.', ',')} s`;
      const cands = s.list.filter(x => x.cand), n = tally(s);
      const voters = Object.keys(s.votes || {}).length;
      k('tally').textContent = cands.length < 2 ? 'Marcá al menos 2 candidatas (☆ en Música).' : `${voters ? `Votaron ${voters}. ` : ''}${cands.map(x => `${x.title}: ${n[x.id] || 0} 👍`).join(' · ')}`;
      k('gStart').hidden = s.game; k('gNav').hidden = !s.voting; k('gClose').hidden = !s.voting || s.gameIdx < 0;
      k('gPrev').hidden = k('gRep').hidden = s.gameIdx < 0;
      k('gHelp').hidden = !s.voting || s.gameIdx < 0;
      k('gNext').textContent = s.gameIdx < 0 ? '▶ Mostrar el primer video' : 'Siguiente ⏭';
      k('gNext').disabled = s.gameIdx >= cands.filter(x => !x.bad).length - 1; k('gEnd').hidden = !s.game;
      k('offset').textContent = `Adelanto actual: ${String(s.offset).replace('.', ',')} s`;
      k('selmode').textContent = selecting ? '✖ Cancelar selección' : '☑️ Seleccionar varios';
      k('selbar').hidden = !selecting;
      const opts = [picked.size ? `Mover ${picked.size} a…` : 'Marcá temas para moverlos', ...listNames(s).filter(n => n !== s.active)];
      const move = k('moveto');
      if (move.dataset.sig !== opts.join('|')) {
        move.dataset.sig = opts.join('|');
        move.replaceChildren(new Option(opts[0], ''), ...opts.slice(1).map(n => new Option(n, n)), new Option('＋ Lista nueva', '+'));
      }
      move.disabled = !picked.size;
      const sig = JSON.stringify([s.list, s.current, s.midId, s.editId, s.lists, s.active, selecting, [...picked]]);
      if (sig === lastList || dragging) return;
      lastList = sig;
      const row = (x, text, cls, actions) => {
        const li = document.createElement('li'); li.className = cls;
        const name = document.createElement('span'); name.textContent = text;
        const bar = document.createElement('div'); bar.className = 'row';
        for (const [a, label] of actions) {
          const b = document.createElement('button'); b.dataset.a = a; b.dataset.id = x.id; b.textContent = label; bar.append(b);
        }
        li.append(name, bar); return li;
      };
      const names = listNames(s);
      const chip = (a, text, name, on) => {
        const b = document.createElement('button'); b.dataset.a = a; b.textContent = text;
        if (name !== undefined) { b.dataset.name = name; b.setAttribute('aria-pressed', on); }
        return b;
      };
      k('folders').replaceChildren(
        chip('folder', `Todas (${s.list.length})`, '', !s.active),
        ...names.map(n => chip('folder', `${n} (${s.list.filter(x => groupOf(x) === n).length})`, n, s.active === n)),
        chip('newlist', '＋ Lista'));
      k('folderHint').textContent = s.active ? `Suena solo “${s.active}” (desde el próximo tema o con ⏭). Lo que pegues entra acá.` : 'Suena todo. Cada playlist que pegues acá queda en su propia lista.';
      k('folderTools').hidden = !s.active || s.active === 'General';
      list.replaceChildren(...s.list.filter(x => inList(s, x)).map(x => {
        const li = document.createElement('li'); li.dataset.id = x.id; li.className = x.id === s.current ? 'cur' : '';
        const btn = (cls, a, text, label) => {
          const b = document.createElement('button'); b.className = cls; b.textContent = text;
          if (a) { b.dataset.a = a; b.dataset.id = x.id; }
          if (label) b.setAttribute('aria-label', label);
          return b;
        };
        if (selecting) {
          const on = picked.has(x.id);
          li.classList.toggle('sel', on);
          li.append(btn('name', 'pick', `${on ? '☑️' : '⬜'} ${x.title}`));
          return li;
        }
        const folder = document.createElement('label'); folder.className = 'folder'; folder.textContent = '📁';
        const sel = document.createElement('select'); sel.dataset.id = x.id; sel.setAttribute('aria-label', 'Mover a otra lista');
        sel.append(new Option('Mover a…', ''), ...names.filter(n => n !== groupOf(x)).map(n => new Option(n, n)), new Option('＋ Lista nueva', '+'));
        folder.append(sel);
        li.append(
          btn('grip', '', '☰', 'Arrastrar para ordenar'),
          btn('name', 'play', (x.id === s.current ? '♪ ' : '') + (x.id === s.midId ? '🎆 ' : '') + x.title + (x.bad ? ' (no disponible)' : '')),
          folder,
          btn('', 'cand', x.cand ? '🌟' : '☆', 'Para las 00'),
          btn('', 'remove', '✕', 'Quitar'));
        return li;
      }));
      k('cands').replaceChildren(...s.list.filter(x => x.cand).map(x => row(x,
        (x.id === s.midId ? '★ A las 00: ' : '') + `${x.title} (explota ${fmt(x.drop)})`,
        'mid' + (x.id === s.editId ? ' cur' : ''),
        [['cand', 'Ajustar momento'], ['setmid', 'Elegir'], ['uncand', 'Sacar']])));
    }
  };
  return api;
}

const groupOf = x => x.g || 'General';
const inList = (s, x) => !s.active || groupOf(x) === s.active;
function listNames(s) {
  const names = new Set(s.lists || []);
  for (const x of s.list) if (x.g) names.add(x.g);
  if (names.size && s.list.some(x => !x.g)) names.add('General');
  return [...names];
}

/* ---------- tutorial ---------- */
const MARK_STEPS = [
  ['💥', 'Marcá la explosión', 'Es el momento en que la canción “revienta”. Tocá la barra de colores para acercarte, escuchá y tocá “¡Acá explota!” justo ahí.'],
  ['🎯', 'Ajustá y probá', 'Corregí con −1, −0,1, +0,1 o +1. Con “Probar en este equipo” ves la cuenta y si el golpe cae justo en la 💥.']
];
const GUEST_STEPS = [
  ['🎉', 'Elegimos el tema de las 00', 'Primero cada uno propone temas. Después jugamos en la tele para elegir cuál suena a las 12.'],
  ['🔗', 'Copiá el link', 'En YouTube o YouTube Music, en tu tema: Compartir → Copiar vínculo. Tiene que ser un tema, no una lista.'],
  ['🎵', 'Pegalo', 'Si solo querés que suene, pegá el link y tocá “Que suene en la fiesta”. Listo.'],
  ['💥', '¿Es para las 00?', 'Entonces tocá “Proponerlo para las 00” y marcá dónde explota.'],
  ...MARK_STEPS,
  ['✅', 'Proponelo', 'Tocá “Proponer con este momento” y esperá el cartel “¡Guardado!”. Podés proponer hasta 5.'],
  ['📺', 'Después: el juego', 'Mirá la tele. Pasan los videos de a uno con una cuenta de 30 segundos; en el cero saltan los personajes.'],
  ['👍', 'Votá', 'En este celu van a aparecer los botones. Tocá 👍 en los que te gusten (podés elegir varios). El que junte más suena a las 00; si hay empate, se sortea.']
];
function closeTour() { $('#tour')?.remove(); }
function showTour(steps) {
  closeTour();
  const el = document.createElement('div'); el.id = 'tour';
  el.innerHTML = '<div class="box" role="dialog" aria-modal="true"><div class="mut"></div><div class="icon"></div><h2></h2><p></p><div class="row"><button>Atrás</button><button class="main"></button></div><button>Saltar</button></div>';
  const [back, next, skip] = el.querySelectorAll('button');
  let i = 0;
  const draw = () => {
    const [icon, title, text] = steps[i];
    el.querySelector('.mut').textContent = `Paso ${i + 1} de ${steps.length}`;
    el.querySelector('.icon').textContent = icon; el.querySelector('h2').textContent = title; el.querySelector('p').textContent = text;
    back.disabled = !i; next.textContent = i === steps.length - 1 ? '¡Listo!' : 'Siguiente';
  };
  back.onclick = () => { i--; draw(); };
  next.onclick = () => { if (i === steps.length - 1) closeTour(); else { i++; draw(); } };
  skip.onclick = closeTour;
  draw(); document.body.append(el);
}

function tally(s) {
  const n = {};
  for (const v of Object.values(s.votes || {})) for (const id of [].concat(v)) n[id] = (n[id] || 0) + 1;
  return n;
}

function replayFx(sel) {
  const el = $(sel); el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
}

/* ---------- pantalla ---------- */
function runScreen(viewRoom, plain = false) {
  const viewer = !!viewRoom || plain;
  $('#screen').hidden = false;
  const room = viewRoom || store.get('room') || Math.random().toString(36).slice(2, 8).toUpperCase();
  if (!viewer) store.set('room', room);
  $('#room').textContent = room;
  const st = {
    list: store.get('list', []), midId: store.get('midId', null), editId: store.get('editId', null), votes: store.get('votes', {}), voting: false, game: false, gameIdx: 0, winner: null,
    lists: store.get('lists', []), active: store.get('active', ''), chars: store.get('chars', true), vol: store.get('vol', 100), offset: store.get('offset', 0), lag: store.get('lag', 0), current: null, pos: 0, paused: false, started: false, error: ''
  };
  if (viewer) Object.assign(st, { list: [], midId: null, editId: null, votes: {}, vol: 100, offset: 0, lag: 0 });
  let player, lister, ready = false, host = null;
  let replay = 0, preview = null, target = REAL_TARGET, midFired = false, rehearsal = false, fade = false, lastFix = 0, celebrateUntil = 0;
  const save = () => !viewer && ['list', 'lists', 'active', 'midId', 'editId', 'votes', 'vol', 'offset', 'lag'].forEach(k => store.set(k, st[k]));
  const now = () => realNow() + st.offset * 1000;
  const item = id => st.list.find(x => x.id === id);

  function play(id, at = 0) {
    if (!ready || !st.started) return;
    preview = null; st.current = id; st.paused = false; st.error = '';
    player.setVolume(id === st.midId || id === st.editId && preview ? 100 : st.vol);
    player.loadVideoById({ videoId: id, startSeconds: Math.max(0, at) });
  }
  function next() {
    if (st.game) return;
    const ok = st.list.filter(x => inList(st, x) && !x.bad && (x.id !== st.midId || x.id === st.current));
    if (!ok.length) return;
    const i = ok.findIndex(x => x.id === st.current);
    const n = ok[(i + 1) % ok.length];
    if (n.id !== st.midId) play(n.id);
  }
  const cleanName = n => typeof n === 'string' ? n.trim().slice(0, 30) : '';
  const setGroup = (it, g) => { if (g && g !== 'General') it.g = g; else delete it.g; };
  function register(name) { if (name && name !== 'General' && !st.lists.includes(name)) st.lists.push(name); }
  function addSong(id, g, force) {
    if (!validId(id)) return;
    const old = item(id);
    if (old) { if (g && (force || !old.g)) { setGroup(old, g); save(); } return; }
    const it = { id, title: 'Cargando…' };
    setGroup(it, g);
    st.list.push(it); save();
    if (st.started && !st.current) play(id);
    titles.push(it); nextTitle();
  }
  // de a pocos, para no saturar al cargar muchas listas
  const titles = [];
  let busy = 0, soon = 0;
  function nextTitle() {
    while (busy < 4 && titles.length) {
      const it = titles.shift(); busy++;
      titleOf(it.id).then(t => {
        it.title = t.slice(0, 120); busy--; nextTitle();
        soon ||= setTimeout(() => { soon = 0; save(); publish(); }, 800);
      });
    }
  }
  const lists = [];
  let listing = false, lastListed = '';
  function addPlaylist(list, g) {
    if (!lister) { st.error = 'Primero tocá “Empezar” en la tele.'; return; }
    lists.push({ list, g }); nextList();
  }
  function nextList() {
    if (listing || !lists.length) return;
    listing = true;
    const { list, g } = lists.shift(), before = String(lister.getPlaylist?.() || '');
    lister.cuePlaylist({ listType: 'playlist', list });
    let tries = 0;
    const t = setInterval(() => {
      const ids = lister.getPlaylist?.();
      const ok = ids?.length && (String(ids) !== before || list === lastListed);
      if (!ok && ++tries <= 20) return;
      clearInterval(t); listing = false;
      if (ok) {
        lastListed = list;
        let name = g;
        if (!name) { let n = 1; while (listNames(st).includes(`Lista ${n}`)) n++; name = `Lista ${n}`; }
        ids.forEach(x => addSong(x, name, !!g)); save();
      }
      else st.error = 'No pude abrir una de las listas. Revisá que sea pública o no listada.';
      publish(); nextList();
    }, 500);
  }
  const contenders = () => st.list.filter(x => x.cand && !x.bad);
  let clip = null, jumping = false;
  // el anfitrión maneja el ritmo: -1 es la intro y ningún video avanza solo
  function showClip(i) {
    const all = contenders();
    if (!all.length || !ready) return;
    st.gameIdx = Math.max(-1, Math.min(all.length - 1, i)); st.clipDone = false;
    if (st.gameIdx < 0) { clip = null; player.pauseVideo(); st.paused = true; return; }
    const x = all[st.gameIdx];
    clip = { id: x.id, armed: false };
    play(x.id, x.drop + st.lag - 30); player.setVolume(st.vol);
  }
  function endGame(resume) {
    if (!st.game) return;
    st.game = st.voting = false; st.winner = null; clip = null;
    if (resume) next();
  }
  // la simulación: el video y un numerito tranquilo, sin efectos
  function gameTick() {
    const x = clip && item(clip.id), el = $('#gameNum');
    jumping = false;
    el.classList.toggle('done', !!(st.game && st.clipDone && !st.winner));
    if (st.game && st.clipDone && !st.winner) { el.textContent = '👍 ¿Te gustó? ¡Votá!'; return; }
    if (!st.game || !x || st.current !== clip.id || !ready) { el.textContent = ''; return; }
    const d = x.drop + st.lag - player.getCurrentTime();
    if (d <= 31 && d > -1) clip.armed = true;
    jumping = clip.armed && d <= 0;
    el.textContent = !clip.armed || d > 30 ? '' : d > 0 ? Math.ceil(d) : '0';
    if (clip.armed && d <= -8) { clip = null; st.clipDone = true; player.pauseVideo(); st.paused = true; publish(); }
  }
  function resetRun() { target = REAL_TARGET; rehearsal = false; midFired = false; fade = false; celebrateUntil = 0; if (ready) player.setVolume(st.vol); }

  function cmd(c) {
    if (!c || typeof c.a !== 'string') return;
    const id = typeof c.id === 'string' && validId(c.id) ? c.id : null;
    const v = Number.isFinite(c.v) ? c.v : 0;
    switch (c.a) {
      case 'add':
        st.error = '';
        {
          const g = cleanName(c.g);
          if (g) register(g);
          if (id) addSong(id, g, !!g); else if (/^[\w-]{10,}$/.test(c.list || '')) addPlaylist(c.list, g);
        }
        break;
      case 'play': if (item(id)) { endGame(); play(id); } break;
      case 'toggle':
        if (!st.started) break;
        if (!st.current) next();
        else if (st.paused) { player.playVideo(); st.paused = false; }
        else { player.pauseVideo(); st.paused = true; }
        break;
      case 'next': next(); break;
      case 'remove': st.list = st.list.filter(x => x.id !== id); if (st.midId === id) st.midId = null; if (st.editId === id) st.editId = null; break;
      case 'cand':
        if (item(id)) { const it = item(id); it.cand = true; it.drop ??= 60; st.editId = id; }
        break;
      case 'uncand':
        if (item(id)) {
          item(id).cand = false;
          if (st.midId === id) st.midId = null;
          if (st.editId === id) st.editId = null;
          for (const w in st.votes) if (st.votes[w] === id) delete st.votes[w];
        }
        break;
      case 'setmid': if (item(id)) { const it = item(id); it.cand = true; it.drop ??= 60; st.midId = st.editId = id; midFired = now() >= target; } break;
      case 'setdrop': if (item(id || st.editId)) item(id || st.editId).drop = Math.max(0, Math.round(v * 10) / 10); break;
      case 'listen': if (st.editId) { endGame(); resetRun(); play(st.editId); } break;
      case 'preview':
        if (item(st.editId) && st.started) { endGame(); resetRun(); const d = item(st.editId).drop; play(st.editId, d + st.lag - 5); preview = st.editId; }
        break;
      case 'mark':
        if (st.current === st.editId && item(st.editId) && ready && !st.paused) item(st.editId).drop = Math.max(0, Math.round((player.getCurrentTime() - 0.15 - Math.min(2, Math.max(0, (realNow() - (Number(c.t) || realNow())) / 1000))) * 10) / 10);
        else st.error = 'Primero tocá “Escuchar todo”.';
        break;
      case 'nudge':
        if (item(st.editId)) {
          const it = item(st.editId);
          it.drop = Math.max(0, Math.round((it.drop + v) * 10) / 10);
          clearTimeout(replay);
          replay = setTimeout(() => cmd({ a: 'preview' }), 700);
        }
        break;
      case 'back': if (ready && st.current) player.seekTo(Math.max(0, player.getCurrentTime() - 8), true); break;
      case 'rehearse':
        if (item(st.midId) && st.started) {
          endGame(); rehearsal = true; midFired = false; fade = false; celebrateUntil = 0; preview = null;
          player.pauseVideo(); st.paused = true;
          target = now() + 16000;
        } else st.error = 'Falta elegir el tema de las 00.';
        break;
      case 'cancel': endGame(); clearTimeout(replay); resetRun(); preview = null; if (st.started) player.pauseVideo(); st.paused = true; break;
      case 'gameStart':
        if (!st.started) st.error = 'Primero tocá “Empezar” en la tele.';
        else if (contenders().length < 2) st.error = 'Marcá al menos 2 candidatas.';
        else if (!rehearsal && target - now() < 360000 && target - now() > -5000) st.error = 'Falta muy poco para las 00: ya no se puede jugar.';
        else { resetRun(); preview = null; st.game = st.voting = true; st.winner = null; drawVoteQR(); showClip(-1); }
        break;
      case 'gameGo': if (st.voting) showClip(st.gameIdx + v); break;
      case 'gameClose': {
        if (!st.voting) break;
        const n = tally(st), all = contenders(), max = Math.max(0, ...all.map(x => n[x.id] || 0));
        if (!max) { st.error = 'Todavía no hay ningún voto.'; break; }
        const tied = all.filter(x => n[x.id] === max), win = tied[Math.floor(Math.random() * tied.length)];
        st.voting = false; clip = null; st.clipDone = false; st.winner = win.id; st.midId = st.editId = win.id; midFired = now() >= target;
        st.tie = tied.length > 1;
        if (ready) player.pauseVideo(); st.paused = true;
        break;
      }
      case 'gameEnd': endGame(true); break;
      case 'move': {
        const i = st.list.findIndex(x => x.id === id);
        if (i < 0) break;
        const [it] = st.list.splice(i, 1);
        const before = st.list.findIndex(x => x.id === c.before), after = st.list.findIndex(x => x.id === c.after);
        st.list.splice(before >= 0 ? before : after >= 0 ? after + 1 : i, 0, it);
        break;
      }
      case 'folder': { const n = cleanName(c.name); st.active = listNames(st).includes(n) ? n : ''; break; }
      case 'newlist': { const n = cleanName(c.name); if (n) { register(n); st.active = n; } break; }
      case 'tolist': {
        const n = cleanName(c.to), ids = Array.isArray(c.ids) ? c.ids.slice(0, 1000) : [id];
        const found = ids.map(x => item(x)).filter(Boolean);
        if (n && found.length) { register(n); found.forEach(x => setGroup(x, n)); }
        break;
      }
      case 'renlist': {
        const n = cleanName(c.name), to = cleanName(c.to);
        if (!n || n === 'General' || !to) break;
        for (const x of st.list) if (x.g === n) setGroup(x, to);
        st.lists = st.lists.filter(x => x !== n); register(to);
        if (st.active === n) st.active = listNames(st).includes(to) ? to : '';
        break;
      }
      case 'dellist': {
        const n = cleanName(c.name);
        if (!n || n === 'General') break;
        st.list.filter(x => x.g === n && x.id === st.midId).forEach(x => delete x.g); // el tema de las 00 no se borra
        st.list = st.list.filter(x => x.g !== n);
        if (st.editId && !item(st.editId)) st.editId = null;
        st.lists = st.lists.filter(x => x !== n);
        if (st.active === n) st.active = '';
        break;
      }
      case 'prev': {
        const ok = st.list.filter(x => inList(st, x) && !x.bad && (x.id !== st.midId || x.id === st.current));
        const i = ok.findIndex(x => x.id === st.current), p = ok[(i - 1 + ok.length) % ok.length];
        if (p && p.id !== st.midId) play(p.id);
        break;
      }
      case 'chars': st.chars = !st.chars; store.set('chars', st.chars); break;
      case 'vol': st.vol = Math.max(0, Math.min(100, st.vol + v)); if (ready) player.setVolume(st.vol); break;
      case 'up': case 'down': {
        const i = st.list.findIndex(x => x.id === id), j = i + (c.a === 'up' ? -1 : 1);
        if (i >= 0 && st.list[j]) [st.list[i], st.list[j]] = [st.list[j], st.list[i]];
        break;
      }
      case 'suggest': {
        if (!id || typeof c.who !== 'string' || !/^[a-z0-9]{6,12}$/.test(c.who)) break;
        const known = item(id);
        if (!known && (st.list.length >= 1000 || st.list.filter(x => x.sg === c.who).length >= 20)) break;
        if (!known) addSong(id, st.active || 'Propuestas');
        const it = item(id); it.sg = c.who;
        // suena pronto: justo después del tema actual y de los pedidos anteriores
        if (it.id !== st.current) {
          st.list.splice(st.list.indexOf(it), 1);
          let at = st.list.findIndex(x => x.id === st.current) + 1;
          while (at > 0 && st.list[at]?.sg) at++;
          st.list.splice(at || st.list.length, 0, it);
        }
        break;
      }
      case 'propose': {
        if (!id || typeof c.who !== 'string' || !/^[a-z0-9]{6,12}$/.test(c.who)) break;
        const known = item(id);
        if (!known && (st.list.length >= 1000 || st.list.filter(x => x.by === c.who).length >= 5)) break;
        if (!known) addSong(id, st.active || 'Propuestas');
        const it = item(id); it.cand = true; it.by ??= c.who;
        if (Number.isFinite(c.drop) && c.drop >= 0 && (!known || it.drop === undefined || it.by === c.who)) it.drop = Math.round(c.drop * 10) / 10;
        it.drop ??= 60;
        break;
      }
      case 'voteReset': st.votes = {}; st.error = ''; break;
      case 'vote':
        if (st.voting && item(id)?.cand && typeof c.who === 'string' && /^[a-z0-9]{6,12}$/.test(c.who) && (st.votes[c.who] || Object.keys(st.votes).length < 80)) {
          const mine = [].concat(st.votes[c.who] || []);
          const nextVotes = mine.includes(id) ? mine.filter(x => x !== id) : [...mine, id].slice(-20);
          if (nextVotes.length) st.votes[c.who] = nextVotes; else delete st.votes[c.who];
        }
        break;
      case 'lag': st.lag = Math.max(0, Math.min(1.5, Math.round((st.lag + v) * 10) / 10)); break;
      case 'offset': st.offset = Math.max(-5, Math.min(10, st.offset + v)); break;
    }
    save(); publish();
  }

  /* red */
  let broker = 0, client = null;
  const panel = buildPanel($('#drawer'), c => { cmd(c); return true; });
  function snapshot() {
    const ed = item(st.editId);
    return { ...st, share: `${location.origin}${location.pathname}?ver=${room}&b=${broker}`, editDrop: ed?.drop ?? 0, editDur: ed?.dur || 0, left: Math.max(0, target - now()), party: now() < celebrateUntil, rehearsal };
  }
  function publish() {
    if (viewer) return;
    if (st.active && !listNames(st).includes(st.active)) st.active = '';
    const s = snapshot();
    panel.render(s);
    renderBoard();
    renderUp();
    if (client && client.connected) client.publish(`cr2027/${room}/state`, JSON.stringify(s), { retain: true });
  }
  function drawVoteQR() {
    $('#voteQr').replaceChildren();
    if (window.QRCode) new QRCode($('#voteQr'), { text: `${location.origin}${location.pathname}?votar=${room}&b=${broker}`, width: 256, height: 256 });
  }
  let upSig = '';
  function renderUp() {
    const ok = st.list.filter(x => inList(st, x) && !x.bad && (x.id !== st.midId || x.id === st.current));
    const i = ok.findIndex(x => x.id === st.current);
    const next = [...ok.slice(i + 1), ...ok.slice(0, Math.max(0, i))].filter(x => x.id !== st.current && x.id !== st.midId).slice(0, 6);
    const left = target - now(), show = next.length > 0 && left > 10000 && !st.voting && now() >= celebrateUntil;
    $('#up').hidden = !show;
    $('#screen').classList.toggle('lista', show);
    const sig = JSON.stringify(next.map(x => x.title));
    if (sig === upSig) return;
    upSig = sig;
    $('#up ol').replaceChildren(...next.map((x, n) => { const li = document.createElement('li'); li.textContent = `${n + 1}. ${x.title}`; return li; }));
  }
  let boardSig = '';
  function renderBoard() {
    const screen = $('#screen'), done = !!st.winner;
    $('#game').hidden = !st.game;
    screen.classList.toggle('juego', st.game);
    screen.classList.toggle('resultado', st.game && done);
    screen.classList.toggle('intro', st.game && !done && st.gameIdx < 0);
    $('#gameIntro').hidden = !(st.game && !done && st.gameIdx < 0);
    if (!st.game) return;
    const all = contenders(), n = tally(st), x = all[st.gameIdx];
    $('#gameStep').textContent = done ? '🏆 ¡Ya tenemos video para las 00!' : st.gameIdx < 0 ? '🎮 Elegimos el video de las 00' : `Video ${st.gameIdx + 1} de ${all.length}`;
    $('#gameName').textContent = done ? (st.tie ? 'Hubo empate: se definió por sorteo' : '') : x?.title || '';
    $('#gameCount').textContent = `Ya votaron: ${Object.keys(st.votes).length}`;
    $('#gameFoot').hidden = done;
    $('#gameResult').hidden = !done;
    $('#gameResult').replaceChildren(...(done ? [...all].sort((p, q) => (q.id === st.winner) - (p.id === st.winner) || (n[q.id] || 0) - (n[p.id] || 0)).slice(0, 6) : []).map(c => {
      const li = document.createElement('li'); li.textContent = `${c.title} — ${n[c.id] || 0} 👍`; return li;
    }));
  }
  function drawQR() {
    for (const [sel, mode] of [['#qr', 'control'], ['#guestQr', 'votar']]) {
      $(sel).replaceChildren();
      if (window.QRCode) new QRCode($(sel), { text: `${location.origin}${location.pathname}?${mode}=${room}&b=${broker}`, width: 256, height: 256 });
    }
  }
  // Espectador: sigue lo que suena en la pantalla principal, sin poder controlar nada.
  function follow() {
    const h = host;
    if (!h || !st.started || !ready) return;
    st.list = h.list; st.midId = h.midId;
    if (h.rehearsal || (midFired && h.current !== st.midId && now() < target + 30000)) return;
    if (!h.current) return;
    if (h.current !== st.current) { if (!h.paused) play(h.current, h.pos); return; }
    if (h.paused !== st.paused) { h.paused ? player.pauseVideo() : player.playVideo(); st.paused = h.paused; }
    else if (!h.paused && Math.abs(player.getCurrentTime() - h.pos) > 2.5) player.seekTo(h.pos + 0.5, true);
  }
  function connectViewer() {
    if (!window.mqtt) return;
    broker = BROKERS[Number(params.get('b'))] ? Number(params.get('b')) || 0 : 0;
    const c = mqtt.connect(BROKERS[broker], { reconnectPeriod: 3000 });
    c.on('connect', () => c.subscribe(`cr2027/${room}/state`));
    c.on('message', (_, m) => { try { host = JSON.parse(m.toString()); st.list = host.list; st.midId = host.midId; follow(); } catch {} });
  }
  function connect() {
    drawQR();
    if (!window.mqtt) { $('#net').textContent = 'Sin control remoto'; return; }
    let was = false;
    const c = client = mqtt.connect(BROKERS[broker], { connectTimeout: 6000, reconnectPeriod: 3000 });
    c.on('connect', () => { was = true; $('#net').textContent = 'Listo para el celu'; c.subscribe(`cr2027/${room}/cmd`); publish(); });
    c.on('message', (_, m) => { try { cmd(JSON.parse(m.toString())); } catch {} });
    c.on('close', () => { $('#net').textContent = 'Reconectando…'; });
    setTimeout(() => { if (!was && broker === 0) { c.end(true); broker = 1; connect(); } }, 8000);
  }

  /* YouTube */
  if (!plain) loadYT().then(() => {
    player = new YT.Player('yt', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, controls: 0, rel: 0, origin: location.origin },
      events: {
        onReady: () => { ready = true; },
        onStateChange: e => {
          if (e.data === YT.PlayerState.ENDED && !viewer && !(rehearsal && !midFired)) { next(); }
          if (e.data === YT.PlayerState.PLAYING) st.paused = false;
        },
        onError: () => { const it = item(st.current); if (it) it.bad = true; st.error = 'Un tema no se puede reproducir acá. Elegí otra versión.'; if (!viewer && st.current !== st.midId) next(); save(); }
      }
    });
    const d = document.createElement('div'); d.id = 'lister';
    const hide = document.createElement('div'); hide.style.cssText = 'position:absolute;left:-9999px;width:200px;height:200px';
    hide.append(d); document.body.append(hide);
    lister = new YT.Player('lister', { width: 200, height: 200 });
  });

  let wake;
  const keepAwake = async () => { try { wake = await navigator.wakeLock.request('screen'); } catch {} };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && st.started) { keepAwake(); syncClock(); } });
  $('#pin').value = store.get('pin', '');
  $('#startBtn').onclick = async () => {
    if (!ready && !plain) { $('#start p').textContent = 'YouTube todavía está cargando. Probá de nuevo en unos segundos.'; return; }
    const pin = $('#pin').value.trim(), out = $('#start p');
    out.textContent = 'Verificando la clave…';
    try { await dancers.unlock(pin); } catch { out.textContent = 'Clave incorrecta, o no se pudo cargar. Probá de nuevo.'; return; }
    store.set('pin', pin);
    if (!viewer) rhythm.listen();
    st.started = true; $('#start').hidden = true; keepAwake(); publish(); follow();
  };
  $('#startBtn').focus();
  $('#showCtl').onclick = () => { $('#ctl').hidden = !$('#ctl').hidden; };
  const close = document.createElement('button');
  close.textContent = '✕ Cerrar controles'; close.className = 'close main';
  close.onclick = () => { $('#drawer').hidden = true; };
  $('#drawer').prepend(close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#drawer').hidden = true; });
  rhythm.start();
  $('#charBtn').onclick = () => { st.chars = !st.chars; store.set('chars', st.chars); publish(); };
  $('#micBtn').onclick = rhythm.toggle;
  $('#gear').onclick = () => { $('#drawer').hidden = !$('#drawer').hidden; };
  $('#full').onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(); };

  /* reloj y disparo del tema */
  setInterval(() => {
    const t = now(), left = target - t;
    if (st.game && !rehearsal && left < 360000 && left > -5000) { endGame(true); publish(); }
    gameTick();
    if (!item(st.midId) && left > 0 && left < 360000 && !rehearsal) {
      const n = tally(st), best = st.list.filter(x => x.cand && !x.bad).sort((p, q) => (n[q.id] || 0) - (n[p.id] || 0))[0];
      if (best) { st.midId = best.id; st.voting = false; save(); }
    }
    const mid = item(st.midId);
    const pv = item(preview), boom = $('#boomFx');
    boom.hidden = true;
    if (pv && ready) {
      const d = pv.drop + st.lag - player.getCurrentTime();
      if (d > 0 && d <= 5) { boom.hidden = false; boom.textContent = Math.ceil(d); }
      else if (d <= 0 && d > -3) { boom.hidden = false; boom.textContent = '💥'; }
      else if (d <= -6) { preview = null; next(); }
    }
    if (mid && !mid.bad && st.started && ready) {
      const startAt = target - (mid.drop + st.lag) * 1000;
      const toStart = startAt - t;
      // En el ensayo arrancamos 15 s antes del golpe, o desde el principio.
      if (!midFired && toStart > 0 && toStart < 4000 && st.current !== st.midId && !st.paused) { fade = true; player.setVolume(Math.round(st.vol * toStart / 4000)); }
      if (!midFired && toStart <= 0 && left > -5000) { midFired = true; fade = false; play(st.midId, -toStart / 1000); lastFix = Date.now(); }
      // Corrige atrasos por carga; no toca nada en los últimos 4 s para no cortar el golpe.
      if (midFired && st.current === st.midId && !st.paused && left > 4000 && Date.now() - lastFix > 2500 && player.getPlayerState() === 1) {
        const want = (t - startAt) / 1000;
        if (Math.abs(player.getCurrentTime() - want) > 0.35) { player.seekTo(want + 0.1, true); lastFix = Date.now(); }
      }
    }
    if (left <= 0 && !celebrateUntil) celebrateUntil = target + (rehearsal ? 12000 : 3600000);
    if (rehearsal && celebrateUntil && t > celebrateUntil) { resetRun(); }
    const party = t < celebrateUntil || (!rehearsal && left <= 0);
    const c = $('#count');
    c.className = party ? 'party' : left <= 10000 ? 'final' : '';
    const screen = $('#screen');
    screen.classList.toggle('final', !party && left <= 10000);
    if (party && !screen.classList.contains('boom')) replayFx('#flash');
    screen.classList.toggle('boom', party);
    const value = party ? '¡Feliz 2027!' : left <= 10000 ? String(Math.ceil(left / 1000)) : fmtCount(left);
    if (c.dataset.v !== value) {
      c.dataset.v = value;
      const span = (cls, text) => { const d = document.createElement('span'); d.className = cls; d.textContent = text; return d; };
      if (party) c.replaceChildren(...[...value].map((ch, i) => { const d = span('l', ch); d.style.setProperty('--i', i); return d; }));
      else if (left <= 10000) {
        const d = span('zoom', value); d.style.setProperty('--n', (Number(value) * 47) % 360); c.replaceChildren(d);
        replayFx('#ring');
      } else c.replaceChildren(...[...value].map(ch => span(ch === ':' ? 's' : 'd', ch)));
    }
    $('#label').textContent = party ? '' : rehearsal ? 'ENSAYO' : 'Falta para el 2027';
    $('#clock').textContent = new Date(t).toLocaleTimeString('es-AR', { hour12: false, timeZone: 'America/Argentina/Buenos_Aires' }) + (clockSynced ? '' : ' (hora del equipo)');
    const title = st.current && !st.paused ? item(st.current)?.title || '' : '';
    const ticker = $('#ticker'), text = title ? `♪ Sonando: ${title} ♪` : '';
    ticker.hidden = !text;
    if (ticker.firstChild.textContent !== text) ticker.firstChild.textContent = text;
    if (!plain) rhythm.playing(!!title);
    party ? fireworks.on() : fireworks.off();
    if (plain) rhythm.playing(st.started);
    const dancing = plain || (st.current && !st.paused);
    $('#charBtn').textContent = st.chars ? '🧑 Personajes: sí' : '🧑 Personajes: no';
    dancers.set(st.game && jumping ? 'jump' : !st.started || !st.chars ? '' : party ? 'all' : dancing && left > 10000 ? 'some' : '');
    scenes.set(!party && !!st.current && !st.paused && left > 10000);
  }, 50);
  setInterval(() => { if (ready && player.getCurrentTime) st.pos = player.getCurrentTime() || 0; const it = item(st.current), dur = player?.getDuration?.(); if (it && dur > 0) it.dur = Math.round(dur); publish(); }, 500);
  if (plain) {
    // Reloj, personajes y efectos: pide la clave, pero no tiene música ni conexión con la fiesta.
    $('#screen').classList.add('plain'); $('#start p').textContent = 'Poné la clave para entrar.';
  } else if (viewer) {
    $('#screen').classList.add('viewer');
    $('#muteBtn').hidden = false;
    $('#muteBtn').onclick = e => { if (!ready) return; const m = !player.isMuted(); m ? player.mute() : player.unMute(); e.target.textContent = m ? '🔇 Sin sonido' : '🔊 Sonido'; };
    connectViewer();
  } else connect();
}

/* ---------- fuegos artificiales ---------- */
const fireworks = (() => {
  // Profundidad: cada cosa tiene una distancia z; lo cercano es más grande, rápido y pasa por delante del cartel.
  let running = false, frame = 0, last = 0, stars = [], rockets = [], sparks = [], papers = [], rings = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const paper = (x, y, vx, vy, z) => ({ x, y, vx, vy, z, hue: rnd(0, 360), a: rnd(0, 6.3), spin: rnd(-0.2, 0.2), flip: rnd(0, 6.3), age: 0 });
  function burst(W, H, u) {
    const z = rnd(0.35, 1.5), x = rnd(0.06, 0.94) * W, y = rnd(0.06, 0.6) * H, hue = rnd(0, 360), n = Math.round(60 + z * 60);
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.283), elev = rnd(-1, 1), v = u * z * (i % 4 ? rnd(0.9, 1.15) : rnd(0.3, 0.6)) * Math.sqrt(1 - elev * elev * 0.6);
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, hue: hue + rnd(-20, 20), life: rnd(50, 90), z });
    }
    rings.push({ x, y, r: 0, z, hue, life: 30 });
  }
  function loop(now) {
    const c = $('#fx'), f = $('#front'), g = c.getContext('2d'), fg = f.getContext('2d');
    for (const cv of [c, f]) if (cv.width !== innerWidth || cv.height !== innerHeight) { cv.width = innerWidth; cv.height = innerHeight; }
    const W = c.width, H = c.height, u = H / 100;
    if (!running) { g.clearRect(0, 0, W, H); fg.clearRect(0, 0, W, H); stars = []; rockets = []; sparks = []; papers = []; rings = []; return; }
    requestAnimationFrame(loop);
    if (now - last < 15) return; // mismo ritmo en pantallas de 60 o 120 Hz
    last = now;
    const big = frame < 1200;
    // estela: en vez de borrar todo, se desvanece el cuadro anterior
    g.globalCompositeOperation = 'destination-out'; g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    fg.clearRect(0, 0, W, H);

    while (stars.length < 130) stars.push({ x: rnd(-1, 1), y: rnd(-1, 1), z: rnd(0.2, 1) });
    for (const s of stars) {
      s.z -= 0.006;
      const px = W / 2 + s.x / s.z * W * 0.3, py = H / 2 + s.y / s.z * H * 0.3;
      if (s.z < 0.08 || px < 0 || px > W || py < 0 || py > H) { s.x = rnd(-1, 1); s.y = rnd(-1, 1); s.z = 1; continue; }
      const r = (1 - s.z) * u * 0.55;
      g.fillStyle = `rgba(255,255,255,${1 - s.z})`; g.fillRect(px, py, r, r);
    }

    if (frame === 0) for (let i = 0; i < 8; i++) burst(W, H, u * 1.3);
    if (frame % (big ? 14 : 30) === 0) rockets.push({ x: rnd(0.1, 0.9) * W, y: H, vy: -rnd(1.6, 2.2) * u, top: rnd(0.08, 0.5) * H, hue: rnd(0, 360) });
    if (frame % (big ? 22 : 50) === 7) burst(W, H, u * 1.2);
    rockets = rockets.filter(r => {
      r.y += r.vy;
      g.fillStyle = `hsl(${r.hue},100%,80%)`; g.fillRect(r.x, r.y, u * 0.7, u * 2);
      if (r.y > r.top) return true;
      burst(W, H, u * 1.25); return false;
    });
    sparks = sparks.filter(p => p.life-- > 0);
    for (const p of sparks) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.006 * u * p.z; p.vx *= 0.965; p.vy *= 0.965;
      g.fillStyle = `hsla(${p.hue},100%,${p.life % 7 ? 65 : 92}%,${Math.min(1, p.life / 45)})`;
      g.beginPath(); g.arc(p.x, p.y, u * 0.42 * p.z, 0, 6.29); g.fill();
    }
    rings = rings.filter(r => r.life-- > 0);
    for (const r of rings) {
      r.r += u * 1.4 * r.z;
      g.strokeStyle = `hsla(${r.hue},100%,75%,${r.life / 90})`; g.lineWidth = u * 0.6 * r.z; g.beginPath(); g.arc(r.x, r.y, r.r, 0, 6.29); g.stroke();
    }

    // cañones desde las esquinas, lluvia constante y papeles que vienen hacia la cámara
    if (frame % (big ? 5 : 90) === 0) for (const side of [0, 1]) for (let i = 0; i < (big ? 6 : 14); i++)
      papers.push(paper(side ? W : 0, H, (side ? -1 : 1) * rnd(0.4, 2.2) * u, -rnd(1.8, 3.6) * u, rnd(0.4, 1.3)));
    for (let i = 0; i < 3; i++) if (papers.length < 650) papers.push(paper(rnd(0, W), -5 * u, rnd(-0.3, 0.3) * u, rnd(0, 0.4) * u, rnd(0.3, 1.2)));
    if (frame % (big ? 12 : 30) === 0) papers.push({ ...paper(W / 2 + rnd(-20, 20) * u, H / 2 + rnd(-10, 10) * u, rnd(-1.1, 1.1) * u, rnd(-0.8, 0.5) * u, 0.3), grow: 1.035 });
    papers = papers.filter(p => {
      p.age++; p.a += p.spin; p.flip += 0.18;
      p.vx = p.vx * 0.975 + Math.sin(p.flip / 3) * 0.02 * u;
      p.vy = Math.min(p.vy * 0.975 + 0.035 * u, p.grow ? u : 0.55 * u * p.z);
      if (p.grow) p.z *= p.grow;
      p.x += p.vx; p.y += p.vy;
      if (p.y > H + 10 * u || p.x < -20 * u || p.x > W + 20 * u || p.z > 6) return false;
      const layer = p.z > 1.05 ? fg : g, s = u * 1.7 * p.z;
      layer.save(); layer.globalCompositeOperation = 'source-over';
      layer.translate(p.x, p.y); layer.rotate(p.a); layer.scale(1, Math.cos(p.flip));
      layer.globalAlpha = p.grow ? Math.max(0, Math.min(1, (6 - p.z) / 3)) : Math.min(1, 0.45 + p.z * 0.55);
      layer.fillStyle = `hsl(${p.hue},95%,${Math.cos(p.flip) > 0 ? 66 : 48}%)`;
      layer.fillRect(-s / 2, -s * 0.8, s, s * 1.6);
      layer.restore();
      return true;
    });
    frame++;
  }
  return {
    on() { if (!running && !matchMedia('(prefers-reduced-motion: reduce)').matches) { running = true; frame = 0; last = 0; requestAnimationFrame(loop); } },
    off() { running = false; }
  };
})();

/* ---------- animaciones mientras suena la música ---------- */
const scenes = (() => {
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  const g = cv.getContext('2d'), kinds = ['confeti', 'globos', 'notas', 'luces'];
  let running = false, kind = '', until = 0, bits = [];
  const hue = () => Math.random() * 360;
  function pick(t) {
    const others = kinds.filter(k => k !== kind);
    kind = others[Math.floor(Math.random() * others.length)];
    until = t + 20000;
    const n = { confeti: 140, globos: 16, notas: 24, luces: 5 }[kind];
    bits = Array.from({ length: n }, (_, i) => ({ x: Math.random(), y: Math.random(), v: 0.5 + Math.random(), h: hue(), p: Math.random() * 6.28, i }));
  }
  function loop(t) {
    if (!running) { g.clearRect(0, 0, cv.width, cv.height); return; }
    if (cv.width !== innerWidth || cv.height !== innerHeight) { cv.width = innerWidth; cv.height = innerHeight; }
    const W = cv.width, H = cv.height, u = H / 100;
    if (t > until) pick(t);
    g.clearRect(0, 0, W, H);
    for (const b of bits) {
      const sway = Math.sin(t / 600 + b.p);
      if (kind === 'confeti') {
        const y = (b.y + t / 9000 * b.v) % 1 * H;
        g.fillStyle = `hsl(${b.h},90%,65%)`; g.fillRect(b.x * W + sway * 3 * u, y, 1.2 * u, (0.4 + Math.abs(sway)) * u);
      } else if (kind === 'globos') {
        const y = H * 1.15 - (b.y + t / 16000 * b.v) % 1 * H * 1.3, x = b.x * W + sway * 2 * u;
        g.fillStyle = `hsla(${b.h},85%,62%,.75)`; g.beginPath(); g.ellipse(x, y, 3.5 * u, 4.5 * u, 0, 0, 6.29); g.fill();
        g.strokeStyle = '#a7a1d6'; g.beginPath(); g.moveTo(x, y + 4.5 * u); g.lineTo(x + sway * u, y + 12 * u); g.stroke();
      } else if (kind === 'notas') {
        const y = H - (b.y + t / 11000 * b.v) % 1 * H, x = b.x * W + sway * 4 * u;
        g.fillStyle = `hsla(${b.h},90%,70%,.85)`; g.font = `${(4 + b.v * 3) * u}px sans-serif`; g.fillText(b.i % 2 ? '♪' : '♫', x, y);
      } else {
        const x = (b.i + 0.5) / 5 * W, to = x + Math.sin(t / 900 * b.v + b.p) * W * 0.25;
        g.fillStyle = `hsla(${(b.h + t / 30) % 360},95%,60%,.18)`; g.beginPath(); g.moveTo(x, 0); g.lineTo(to - 9 * u, H); g.lineTo(to + 9 * u, H); g.fill();
      }
    }
    requestAnimationFrame(loop);
  }
  return {
    set(on) {
      if (on && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      if (on && !running) { if (!cv.isConnected) $('#screen').prepend(cv); running = true; requestAnimationFrame(loop); }
      else if (!on) running = false;
    }
  };
})();

/* ---------- la familia bailando ---------- */
const dancers = (() => {
  const TOTAL = 25, pics = {}, src = (n, p) => pics[`p${n}-${p}`];
  let box, mode = '', timer = 0, spawner = 0, beat = 0;
  const ZONES = [
    ['bottom', 'left:27vw'], ['bottom', 'left:43vw'], ['bottom', 'left:59vw'],
    ['left', ''], ['right', ''], ['top', 'left:3vw']
  ];
  const img = (n, p) => { const i = document.createElement('img'); i.alt = ''; i.dataset.n = n; i.src = src(n, p); return i; };
  const shuffled = () => Array.from({ length: TOTAL }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
  function surprise() {
    const busy = [...document.querySelectorAll('.pop')];
    if (busy.length >= 2) return;
    const used = busy.map(p => p.dataset.zone), free = ZONES.map((_, i) => i).filter(i => !used.includes(String(i)));
    const z = free[Math.floor(Math.random() * free.length)], [side, pos] = ZONES[z];
    const n = shuffled().find(n => !busy.some(p => p.firstChild.dataset.n == n));
    const el = document.createElement('div');
    el.className = `pop ${side}${Math.random() < 0.4 ? ' wave' : ''}`; el.style.cssText = pos; el.dataset.zone = z;
    el.append(img(n, 2)); $('#screen').append(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
    setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 1000); }, 4500 + Math.random() * 2000);
  }
  function step() {
    beat++;
    document.querySelectorAll('.pop img, #dancers img').forEach((el, i) => {
      const wave = el.parentElement.classList.contains('wave');
      el.src = src(el.dataset.n, wave ? 1 + (beat % 2) : 2 + Math.floor((beat / 2 + i) % 2));
    });
  }
  return {
    // Los dibujos están cifrados: sin la clave correcta no se pueden leer.
    async unlock(pin) {
      const buf = new Uint8Array(await (await fetch('personajes.bin?v=2')).arrayBuffer());
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: buf.slice(0, 16), iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(16, 28) }, key, buf.slice(28));
      for (const [k, v] of Object.entries(JSON.parse(new TextDecoder().decode(plain)))) pics[k] = 'data:image/webp;base64,' + v;
    },
    set(next) {
      if (next === mode) return;
      mode = next;
      if (!box) { box = document.createElement('div'); box.id = 'dancers'; $('#screen').append(box); }
      box.className = mode;
      $('#screen').classList.toggle('fiesta', mode === 'all');
      clearInterval(timer); clearInterval(spawner); box.replaceChildren();
      $('#screen').classList.toggle('saltan', mode === 'jump');
      document.querySelectorAll('.pop').forEach(p => p.remove());
      if (!mode) return;
      timer = setInterval(step, 450);
      if (mode === 'jump') box.replaceChildren(...shuffled().slice(0, 8).map(n => img(n, 2)));
      else if (mode === 'all') box.replaceChildren(...shuffled().map(n => img(n, 2)));
      else { surprise(); spawner = setInterval(surprise, 7000); }
    }
  };
})();

/* ---------- fondo fluido y ritmo ---------- */
const rhythm = (() => {
  let analyser, data, stream, avg = 0, level = 0, playing = false, t = 0, last = 0;
  async function toggle() {
    const btn = $('#micBtn');
    if (stream) { stream.getTracks().forEach(x => x.stop()); stream = analyser = null; btn.textContent = '🎤 Ritmo'; return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = new AudioContext(); ctx.resume();
      analyser = ctx.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.5;
      ctx.createMediaStreamSource(stream).connect(analyser);
      data = new Uint8Array(analyser.frequencyBinCount);
      btn.textContent = '🎤 Escuchando';
    } catch { btn.textContent = '🎤 Sin micrófono'; stream = null; }
  }
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(50, now - last); last = now;
    let hit = 0;
    if (analyser) {
      analyser.getByteFrequencyData(data);
      let bass = 0; for (let i = 1; i < 10; i++) bass += data[i]; bass /= 9 * 255;
      avg += (bass - avg) * 0.04;
      hit = Math.max(0, Math.min(1, (bass - avg) * 6));
    } else if (playing) hit = Math.pow(1 - (now % 500) / 500, 3) * 0.45; // sin micrófono: pulso suave a 120 BPM
    level = Math.max(hit, level * Math.pow(0.99, dt));
    t += dt * (0.6 + level * 2.5);
    const root = $('#screen'), c = $('#bg'), g = c.getContext('2d');
    root.style.setProperty('--beat', level.toFixed(3));
    root.style.setProperty('--hue', Math.round(t / 40) % 360);
    g.globalCompositeOperation = 'source-over'; g.fillStyle = '#0b0a1f'; g.fillRect(0, 0, 192, 108);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 6; i++) {
      const x = 96 + Math.sin(t / (2300 + i * 370) + i * 2) * 95, y = 54 + Math.cos(t / (1900 + i * 290) + i) * 55;
      const r = 48 + Math.sin(t / 1300 + i) * 12 + level * 30, hue = (i * 60 + t / 60) % 360;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `hsla(${hue},95%,55%,${0.42 + level * 0.3})`); grad.addColorStop(1, `hsla(${hue},95%,55%,0)`);
      g.fillStyle = grad; g.fillRect(0, 0, 192, 108);
    }
  }
  return { start() { requestAnimationFrame(loop); }, toggle, listen() { if (!stream) toggle(); }, playing(v) { playing = v; } };
})();

/* ---------- control remoto ---------- */
function runRemote(room) {
  const root = $('#remote'); root.hidden = false;
  const broker = BROKERS[Number(params.get('b'))] || BROKERS[0];
  let client = null, lastSeen = 0;
  const panel = buildPanel(root, c => {
    if (!client?.connected || Date.now() - lastSeen > 5000) { panel.status('La tele no responde. Revisá que la página siga abierta.'); return false; }
    client.publish(`cr2027/${room}/cmd`, JSON.stringify(c));
    return true;
  });
  if (!window.mqtt) { panel.status('No cargó la conexión. Revisá internet y recargá.'); return; }
  client = mqtt.connect(broker, { reconnectPeriod: 2000 });
  client.on('connect', () => { panel.status('Buscando la tele…'); client.subscribe(`cr2027/${room}/state`); });
  client.on('message', (_, m, packet) => {
    try { const s = JSON.parse(m.toString()); if (!packet.retain) lastSeen = Date.now(); panel.render(s); } catch {}
  });
  setInterval(() => { if (lastSeen && Date.now() - lastSeen > 5000) panel.status('Se perdió la tele. Revisá que la página siga abierta.'); }, 2000);
}

/* ---------- votación ---------- */
function runVoter(room) {
  $('#voter').hidden = false;
  const msg = $('#voteMsg');
  if (!window.mqtt) { msg.textContent = 'No cargó la conexión. Recargá la página.'; return; }
  const who = store.get('who') || Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  store.set('who', who);
  const client = mqtt.connect(BROKERS[Number(params.get('b'))] || BROKERS[0], { reconnectPeriod: 2000 });
  let sig = '', wasPlaying = false;
  $('#help').onclick = () => showTour(GUEST_STEPS);
  if (!store.get('tour', false)) { store.set('tour', true); showTour(GUEST_STEPS); }
  const studio = makeStudio($('#guestStudio'), () => {});
  const listen = (id, d) => { $('#guestStudio').hidden = false; studio.load(id, d); };
  $('#propose').onclick = () => {
    const link = parseLink($('#proposeLink').value), out = $('#proposeMsg');
    if (!link?.id) { out.textContent = 'Pegá el link de un tema (no de una playlist).'; return; }
    $('#savedMsg').hidden = true; listen(link.id, 60); $('#send').hidden = false;
    out.textContent = 'Escuchalo, marcá dónde explota y después proponelo.';
  };
  $('#suggest').onclick = () => {
    const link = parseLink($('#proposeLink').value), out = $('#proposeMsg');
    if (!link?.id) { out.textContent = 'Pegá el link de un tema (no de una playlist).'; return; }
    if (!client.connected) { out.textContent = 'Sin conexión. Probá de nuevo.'; return; }
    client.publish(`cr2027/${room}/cmd`, JSON.stringify({ a: 'suggest', id: link.id, who }));
    studio.stop(); $('#guestStudio').hidden = true; $('#send').hidden = true; $('#proposeLink').value = '';
    out.textContent = 'En YouTube Music: Compartir → Copiar vínculo.';
    waitFor(link.id, false);
  };
  function waitFor(id, forMidnight) {
    pending = { id, forMidnight };
    notice('⏳ Guardando…');
    clearTimeout(wait);
    wait = setTimeout(() => { pending = null; notice(`⚠️ No pude confirmar que se guardó. Fijate que la tele esté prendida. Cada persona puede ${forMidnight ? 'proponer hasta 5 temas para las 00' : 'pedir hasta 20 temas'}.`); }, 8000);
  }
  $('#send').onclick = () => {
    const out = $('#proposeMsg');
    if (!client.connected) { out.textContent = 'Sin conexión. Probá de nuevo.'; return; }
    client.publish(`cr2027/${room}/cmd`, JSON.stringify({ a: 'propose', id: studio.id, drop: studio.drop, who }));
    const sent = studio.id;
    studio.stop(); $('#guestStudio').hidden = true; $('#send').hidden = true;
    $('#proposeLink').value = ''; out.textContent = 'En YouTube Music: Compartir → Copiar vínculo.';
    waitFor(sent, true);
  };
  let pending = null, wait = 0;
  function notice(text) {
    const el = $('#savedMsg'); el.textContent = text; el.hidden = false;
    scrollTo({ top: 0, behavior: 'smooth' });
  }
  client.on('connect', () => { msg.textContent = 'Buscando la tele…'; client.subscribe(`cr2027/${room}/state`); });
  client.on('message', (_, m) => {
    let s; try { s = JSON.parse(m.toString()); } catch { return; }
    const saved = pending && s.list.find(x => x.id === pending.id && (pending.forMidnight ? x.cand : x.sg));
    if (saved) {
      const name = saved.title === 'Cargando…' ? 'Tu tema' : saved.title;
      notice(pending.forMidnight ? `✅ ¡Guardado! ${name} ya es candidato para las 00.` : `✅ ¡Anotado! ${name} va a sonar en la fiesta. Podés pedir otro.`);
      pending = null; clearTimeout(wait);
    }
    const mine = [].concat(s.votes[who] || []), cands = s.list.filter(x => x.cand && !x.bad);
    const playing = !!s.game;
    if (playing && !wasPlaying) closeTour();
    wasPlaying = playing;
    for (const el of [$('#proposeLink'), $('#suggest'), $('#propose'), $('#proposeMsg')]) el.hidden = playing;
    if (playing) { studio.stop(); $('#guestStudio').hidden = true; $('#send').hidden = true; $('#savedMsg').hidden = true; }
    const win = s.list.find(x => x.id === s.winner);
    msg.textContent = !playing ? 'Estos son los candidatos para las 00. El juego para votar todavía no empezó.' : win ? `🏆 Ganó: ${win.title}` : 'Mirá la tele y tocá 👍 en los que te gusten. Podés elegir más de uno.';
    const next = JSON.stringify([cands.map(x => [x.id, x.title, x.drop]), mine, playing, s.voting, s.gameIdx, s.winner]);
    if (next === sig) return;
    sig = next;
    $('#voteList').replaceChildren(...cands.map((x, i) => {
      const li = document.createElement('li'), name = document.createElement('div'), b = document.createElement('button');
      name.textContent = (playing ? `Video ${i + 1}: ` : '') + x.title + (s.voting && i === s.gameIdx ? ' 📺' : '');
      li.append(name);
      if (playing) {
        b.textContent = mine.includes(x.id) ? '👍 Me gusta ✔' : '👍'; b.disabled = !s.voting;
        b.className = mine.includes(x.id) ? 'like main' : 'like';
        b.onclick = () => client.publish(`cr2027/${room}/cmd`, JSON.stringify({ a: 'vote', id: x.id, who }));
      } else {
        b.textContent = '🎧 Escuchar';
        b.onclick = () => { $('#send').hidden = true; listen(x.id, x.drop); studio.test(); };
      }
      li.append(b); return li;
    }));
  });
}

/* ---------- arranque ---------- */
syncClock();
setInterval(syncClock, 600000);
const controlRoom = (params.get('control') || '').toUpperCase();
const voteRoom = (params.get('votar') || '').toUpperCase();
const viewRoom = (params.get('ver') || '').toUpperCase();
if (params.has('reloj')) runScreen(null, true);
else if (/^[A-Z0-9]{4,8}$/.test(viewRoom)) runScreen(viewRoom);
else if (/^[A-Z0-9]{4,8}$/.test(voteRoom)) runVoter(voteRoom);
else if (/^[A-Z0-9]{4,8}$/.test(controlRoom)) runRemote(controlRoom);
else if (params.has('pantalla')) runScreen();
else {
  $('#home').hidden = false;
  $('#goScreen').onclick = () => { location.search = '?pantalla'; };
  $('#goRemote').onclick = () => {
    const c = $('#code').value.trim().toUpperCase();
    if (/^[A-Z0-9]{4,8}$/.test(c)) location.search = '?control=' + c; else $('#code').focus();
  };
}
