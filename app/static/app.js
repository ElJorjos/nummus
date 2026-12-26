(() => {
'use strict';

/* ════════════════ utilidades ════════════════ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const COP = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
const money = (n) => COP.format(Math.round(n || 0)).replace(/ /g, ' ');
const signedMoney = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
const compact = (v) => {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace('.', ',') + ' M';
  if (a >= 1e3) return Math.round(v / 1e3) + ' k';
  return String(v);
};
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const curMonth = () => today().slice(0, 7);
const shiftMonth = (m, delta) => {
  const i = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + delta;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
};
const monthLabel = (m) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const dayLabel = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
};
const KIND_LABEL = { banco: 'Banco', efectivo: 'Efectivo', billetera: 'Billetera digital (Nequi, Daviplata…)', tarjeta: 'Tarjeta de crédito', ahorro: 'Ahorros', deuda: 'Préstamo o deuda', otro: 'Otra' };
/* Las deudas no son plata tuya: van en su propio apartado y no suman al total. */
const esDeuda = (a) => a && a.kind === 'deuda';

/** Misma lógica que el servidor: acepta 45000, 45.000, 45.000,50 o 1,234.56 */
function parseMoney(raw) {
  let s = String(raw ?? '').trim().replace(/[\s$]/g, '').replace(/cop/i, '');
  if (!s) return null;
  const neg = /^[-−–]/.test(s);
  s = s.replace(/[-−–]/g, '').replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  if (s.includes(',') && s.includes('.')) {
    const dec = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const th = dec === ',' ? '.' : ',';
    s = s.split(th).join('').replace(dec, '.');
  } else if (s.includes(',') || s.includes('.')) {
    const sep = s.includes(',') ? ',' : '.';
    const parts = s.split(sep);
    if (parts.length > 2) s = parts.join('');
    else if (parts[1].length === 3 && parts[0].length >= 1 && parts[0].length <= 3 && parts[0] !== '0') s = parts[0] + parts[1];
    else s = (parts[0] || '0') + '.' + parts[1];
  }
  const n = parseFloat(s);
  if (!isFinite(n)) return null;
  return neg ? -n : n;
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
};

/* Dentro del APK la cookie de sesión no sobrevive al cierre de la app, así que allí
   guardamos el testigo y lo mandamos en una cabecera. En un navegador normal no se usa. */
const APP_MODE = (() => {
  try {
    const q = new URLSearchParams(location.search);
    if (q.get('app') === '1') {
      localStorage.setItem('appmode', '1');
      // El APK ya comprobó que el servidor no contesta: se arranca con lo guardado, sin volver a esperar.
      if (q.get('off') === '1' && window.OFF) OFF.setOffline(true);
      history.replaceState(null, '', location.pathname + location.hash);
    }
    return localStorage.getItem('appmode') === '1';
  } catch { return false; }
})();
const sessionToken = {
  get() { return APP_MODE ? store.get('sesion') || '' : ''; },
  set(t) { if (APP_MODE && t) store.set('sesion', t); },
  clear() { try { localStorage.removeItem('sesion'); } catch { /* nada */ } },
};

let toastTimer;
function toast(msg, err, action) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (action ? ' <button type="button" class="toast-act">' + esc(action.label) + '</button>' : '');
  t.className = 'show' + (err ? ' err' : '') + (action ? ' has-act' : '');
  if (action) {
    $('.toast-act', t).addEventListener('click', () => { t.className = ''; action.fn(); });
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, action ? 7000 : 4000);
}

/* Con el servidor apagado y Tailscale encendido, la conexión no falla: se queda colgada un minuto o más.
   Por eso cada petición de este tipo tiene un límite, y al cumplirse se sigue sin conexión. */
const LIMITE = { conCopia: 5000, sinCopia: 20000, anotar: 10000 };
function limiteDe(path, method, hayCopia) {
  if (method === 'POST' && path === '/transactions') return LIMITE.anotar;
  if (method !== 'GET') return 0;   // importar extractos y copias de seguridad pueden tardar
  return hayCopia ? LIMITE.conCopia : LIMITE.sinCopia;
}
async function fetchConLimite(url, opt, ms) {
  if (!ms) return fetch(url, opt);
  const corta = new AbortController();
  const reloj = setTimeout(() => corta.abort(), ms);
  try { return await fetch(url, { ...opt, signal: corta.signal }); } finally { clearTimeout(reloj); }
}

async function api(path, { method = 'GET', body, form, noQueue } = {}) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  // El id va desde el primer intento: si el servidor sí lo guardó pero no alcanzó a contestar, reenviarlo no duplica.
  if (window.OFF && method === 'POST' && path === '/transactions' && body && !body.client_id) body = { ...body, client_id: OFF.newId() };
  const tok = sessionToken.get();
  if (tok) opt.headers['X-Nummus-Session'] = tok;
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  if (form) opt.body = form;
  const copia = method === 'GET' && window.OFF && OFF.cacheable(path) ? await OFF.get(path) : null;
  let r;
  try {
    // Ya se sabe que no hay servidor: ni leer ni anotar esperan. De notar que volvió se encarga vigilar().
    if (window.OFF && OFF.isOffline() && !noQueue && (method === 'GET' || (method === 'POST' && path === '/transactions'))) throw new Error('sin servidor');
    r = await fetchConLimite('/api' + path, opt, limiteDe(path, method, !!copia));
    // 502-504 los pone el proxy de Tailscale cuando la app está apagada: es lo mismo que no tener conexión.
    if (r.status >= 502 && r.status <= 504) throw new Error('sin servidor');
  } catch {
    /* Sin red: lo que se puede anotar se guarda para después; lo demás se sirve de lo guardado. */
    if (window.OFF) {
      OFF.setOffline(true);
      if (method === 'POST' && path === '/transactions' && !noQueue && body) return OFF.queue(body);
      if (method === 'GET' && OFF.cacheable(path)) {
        const meta = { accounts: S.accounts, cats: S.cats };
        if (copia) return OFF.merge(path, copia, meta);
        // La lista de movimientos se arma igual, aunque no se haya abierto antes: así ves lo que anotaste.
        if (path.startsWith('/transactions?')) return OFF.merge(path, { items: [], total: 0, income: 0, expense: 0 }, meta);
      }
    }
    const e = new Error('Sin conexión con el servidor');
    e.offline = true;
    throw e;
  }
  if (window.OFF) OFF.setOffline(false);
  let data = null;
  try { data = await r.json(); } catch { /* sin cuerpo */ }
  if (r.status === 401 && !path.startsWith('/auth/')) { authScreen('login'); throw new Error('Tu sesión expiró'); }
  if (!r.ok) {
    const d = data && data.detail;
    const custom = Array.isArray(d) && d[0] && typeof d[0].msg === 'string' && d[0].msg.startsWith('Value error, ') ? d[0].msg.slice(13) : '';
    throw new Error(typeof d === 'string' ? d : custom || (Array.isArray(d) ? 'Revisa los datos ingresados' : `Error ${r.status}`));
  }
  if (method === 'GET' && window.OFF && OFF.cacheable(path)) OFF.put(path, data);
  return data;
}

/* ---------- aviso de «sin conexión» y envío de lo pendiente ---------- */
let flushing = false;
async function flushPending(silent) {
  if (flushing || !window.OFF || !OFF.count()) return;
  flushing = true;
  try {
    const n = await OFF.flush(api);
    if (n) {
      await loadMeta().catch(() => {});
      if (!silent) toast(`${n} movimiento${n === 1 ? '' : 's'} enviado${n === 1 ? '' : 's'} al servidor`);
      refresh();
    }
  } finally { flushing = false; }
}

const cuando = (ms) => {
  const d = new Date(ms), hoy = new Date();
  const hora = d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === hoy.toDateString() ? 'hoy, ' + hora : d.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) + ', ' + hora;
};

/** Pregunta si el servidor volvió; si es así, envía lo pendiente y pone la pantalla al día. */
async function buscarServidor() {
  try {
    const r = await fetchConLimite('/healthz', { cache: 'no-store' }, 5000);
    if (!r.ok) return false;
  } catch { return false; }
  OFF.setOffline(false);
  await enviarPrefs();
  const habia = OFF.count();
  await flushPending();
  // Se refresca lo que se ve, salvo que haya un formulario a medio llenar.
  if (S.me && $('#view') && !habia && !$('#ov') && !/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) {
    await loadMeta().catch(() => {}); refresh();
  }
  return true;
}

/* Si lo que volvió fue el servidor y no la red, el navegador no avisa: se pregunta cada tanto,
   primero seguido (pudo ser un tropiezo) y luego cada 20 segundos. */
let reloj = null, intentos = 0;
function vigilar() {
  if (!OFF.isOffline()) { clearTimeout(reloj); reloj = null; intentos = 0; return; }
  if (reloj) return;
  reloj = setTimeout(async () => {
    if (!document.hidden) { intentos += 1; await buscarServidor(); }
    reloj = null;
    vigilar();
  }, [1000, 4000, 10000][intentos] || 20000);
}

function renderOfflineBar() {
  let bar = $('#offbar');
  const n = window.OFF ? OFF.count() : 0;
  const fail = window.OFF ? OFF.failed().length : 0;
  const off = window.OFF && OFF.isOffline();
  if (!off && !n && !fail) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'offbar';
    document.body.appendChild(bar);
  }
  const txt = off
    ? (n ? `Sin conexión · ${n} por enviar` : `Sin conexión${OFF.ultima() ? ' · datos de ' + cuando(OFF.ultima()) : ''}`)
    : (n ? `${n} movimiento${n === 1 ? '' : 's'} por enviar` : '');
  bar.className = off ? 'off' : 'pend';
  bar.innerHTML = `<span>${esc(txt || 'Pendientes por enviar')}</span>` +
    (fail ? `<button type="button" id="off-fail">${fail} con error</button>` : '') +
    (!off && n ? '<button type="button" id="off-send">Enviar ahora</button>' : '') +
    (off ? '<button type="button" id="off-retry">Reintentar</button>' : '');
  const otra = $('#off-retry');
  if (otra) otra.addEventListener('click', async () => {
    otra.disabled = true; otra.textContent = 'Buscando…';
    if (!(await buscarServidor())) { toast('El servidor todavía no contesta'); renderOfflineBar(); }
  });
  const send = $('#off-send');
  if (send) send.addEventListener('click', () => flushPending());
  const bad = $('#off-fail');
  if (bad) bad.addEventListener('click', failedModal);
}

function failedModal() {
  const list = OFF.failed();
  openSheet('Movimientos que no se pudieron enviar', `<p class="muted" style="margin-bottom:12px">El servidor los rechazó, así que reintentar no sirve. Míralos, anótalos otra vez si hacen falta y bórralos de aquí.</p>
    <div class="card list flush">${list.map((x) => `<div class="row" style="cursor:default"><span class="row-main"><span class="row-title">${esc(x.body.description || '(sin descripción)')}</span><span class="row-sub">${esc(x.body.date)} · ${esc(x.error || '')}</span></span><span class="amt">${signedMoney(x.body.amount)}</span><button class="icon-btn" data-dropc="${esc(x.client_id)}" aria-label="Quitar">✕</button></div>`).join('')}</div>
    <div class="actions"><span class="grow"></span><button type="button" class="btn btn-primary" data-close>Listo</button></div>`, (ov) => {
    $$('[data-dropc]', ov).forEach((b) => b.addEventListener('click', async () => {
      await OFF.drop(b.dataset.dropc);
      closeSheet(); refresh();
    }));
  });
}

/* ════════════════ estado ════════════════ */
const S = {
  month: curMonth(), me: null, accounts: [], cats: [], tok: 0, charts: [],
  scope: store.get('scope') === 'shared' ? 'shared' : 'private', pigs: {},
  f: { q: '', account: '', cat: '', kind: '', all: false },
  items: [], total: 0, imp: null, lots: [], open: new Set(['acc']), sel: null, shortcuts: [], openReg: false,
  prefs: null, look: 'temas',
};
const catById = (id) => S.cats.find((c) => c.id === id);
const activeAccounts = () => S.accounts.filter((a) => !a.archived);
const hasShared = () => S.accounts.some((a) => a.shared);
/* Ámbito: lo privado y lo compartido nunca se mezclan. Sin cuentas compartidas, siempre es privado. */
const scopeNow = () => (hasShared() && S.scope === 'shared' ? 'shared' : 'private');
const HEX = /^#[0-9a-fA-F]{6}$/;
const safeColor = (c, fallback = '#8a948e') => (HEX.test(c || '') ? c : fallback);
/* Iconos: burbuja de color con el dibujo de la categoría o de la cuenta. */
const catBubble = (c, cls = '') => `<span class="ico ${cls}" style="--c:${safeColor(c && c.color)}">${IC.svg(IC.catIconName(c))}</span>`;
const accBubble = (a, cls = '') => `<span class="ico acc ${esDeuda(a) ? 'debt' : ''} ${cls}">${IC.svg(IC.accIconName(a))}</span>`;

/* ════════════════ apariencia (paleta, modo, animación) ════════════════ */
const PALETTES = [
  ['bosque', 'Bosque', ['#1f6f5c', '#e1efe9', '#f6f4ef']], ['oceano', 'Océano', ['#1f5f8b', '#e0edf7', '#f2f5f8']],
  ['atardecer', 'Atardecer', ['#c2571a', '#fbe9dc', '#f8f4ef']], ['lavanda', 'Lavanda', ['#6b4fbb', '#ece7f8', '#f5f3f9']],
  ['rosa', 'Rosa', ['#c2415f', '#fae3ea', '#f9f4f5']], ['grafito', 'Grafito', ['#3f4a56', '#e6e9ed', '#f3f4f5']],
];
const MODES = [['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']];
const SIZES = [['normal', 'Normal'], ['grande', 'Grande'], ['enorme', 'Muy grande']];
const CORNERS = [['recta', 'Rectas'], ['suave', 'Suaves'], ['redonda', 'Redondas']];
const ANIMS = { 1: 'Cerdito', 2: 'Pixel', 3: 'Medalla' };
/* Temas listos: id, nombre, principal, fondo, ingresos, gastos, avisos y el modo en que se ven como son. */
const TEMAS = [
  ['t-oceano', 'Cristal Océano Profundo', '#22d3ee', '#04070c', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-nocturno', 'Nocturno', '#b197fc', '#08060d', '#4ade80', '#f87171', '#fbbf24', 'dark'],
  ['t-bosque', 'Bosque profundo', '#4ade80', '#06110b', '#a3e635', '#fb7185', '#fbbf24', 'dark'],
  ['t-oceano-azul', 'Océano profundo', '#38bdf8', '#030f1a', '#2dd4bf', '#fb7185', '#fbbf24', 'dark'],
  ['t-atardecer', 'Atardecer profundo', '#fb923c', '#170a0d', '#34d399', '#f87171', '#fbbf24', 'dark'],
  ['t-lavanda', 'Lavanda profunda', '#c4b5fd', '#0f0d19', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-rosa', 'Rosa profunda', '#f9a8d4', '#150a12', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-grafito', 'Grafito profundo', '#cbd5e1', '#0b0c0e', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-menta', 'Menta Polar', '#5eead4', '#061110', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-ambar', 'Ámbar Volcán', '#fbbf24', '#130802', '#a3e635', '#f87171', '#fb923c', 'dark'],
  ['t-cerezo', 'Cerezo Nocturno', '#f472b6', '#150811', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-selva', 'Selva Esmeralda', '#34d399', '#04130c', '#a3e635', '#fb7185', '#fbbf24', 'dark'],
  ['t-coral', 'Coral Profundo', '#fb7185', '#120a0a', '#34d399', '#f87171', '#fbbf24', 'dark'],
  ['t-arena', 'Arena Dorada', '#d97706', '#f6ecda', '#059669', '#e11d48', '#d97706', 'light'],
  ['t-cielo', 'Cielo Bruma', '#0891b2', '#e8f0f6', '#059669', '#e11d48', '#d97706', 'light'],
  ['t-tinta', 'Tinta Violeta', '#8b5cf6', '#0a0714', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-medianoche', 'Medianoche Púrpura', '#a855f7', '#0c0714', '#4ade80', '#fb7185', '#fbbf24', 'dark'],
  ['t-nordico', 'Bosque Nórdico', '#2dd4bf', '#081210', '#a3e635', '#fb7185', '#fbbf24', 'dark'],
  ['t-ciruela', 'Ciruela', '#e879f9', '#140913', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-opalo', 'Ópalo', '#14b8a6', '#eef2f5', '#059669', '#e11d48', '#d97706', 'light'],
  ['t-carbono', 'Carbono Vivo', '#a3e635', '#08090a', '#34d399', '#fb7185', '#fbbf24', 'dark'],
  ['t-cafe', 'Café Medianoche', '#d2a679', '#100a07', '#34d399', '#fb7185', '#fbbf24', 'dark'],
];
const temaDe = (id) => TEMAS.find((t) => t[0] === id);
const coloresTema = ([, , accent, bg, income, expense, warn]) => ({ accent, bg, income, expense, warn });
const FONTS = [['sistema', 'Del teléfono'], ['nunito', 'Nunito'], ['quicksand', 'Quicksand'], ['baloo', 'Baloo'], ['fredoka', 'Fredoka'], ['comfortaa', 'Comfortaa'], ['lexend', 'Lexend'], ['poppins', 'Poppins']];
const BTNS = [['auto', 'Como las esquinas'], ['redondos', 'Redondos'], ['suaves', 'Suaves'], ['rectos', 'Rectos']];
const DENSE = [['normal', 'Amplio'], ['compacta', 'Compacto']];
const MENUS = [['texto', 'Iconos y nombres'], ['iconos', 'Solo iconos']];
/* Efectos de 0 al máximo: resplandor del fondo, color en las tarjetas y transparencia. */
const EFECTOS = [['glow', 'Resplandor del fondo', 100], ['tint', 'Color en las tarjetas', 20], ['glass', 'Tarjetas transparentes', 60]];
const PREFS0 = { palette: 'bosque', mode: 'auto', anim: 1, custom: null, size: 'normal', corners: 'suave', mine: [], font: 'sistema', btns: 'auto', dense: 'normal', menu: 'texto', glow: 0, tint: 0, glass: 0 };
const MAX_TEMAS = 12;
const COLOR_KEYS = ['accent', 'bg', 'income', 'expense', 'warn'];
/** Cuatro colores válidos y, si lo hay, el de avisos (las gamas de antes no lo tenían). */
function cleanColors(c) {
  if (!c || !COLOR_KEYS.slice(0, 4).every((k) => HEX.test(c[k] || ''))) return null;
  return { accent: c.accent, bg: c.bg, income: c.income, expense: c.expense, warn: HEX.test(c.warn || '') ? c.warn : '#b7791f' };
}
const mismosColores = (a, b) => !!a && !!b && COLOR_KEYS.every((k) => a[k].toLowerCase() === b[k].toLowerCase());
function cleanPrefs(p) {
  const o = { ...PREFS0, mine: [] };
  if (!p || typeof p !== 'object') return o;
  for (const m of (Array.isArray(p.mine) ? p.mine : []).slice(0, MAX_TEMAS)) {
    const c = cleanColors(m);
    if (c && typeof m.name === 'string' && m.name.trim()) o.mine.push({ name: m.name.trim().slice(0, 30), ...c });
  }
  o.custom = cleanColors(p.custom);
  if (o.custom && !o.mine.some((m) => mismosColores(m, o.custom)) && o.mine.length < MAX_TEMAS) o.mine.push({ name: 'Mi gama', ...o.custom });   // la gama única de antes
  if (p.palette === 'propia' ? o.custom : (PALETTES.some((x) => x[0] === p.palette) || temaDe(p.palette))) o.palette = p.palette;
  for (const [k, lista] of [['size', SIZES], ['corners', CORNERS], ['mode', MODES], ['font', FONTS], ['btns', BTNS], ['dense', DENSE], ['menu', MENUS]]) if (lista.some((x) => x[0] === p[k])) o[k] = p[k];
  for (const [k, , max] of EFECTOS) if (Number.isInteger(p[k])) o[k] = Math.max(0, Math.min(max, p[k]));
  if ([1, 2, 3].includes(p.anim)) o.anim = p.anim;
  return o;
}
/* ── Gama propia: la persona elige cinco colores y de ahí salen todos los tonos, en claro y en oscuro.
   Los textos se corrigen solos hasta que se lean bien (contraste 4,5:1) sobre su fondo. ── */
const rgbDe = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hexDe = (c) => '#' + c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
const mezcla = (a, b, t) => { const x = rgbDe(a), y = rgbDe(b); return hexDe(x.map((v, i) => v + (y[i] - v) * t)); };
const luz = (h) => { const [r, g, b] = rgbDe(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contraste = (a, b) => { const x = luz(a), y = luz(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Acerca un color al negro o al blanco lo mínimo para que se lea sobre todos esos fondos. */
function legible(color, fondos, oscuro) {
  for (let t = 0; t < 1; t += 0.04) {
    const c = mezcla(color, oscuro ? '#ffffff' : '#000000', t);
    if (fondos.every((f) => contraste(c, f) >= 4.5)) return c;
  }
  return oscuro ? '#ffffff' : '#000000';
}
function tonosPropios(c, oscuro) {
  // Un fondo muy oscuro en modo claro (o al revés) no serviría: se conserva el tono y se ajusta la luz.
  let bg = c.bg;
  if (oscuro) { if (luz(bg) > 0.03) bg = mezcla('#0d0f10', c.bg, 0.1); }
  else for (let t = 0; luz(bg) < 0.72 && t <= 1; t += 0.05) bg = mezcla(c.bg, '#ffffff', t);
  const surface = oscuro ? mezcla(bg, '#ffffff', 0.05) : mezcla(bg, '#ffffff', 0.75);
  const hover = oscuro ? mezcla(bg, '#ffffff', 0.11) : mezcla(bg, '#000000', 0.045);
  const fondos = [bg, surface, hover];
  const soft = mezcla(surface, c.accent, oscuro ? 0.2 : 0.13);
  const accent = legible(c.accent, [...fondos, soft], oscuro);
  const income = legible(c.income, fondos, oscuro), expense = legible(c.expense, fondos, oscuro);
  const warn = legible(c.warn || '#b7791f', fondos, oscuro);
  const encima = (f) => (contraste('#ffffff', f) >= contraste('#0c0f12', f) ? '#ffffff' : '#0c0f12');   // texto sobre un botón de ese color
  return {
    '--bg': bg, '--surface': surface, '--surface-2': mezcla(bg, surface, 0.5), '--hover': hover,
    '--line': oscuro ? mezcla(bg, '#ffffff', 0.16) : mezcla(bg, '#000000', 0.1),
    '--ink': mezcla(oscuro ? '#f2f4f3' : '#171b1a', c.accent, 0.06),
    '--muted': legible(mezcla(mezcla(c.bg, c.accent, 0.3), '#7d8580', 0.7), fondos, oscuro),
    '--accent': accent, '--accent-soft': soft,
    '--accent-ink': encima(accent),
    '--income': income, '--expense': expense, '--on-income': encima(income), '--on-expense': encima(expense),
    '--warn': warn, '--warn-soft': mezcla(surface, warn, oscuro ? 0.1 : 0.12),
  };
}
const TONOS = ['--bg', '--surface', '--surface-2', '--hover', '--line', '--ink', '--muted', '--accent', '--accent-soft', '--accent-ink', '--income', '--expense', '--on-income', '--on-expense', '--warn', '--warn-soft'];
const esOscuro = (mode) => (mode === 'auto' ? !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) : mode === 'dark');
/** Pinta la página con unas preferencias, sin guardarlas (sirve también para la vista previa). */
function pintar(p) {
  const r = document.documentElement;
  r.dataset.palette = p.palette; r.dataset.mode = p.mode; r.dataset.size = p.size; r.dataset.corners = p.corners;
  r.dataset.font = p.font; r.dataset.btns = p.btns; r.dataset.dense = p.dense; r.dataset.menu = p.menu;
  r.toggleAttribute('data-brillo', p.glow > 0); r.toggleAttribute('data-tarjeta', p.tint > 0 || p.glass > 0);
  EFECTOS.forEach(([k]) => r.style.setProperty('--' + k, p[k]));
  const tema = temaDe(p.palette), colores = tema ? coloresTema(tema) : p.palette === 'propia' ? p.custom : null;
  const t = colores ? tonosPropios(colores, esOscuro(p.mode)) : null;
  TONOS.forEach((k) => { if (t) r.style.setProperty(k, t[k]); else r.style.removeProperty(k); });
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', getComputedStyle(r).getPropertyValue('--accent').trim() || '#1f6f5c');
}
function applyPrefs(p) {
  S.prefs = cleanPrefs(p);
  store.set('prefs', JSON.stringify(S.prefs));
  pintar(S.prefs);
}
async function savePrefs(part) {
  applyPrefs({ ...S.prefs, ...part });
  store.set('prefs.pend', String(S.me.id));   // hasta que el servidor lo confirme
  await enviarPrefs(true);
}
/** Manda la apariencia al servidor. Sin conexión queda anotada y se manda al volver. */
async function enviarPrefs(avisar) {
  if (!S.me || store.get('prefs.pend') !== String(S.me.id)) return;
  if (OFF.isOffline()) return;
  const enviado = JSON.stringify(S.prefs);
  try {
    S.me.prefs = await api('/me/prefs', { method: 'PUT', body: S.prefs });
    if (JSON.stringify(S.prefs) === enviado) store.set('prefs.pend', '');
  } catch (e) { if (avisar && !e.offline) toast(e.message, true); }
}
S.prefs = cleanPrefs(null);
try { applyPrefs(JSON.parse(store.get('prefs') || 'null')); } catch { /* sin preferencias guardadas */ }

/* ════════════════ animaciones Lottie (cerdito, alcancía, medalla) ════════════════ */
const reduceMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const lotCache = {};
function lotData(kind, n) {
  const k = kind + '-' + n;
  if (!lotCache[k]) lotCache[k] = fetch(`/static/anim/${k}.json`).then((r) => { if (!r.ok) throw new Error('animación'); return r.json(); }).catch((e) => { delete lotCache[k]; throw e; });
  return lotCache[k];
}
const LOT_END = { 1: 351, 2: 355, 3: 351 }; // cuadro en que termina la última pieza de cada diseño
const lotFrame = (pct) => Math.round((Math.min(Math.max(pct, 0), 100) / 100) * LOT_END[S.prefs.anim]);
function destroyLots() { S.lots.forEach((a) => { try { a.destroy(); } catch { /* ya destruida */ } }); S.lots = []; }
async function lotLoad(el, kind, n, opts = {}) {
  const data = await lotData(kind, n);
  if (!el.isConnected) return null;
  el.innerHTML = '';
  const anim = lottie.loadAnimation({ container: el, renderer: 'svg', loop: !!opts.loop, autoplay: false, animationData: JSON.parse(JSON.stringify(data)), rendererSettings: { preserveAspectRatio: 'xMidYMid meet' } });
  S.lots.push(anim); el._anim = anim;
  return anim;
}
/* Meta cumplida: la animación de celebración en bucle (un cuadro fijo si el sistema pide menos movimiento). */
async function lotMeta(el, n) {
  const anim = await lotLoad(el, 'meta', n, { loop: true });
  if (!anim) return;
  if (reduceMotion()) anim.goToAndStop(60, true); else anim.goToAndPlay(0, true);
}
/* Ahorrando: el cuadro depende del avance; si el avance subió, se anima desde el punto anterior. */
async function lotGoal(el, g, celebrate) {
  const anim = await lotLoad(el, 'ahorrando', S.prefs.anim, { loop: false });
  if (!anim) return;
  const to = lotFrame(g.pct), prev = S.pigs[g.id], from = prev == null ? 0 : Math.min(lotFrame(prev), to);
  S.pigs[g.id] = g.pct;
  if (reduceMotion()) { anim.goToAndStop(to, true); return; }
  anim.goToAndStop(from, true);
  if (to > from) anim.playSegments([from, to], true);
  if (celebrate) anim.addEventListener('complete', () => { anim.destroy(); S.lots = S.lots.filter((a) => a !== anim); lotMeta(el, S.prefs.anim).catch(() => {}); });
}

const ICON = {
  movimientos: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  importar: '<svg viewBox="0 0 24 24"><path d="M12 16V4m0 0L8 8m4-4 4 4M4 20h16"/></svg>',
  presupuestos: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/></svg>',
  resumen: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7M6 10v10h12V10"/></svg>',
  ahorro: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="6.5" rx="7" ry="3"/><path d="M5 6.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5M5 11.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/></svg>',
  ajustes: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
};
const LOGO = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-width="1.8"/><g fill="currentColor"><rect x="7.4" y="12.6" width="2.4" height="4.2" rx=".9"/><rect x="10.8" y="9.6" width="2.4" height="7.2" rx=".9"/><rect x="14.2" y="7" width="2.4" height="9.8" rx=".9"/></g></svg>';
const NAV = [['resumen', 'Inicio'], ['movimientos', 'Movimientos'], ['ahorro', 'Ahorro'], ['ajustes', 'Más']];
const NAV_PARENT = { importar: 'movimientos', extractos: 'movimientos', presupuestos: 'ajustes', apariencia: 'ajustes', unirse: 'ajustes' };

/* ════════════════ modal ════════════════ */
let lastFocus = null;
function openSheet(title, html, mount) {
  closeSheet();
  lastFocus = document.activeElement;
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.id = 'ov';
  ov.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Cerrar">✕</button></div>${html}</div>`;
  document.body.appendChild(ov);
  document.body.classList.add('noscroll');
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
  ov.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  if (window.matchMedia && matchMedia('(hover: hover)').matches) {
    const first = $('input:not([type=hidden]):not([type=checkbox]), select', ov);
    if (first) first.focus();
  }
  if (mount) mount(ov);
  return ov;
}
function closeSheet() {
  const ov = $('#ov');
  if (!ov) return;
  ov.remove();
  if (ov.alCerrar) ov.alCerrar();
  document.body.classList.remove('noscroll');
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

/* ════════════════ PIN de la app ════════════════
   Candado local: la sesión sigue abierta, pero al abrir la app de nuevo pide 4 dígitos.
   Protege de que alguien coja tu teléfono desbloqueado; no cifra nada ni sustituye a la contraseña. */
let desbloqueado = false;

const pinGuardado = () => { try { return JSON.parse(store.get('pin') || 'null'); } catch { return null; } };
const hayPin = () => !!(pinGuardado() || {}).hash;
const quitarPin = () => { try { localStorage.removeItem('pin'); } catch { /* nada */ } };

async function pinHash(pin, sal) {
  const txt = sal + '|' + pin;
  if (window.crypto && crypto.subtle && crypto.subtle.digest) {
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch { /* sin contexto seguro (http sin cifrar): se usa el respaldo */ }
  }
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < txt.length; i++) {
    const c = txt.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b + c + i, 2654435761) >>> 0;
  }
  return 'x' + a.toString(16) + b.toString(16);
}

async function guardarPin(pin) {
  const sal = String(Date.now()) + Math.random().toString(36).slice(2);
  store.set('pin', JSON.stringify({ sal, hash: await pinHash(pin, sal) }));
}
async function pinCorrecto(pin) {
  const g = pinGuardado();
  return !!g && (await pinHash(pin, g.sal)) === g.hash;
}

/** Pantalla de bloqueo. Al acertar, sigue el arranque normal. */
function pantallaPin() {
  closeSheet();
  let fallos = +(store.get('pinfallos') || 0);
  $('#app').innerHTML = `<div class="auth"><form class="card auth-card pin-card" id="pin-form">
    <div class="brand"><span class="logo">${LOGO}</span><b>Nummus</b></div>
    <h1>Escribe tu PIN</h1>
    <p class="muted">Tu sesión sigue abierta. Solo confirma que eres tú.</p>
    <input class="input pin-input" id="pin-in" type="password" inputmode="numeric" autocomplete="off"
           maxlength="4" pattern="[0-9]*" aria-label="PIN de 4 dígitos" required>
    <p class="form-error" id="pin-err" role="alert"></p>
    <div class="actions" style="justify-content:center"><button type="button" class="btn btn-ghost" id="pin-salir">Olvidé mi PIN · entrar con mi contraseña</button></div>
  </form></div>`;
  const campo = $('#pin-in');
  campo.focus();
  const err = (m) => { $('#pin-err').textContent = m; };
  const intentar = async () => {
    const v = campo.value;
    if (v.length < 4) return;
    if (await pinCorrecto(v)) {
      store.set('pinfallos', '0');
      desbloqueado = true;
      boot();
      return;
    }
    fallos += 1;
    store.set('pinfallos', String(fallos));
    campo.value = '';
    if (fallos >= 5) {
      err('Demasiados intentos. Vuelve a entrar con tu usuario y contraseña.');
      await cerrarSesion();
      return;
    }
    err(`PIN incorrecto. Te quedan ${5 - fallos} intento${5 - fallos === 1 ? '' : 's'}.`);
  };
  campo.addEventListener('input', () => { err(''); if (campo.value.length === 4) intentar(); });
  $('#pin-form').addEventListener('submit', (e) => { e.preventDefault(); intentar(); });
  $('#pin-salir').addEventListener('click', cerrarSesion);
}

/** Salir del usuario: borra sesión y PIN, y pide credenciales. */
async function cerrarSesion() {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* sin conexión o sesión vencida */ }
  sessionToken.clear();
  quitarPin();
  store.set('pinfallos', '0');
  desbloqueado = false;
  S.me = null;
  history.replaceState(null, '', '#/resumen');
  authScreen('login');
}

/** Editor de un tema propio: la app entera cambia mientras eliges; solo se guarda con el botón. */
const IDEAS = [
  ['Café', '#7a4a2b', '#f5ede3', '#3f7d4e', '#b23a2e'], ['Menta', '#0f8b8d', '#e9f7f3', '#2b8a3e', '#d1495b'],
  ['Noche', '#3d5a98', '#e6eaf5', '#2a8c6a', '#c44569'], ['Mango', '#d9780a', '#fff5e0', '#4c8b2b', '#c0392b'],
  ['Uva', '#8e3b8a', '#f7ebf6', '#2f8f6b', '#c2413a'], ['Cielo', '#1d7fc4', '#eaf5fd', '#22875a', '#d0453b'],
];
const CAMPOS = [['accent', 'Color principal', 'Botones, enlaces y lo que está elegido'], ['bg', 'Fondo', 'El tono de toda la página. Si es muy oscuro, la app pasa a modo oscuro'],
  ['income', 'Ingresos', 'La plata que entra'], ['expense', 'Gastos', 'La plata que sale'], ['warn', 'Avisos', 'Topes por pasarse y lo que hay que revisar']];
/** Un fondo muy oscuro solo se ve como es en modo oscuro. */
const modoPara = (c, mode) => (luz(c.bg) < 0.03 ? 'dark' : mode);
/** Al dejar un tema que puso su propio modo, se vuelve a seguir el del teléfono. */
const modoLibre = () => (temaDe(S.prefs.palette) || (S.prefs.palette === 'propia' && luz(S.prefs.custom.bg) < 0.03) ? 'auto' : S.prefs.mode);
const muestras = (c) => `<span class="sw">${[c.bg, c.accent, c.income, c.expense].map((x) => `<i style="background:${x}"></i>`).join('')}</span>`;
function temaModal(i = -1) {
  const css = (n, d) => { const v = cssv(n); return HEX.test(v) ? v : d; };
  const de = S.prefs.mine[i], base = temaDe(S.prefs.palette);
  let c = cleanColors(de || (base && coloresTema(base)) || { accent: css('--accent', '#1f6f5c'), bg: css('--bg', '#f6f4ef'), income: css('--income', '#1b7a4b'), expense: css('--expense', '#b4432f'), warn: css('--warn', '#b7791f') });
  openSheet(de ? 'Editar mi tema' : 'Crear un tema', `<form id="gf">
    <p class="muted" style="margin-bottom:12px">Toca un color para cambiarlo. Los demás tonos salen de estos cinco, y los textos se ajustan solos para que se lean bien.</p>
    <label class="field">Nombre<input class="input" id="g-name" maxlength="30" autocomplete="off" placeholder="Mi tema" value="${esc(de ? de.name : '')}"></label>
    <div class="gama">${CAMPOS.map(([k, n, d]) => `<label class="gama-row"><input class="swatch" type="color" data-g="${k}"><span><b>${n}</b><small class="muted">${d}</small></span></label>`).join('')}</div>
    <div class="group-title" style="padding-left:0">O empieza desde una idea</div>
    <div class="ideas">${IDEAS.map(([n, ...x], j) => `<button type="button" class="pal" data-idea="${j}"><span class="sw">${x.map((y) => `<i style="background:${y}"></i>`).join('')}</span><b>${n}</b></button>`).join('')}</div>
    <div class="group-title" style="padding-left:0">Así se ve</div>
    <div class="card gama-prev"><div class="kv"><span>Salario</span><b class="pv-in">+ $1.200.000</b></div><div class="kv"><span>Mercado<small class="muted" style="display:block">Efectivo · hoy</small></span><b class="pv-out">− $85.000</b></div>
      <div class="actions" style="margin:10px 0 0"><span class="btn btn-primary">Botón</span><span class="btn">Otro</span></div></div>
    <div class="actions">${de ? '<button type="button" class="btn btn-danger" id="g-del">Borrar</button>' : '<button type="button" class="btn" data-close>Cancelar</button>'}<span class="grow"></span><button class="btn btn-primary">Guardar tema</button></div></form>`, (ov) => {
    const ver = () => { $$('[data-g]', ov).forEach((x) => { x.value = c[x.dataset.g]; }); pintar({ ...S.prefs, palette: 'propia', custom: c, mode: modoPara(c, S.prefs.mode) }); };
    ver();
    ov.alCerrar = () => pintar(S.prefs);   // cancelar, ✕ o «atrás» dejan los colores de antes
    $$('[data-g]', ov).forEach((x) => x.addEventListener('input', () => { c = { ...c, [x.dataset.g]: x.value }; ver(); }));
    $$('[data-idea]', ov).forEach((b) => b.addEventListener('click', () => { const [, accent, bg, income, expense] = IDEAS[+b.dataset.idea]; c = { ...c, accent, bg, income, expense }; ver(); }));
    const del = $('#g-del', ov);
    if (del) del.addEventListener('click', () => {
      if (!confirm(`¿Borrar el tema «${de.name}»?`)) return;
      const enUso = S.prefs.palette === 'propia' && mismosColores(S.prefs.custom, de);
      savePrefs({ mine: S.prefs.mine.filter((_, j) => j !== i), ...(mismosColores(S.prefs.custom, de) ? { custom: null } : {}), ...(enUso ? { palette: 'bosque', mode: 'auto' } : {}) });
      closeSheet(); toast('Tema borrado'); VIEWS.apariencia();
    });
    $('#gf', ov).addEventListener('submit', (e) => {
      e.preventDefault();
      const nuevo = { name: $('#g-name', ov).value.trim() || (de ? de.name : 'Mi tema'), ...c };
      const mine = de ? S.prefs.mine.map((m, j) => (j === i ? nuevo : m)) : [...S.prefs.mine, nuevo];
      savePrefs({ mine, palette: 'propia', custom: c, mode: modoPara(c, S.prefs.mode) }); closeSheet(); toast(`«${nuevo.name}» quedó guardado`); VIEWS.apariencia();
    });
  });
}

/* Muestra de cada pantalla con datos inventados, en teléfono o en computador. */
const MINI = {
  resumen: () => `<div class="card"><small class="muted">Total en tus cuentas</small><div class="stat-value">$1.250.000</div></div><div class="card"><div class="kv"><span>Ingresos</span><b class="pv-in">$900.000</b></div><div class="kv"><span>Gastos</span><b class="pv-out">$320.000</b></div></div>`,
  movimientos: () => `<div class="card"><div class="kv"><span>Mercado</span><b class="pv-out">− $45.000</b></div><div class="kv"><span>Salario</span><b class="pv-in">+ $900.000</b></div><div class="kv"><span>Bus</span><b class="pv-out">− $8.000</b></div></div>`,
  ahorro: () => `<div class="card"><div class="kv"><span>Viaje</span><b>70%</b></div><div class="bar"><i style="width:70%"></i></div></div><div class="card"><div class="kv"><span>Moto</span><b>35%</b></div><div class="bar"><i style="width:35%"></i></div></div>`,
  ajustes: () => `<div class="card"><div class="kv"><span>Comida</span><b>85%</b></div><div class="bar warn"><i style="width:85%"></i></div><div class="actions" style="margin-top:10px"><span class="btn btn-primary">Guardar</span><span class="btn">Otro</span></div></div>`,
};
function montarMini(caja) {
  let tab = 'resumen', pc = false;
  const ver = () => {
    caja.innerHTML = `<div class="themeseg" role="group" aria-label="Tamaño de la muestra"><button type="button" data-mini-pc="0" aria-pressed="${!pc}">Teléfono</button><button type="button" data-mini-pc="1" aria-pressed="${pc}">Computador</button></div>
      <div class="mini ${pc ? 'pc' : ''}"><div class="mini-body"><b class="mini-t">${NAV.find((n) => n[0] === tab)[1]}</b>${MINI[tab]()}<span class="mini-fab" aria-hidden="true">+</span></div>
      <div class="mini-nav">${NAV.map(([id, n]) => `<button type="button" data-mini="${id}" class="${id === tab ? 'on' : ''}" aria-label="Ver ${n} en la muestra">${ICON[id]}<span>${n}</span></button>`).join('')}</div></div>`;
  };
  caja.addEventListener('click', (e) => {
    const t = e.target.closest('[data-mini]'), d = e.target.closest('[data-mini-pc]');
    if (t) tab = t.dataset.mini; else if (d) pc = d.dataset.miniPc === '1'; else return;
    ver();
  });
  ver();
}

function pinModal() {
  const tiene = hayPin();
  openSheet(tiene ? 'Cambiar el PIN' : 'Poner un PIN', `<form id="pf" novalidate>
    <p class="muted" style="margin-bottom:14px">Cuatro dígitos que te pedirá al abrir la app. Tu sesión no se cierra: es solo para que nadie más entre si coge tu teléfono desbloqueado.</p>
    <label class="field">PIN nuevo<input class="input pin-input" id="p1" type="password" inputmode="numeric" maxlength="4" autocomplete="off" required></label>
    <label class="field">Repítelo<input class="input pin-input" id="p2" type="password" inputmode="numeric" maxlength="4" autocomplete="off" required></label>
    <p class="form-error" id="p-err" role="alert"></p>
    <div class="actions">${tiene ? '<button type="button" class="btn btn-danger" id="p-del">Quitar el PIN</button>' : ''}<span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    $('#p1', ov).focus();
    const del = $('#p-del', ov);
    if (del) del.addEventListener('click', () => { quitarPin(); closeSheet(); toast('PIN quitado'); VIEWS.ajustes(); });
    $('#pf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const a = $('#p1', ov).value, b = $('#p2', ov).value;
      const err = (m) => { $('#p-err', ov).textContent = m; };
      if (!/^[0-9]{4}$/.test(a)) { err('El PIN son exactamente 4 números'); return; }
      if (a !== b) { err('Los dos PIN no coinciden'); return; }
      if (/^(\d)\1{3}$/.test(a) || a === '1234' || a === '0000') { err('Ese PIN es demasiado fácil de adivinar. Elige otro.'); return; }
      await guardarPin(a);
      store.set('pinfallos', '0');
      closeSheet(); toast('PIN guardado'); VIEWS.ajustes();
    });
  });
}

/* ════════════════ acceso ════════════════ */
const inviteFromHash = () => {
  const m = location.hash.match(/^#\/unirse\?(?:.*&)?code=([A-Za-z0-9-]+)/);
  return m ? m[1] : null;
};

/** mode: 'login' | 'setup' (primer usuario) | 'register' (con invitación). */
function authScreen(mode, ctx = {}) {
  closeSheet();
  const setup = mode === 'setup', reg = mode === 'register', login = mode === 'login';
  let lead = 'Ingresa con tu usuario y contraseña.';
  if (setup) lead = 'Serás el propietario: podrás invitar a otras personas y compartir cuentas con ellas. Elige un usuario y una contraseña de al menos 8 caracteres.';
  if (reg) lead = ctx.code
    ? `${ctx.inviter || 'Alguien'} te invitó a usar Nummus. Tus finanzas serán solo tuyas: únicamente se comparten las cuentas que tú aceptes compartir.`
    : 'Tus finanzas serán solo tuyas: únicamente se comparten las cuentas que tú aceptes compartir.';
  if (login && ctx.joinAccount) lead = `Inicia sesión para unirte a la cuenta «${ctx.joinAccount}» que ${ctx.inviter || 'alguien'} compartió contigo.`;
  $('#app').innerHTML = `<div class="auth"><form class="card auth-card" id="auth-form">
    <div class="brand"><span class="logo">${LOGO}</span><b>Nummus</b></div>
    <h1>${login ? 'Bienvenido de vuelta' : 'Crea tu usuario'}</h1>
    <p class="muted">${esc(lead)}</p>
    ${ctx.notice ? `<div class="alert" role="alert">${esc(ctx.notice)}</div>` : ''}
    ${login ? '' : '<label class="field">Tu nombre<input class="input" id="dn" maxlength="60" required autocomplete="name" placeholder="Ej: Ana"></label>'}
    ${login ? '' : '<label class="field">Correo electrónico (opcional)<input class="input" type="email" id="em" maxlength="120" autocomplete="email" placeholder="nombre@correo.com"><small>Sirve para recuperar tu acceso.</small></label>'}
    <label class="field">Usuario<input class="input" id="un" required maxlength="30" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username" ${login ? '' : 'placeholder="Ej: ana (sin espacios)"'}></label>
    <label class="field">Contraseña<input class="input" type="password" id="pw" required ${login ? '' : 'minlength="8"'} autocomplete="${login ? 'current-password' : 'new-password'}"></label>
    ${login ? '' : '<label class="field">Repite la contraseña<input class="input" type="password" id="pw2" required minlength="8" autocomplete="new-password"></label>'}
    <p class="form-error" id="auth-err" role="alert"></p>
    <button class="btn btn-primary block">${login ? 'Entrar' : 'Crear y entrar'}</button>
    ${login && !ctx.joinAccount && S.openReg ? '<button type="button" class="btn block" id="crear-usuario">Crear una cuenta nueva</button>' : ''}
    ${login && !ctx.joinAccount ? '<button type="button" class="btn btn-ghost block" id="tengo-codigo">Tengo un código</button>' : ''}
  </form></div>`;
  const tc = $('#tengo-codigo');
  if (tc) tc.addEventListener('click', codeScreen);
  const cu = $('#crear-usuario');
  if (cu) cu.addEventListener('click', () => authScreen('register', {}));
  $(login ? '#un' : '#dn').focus();
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#auth-err');
    err.textContent = '';
    const pw = $('#pw').value;
    const username = $('#un').value.trim().toLowerCase();
    if (!login && pw !== $('#pw2').value) { err.textContent = 'Las contraseñas no coinciden'; return; }
    const btn = $('#auth-form .btn-primary');
    btn.disabled = true;
    try {
      if (login) sessionToken.set((await api('/auth/login', { method: 'POST', body: { username, password: pw } }) || {}).token);
      else if (setup) sessionToken.set((await api('/auth/setup', { method: 'POST', body: { username, display_name: $('#dn').value.trim(), password: pw, email: $('#em').value.trim() } }) || {}).token);
      else {
        sessionToken.set((await api('/auth/register', { method: 'POST', body: { code: ctx.code || '', username, display_name: $('#dn').value.trim(), password: pw, email: $('#em').value.trim() } }) || {}).token);
        history.replaceState(null, '', '#/resumen'); // el código ya se usó
      }
      await boot();
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
}

/* Para quien fue invitado y abre la app directamente: el código del enlace no llega,
   así que aquí se puede escribir a mano. */
function codeScreen() {
  closeSheet();
  $('#app').innerHTML = `<div class="auth"><form class="card auth-card" id="code-form">
    <div class="brand"><span class="logo">${LOGO}</span><b>Nummus</b></div>
    <h1>Tengo un código</h1>
    <p class="muted">Escribe el código de invitación que te pasaron. Sirve tanto para crear tu usuario como para unirte a una cuenta compartida.</p>
    <label class="field">Código<input class="input" id="inv-code" required autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Pégalo aquí"></label>
    <p class="form-error" id="code-err" role="alert"></p>
    <button class="btn btn-primary block">Continuar</button>
    <button type="button" class="btn btn-ghost block" id="code-back">Volver</button>
  </form></div>`;
  $('#inv-code').focus();
  $('#code-back').addEventListener('click', () => authScreen('login'));
  $('#inv-code').placeholder = 'Pégalo aquí';
  $('#code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    // Acepta también que peguen el enlace completo en vez del código suelto.
    const bruto = $('#inv-code').value.trim();
    const code = (bruto.match(/code=([A-Za-z0-9-]+)/) || [null, bruto])[1];
    if (!code) { $('#code-err').textContent = 'Escribe el código'; return; }
    history.replaceState(null, '', '#/unirse?code=' + encodeURIComponent(code));
    boot();   // boot ya sabe qué hacer con el código, y avisa si no sirve
  });
}

async function boot() {
  const st = await api('/auth/state');
  S.openReg = !!st.open_registration;
  if (!st.configured) return authScreen('setup');
  if (!st.authenticated) {
    const code = inviteFromHash();
    if (code) {
      try {
        const chk = await api('/invites/check?code=' + encodeURIComponent(code));
        if (chk.kind === 'user') return authScreen('register', { code, inviter: chk.inviter });
        return authScreen('login', { joinAccount: chk.account_name, inviter: chk.inviter });
      } catch (e) { return authScreen('login', { notice: e.message }); }
    }
    return authScreen('login');
  }
  S.me = st.user;
  if (store.get('prefs.pend') === String(S.me.id)) enviarPrefs(); else applyPrefs(S.me.prefs);
  if (hayPin() && !desbloqueado) { pantallaPin(); return; }
  await loadMeta();
  shell();
  route();
  window.nummusAbrir();
  flushPending(true);
  setTimeout(guardarParaDespues, 2500);
}

/* Entrada rápida: el botón de la pantalla de inicio (o mantener el dedo en el icono) pide abrir
   directo «Anotar». En el APK lo dice NummusNativo (MainActivity.java); en la web, ?anotar=gasto. */
const PEDIDO_URL = (() => {
  try {
    const q = new URLSearchParams(location.search), a = q.get('anotar');
    if (!a) return '';
    q.delete('anotar');
    history.replaceState(null, '', location.pathname + (String(q) ? '?' + q : '') + location.hash);
    return a;
  } catch { return ''; }
})();
let pedidoUrl = PEDIDO_URL;
const puedeBoton = () => { try { return !!(window.NummusNativo && NummusNativo.puedeBoton()); } catch { return false; } };
window.nummusAbrir = () => {
  if (!$('#view')) return;                       // falta entrar o poner el PIN: el pedido queda esperando
  let que = pedidoUrl;
  pedidoUrl = '';
  try { if (window.NummusNativo) que = NummusNativo.pedido() || que; } catch { /* fuera del APK */ }
  if ($('#txf')) return;                         // ya estabas anotando algo: no se borra
  if (que === 'gasto' || que === 'ingreso') txnModal(null, { kind: que });
};

/** Con conexión, deja guardadas las pantallas principales aunque no las hayas abierto. */
async function guardarParaDespues() {
  if (!window.OFF || OFF.isOffline()) return;
  const mes = curMonth();
  const movs = new URLSearchParams({ limit: 100, offset: 0, scope: scopeNow(), month: mes });
  for (const p of [`/summary?month=${mes}&scope=${scopeNow()}`, '/transactions?' + movs, '/savings', '/budgets?month=' + mes]) {
    try { await api(p); } catch { return; }
  }
}
async function loadMeta() {
  [S.accounts, S.cats, S.shortcuts] = await Promise.all([api('/accounts'), api('/categories'), api('/shortcuts').catch(() => [])]);
}

function renderNavUser() {
  const el = $('#nav-user');
  if (!el || !S.me) return;
  el.innerHTML = `<span class="avatar" aria-hidden="true">${esc((S.me.display_name || '?').trim().charAt(0).toUpperCase())}</span><span class="who"><b>${esc(S.me.display_name)}</b><small>@${esc(S.me.username)}</small></span>`;
}

function shell() {
  $('#app').innerHTML = `<div class="shell">
    <nav class="nav" aria-label="Principal">
      <div class="brand"><span class="logo">${LOGO}</span><span>Nummus</span></div>
      ${NAV.map(([id, label]) => `<a href="#/${id}" data-nav="${id}">${ICON[id]}<span>${label}</span></a>`).join('')}
      <div class="nav-user only-desktop" id="nav-user"></div>
    </nav>
    <main class="main"><div id="view"></div></main>
    <button class="fab" id="fab" aria-label="Anotar un gasto o ingreso">+</button>
  </div>`;
  $('#fab').addEventListener('click', () => txnModal());
  renderNavUser();
}

/* ════════════════ router ════════════════ */
const VIEWS = {};
async function route() {
  if (!$('#view')) return;
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const name = Object.hasOwn(VIEWS, path) ? path : 'resumen';
  const params = new URLSearchParams(qs || '');
  S.charts.forEach((c) => c.destroy());
  S.charts = [];
  if (name !== 'movimientos') S.sel = null;
  destroyLots();
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === (NAV_PARENT[name] || name)));
  const fab = $('#fab'); if (fab) fab.hidden = !['resumen', 'movimientos'].includes(name);
  try {
    await VIEWS[name](params);
  } catch (e) {
    if (!$('#view')) return;
    $('#view').innerHTML = `<div class="card"><h3>No pude cargar esta sección</h3><p class="muted" style="margin:6px 0 12px">${esc(e.message)}</p><button class="btn" id="retry">Reintentar</button></div>`;
    $('#retry').onclick = async () => { if (window.OFF && OFF.isOffline()) await buscarServidor(); route(); };
  }
}
window.addEventListener('hashchange', route);
if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { pintar(S.prefs); if ($('#view')) route(); });

function pageHead(title, { month = false, scope = false } = {}) {
  const sc = scope && hasShared() ? `<div class="seg scope" role="group" aria-label="Qué cuentas ver"><button type="button" data-scope="private" class="${scopeNow() === 'private' ? 'on' : ''}">Mis cuentas</button><button type="button" data-scope="shared" class="${scopeNow() === 'shared' ? 'on' : ''}">Compartidas</button></div>` : '';
  return `<div class="page-head"><h1>${esc(title)}</h1><div class="tools">${sc}
    ${month ? `<div class="monthbar"><button class="icon-btn" data-m="-1" aria-label="Mes anterior">‹</button><button class="month-label" id="mlabel" title="Ir al mes actual">${monthLabel(S.month)}</button><button class="icon-btn" data-m="1" aria-label="Mes siguiente">›</button></div>` : ''}
    <button class="btn btn-primary only-desktop" data-add>+ Anotar</button></div></div>`;
}
function bindHead(onMonth, onScope) {
  $$('[data-scope]').forEach((b) => b.addEventListener('click', () => {
    if (S.scope === b.dataset.scope) return;
    S.scope = b.dataset.scope; store.set('scope', S.scope);
    (onScope || onMonth)();
  }));
  $$('[data-m]').forEach((b) => b.addEventListener('click', () => { S.month = shiftMonth(S.month, +b.dataset.m); onMonth(); }));
  const ml = $('#mlabel');
  if (ml) ml.addEventListener('click', () => { S.month = curMonth(); onMonth(); });
  const add = $('[data-add]');
  if (add) add.addEventListener('click', () => txnModal());
}
const refresh = () => route();

/* Botón «atrás» del celular. Lo llama el APK (app-android/native/MainActivity.java):
   primero cierra lo que esté abierto, luego vuelve a Inicio, y en Inicio contesta «salir»
   para que el teléfono pida tocar otra vez antes de cerrar la app. */
window.nummusAtras = () => {
  if ($('#ov')) { closeSheet(); return 'listo'; }
  if (!$('#view')) return 'salir';               // pantalla de entrar o del PIN
  if (S.sel) { S.sel = null; loadMovs(true); return 'listo'; }
  const aqui = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (aqui && aqui !== 'resumen') { location.hash = '#/resumen'; window.scrollTo(0, 0); return 'listo'; }
  return 'salir';
};

/* ════════════════ gráficas ════════════════ */
const cssv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function chartDefaults() {
  if (!window.Chart) return false;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = cssv('--muted');
  Chart.defaults.borderColor = cssv('--line');
  return true;
}

/* ════════════════ RESUMEN ════════════════ */
function deltaText(cur, prev) {
  if (!prev) return '';
  const p = ((cur - prev) / prev) * 100;
  if (!isFinite(p)) return '';
  const arrow = p > 0.5 ? '▲' : p < -0.5 ? '▼' : '•';
  return `<span class="delta">${arrow} ${Math.abs(p).toFixed(0)}% vs. mes anterior</span>`;
}

VIEWS.resumen = async function () {
  const tok = ++S.tok;
  const v = $('#view');
  const scope = scopeNow();
  v.innerHTML = pageHead('Inicio', { month: true, scope: true }) + '<div class="loading">Cargando…</div>';
  bindHead(VIEWS.resumen);
  const d = await api(`/summary?month=${S.month}&scope=${scope}`);
  if (tok !== S.tok) return;
  const empty = d.income === 0 && d.expense === 0;
  const totalExp = d.expense_by_category.reduce((a, c) => a + c.total, 0);
  /* Saldo real de las cuentas del ámbito que se está viendo (no depende del mes elegido).
     Los préstamos y deudas van aparte: no son plata disponible. */
  const cuentas = d.accounts.filter((a) => !esDeuda(a));
  const deudas = d.accounts.filter(esDeuda);
  const sum = (f) => cuentas.filter(f).reduce((t, a) => t + a.balance, 0);
  const totalBal = sum(() => true), aFavor = sum((a) => a.balance > 0), deuda = -sum((a) => a.balance < 0);
  const totalDebo = deudas.reduce((t, a) => t + Math.min(a.balance, 0), 0);
  const catLink = (c) => `#/movimientos?cat=${c.id ?? 'none'}&month=${d.month}&kind=gasto`;
  const shared = scope === 'shared';
  const sharedNote = shared ? `<div class="banner info" role="note"><span>Estás viendo solo las cuentas compartidas. Tus cuentas privadas no aparecen aquí.</span></div>` : '';

  const statCard = (label, value, extra = '', cls = '') =>
    `<div class="card stat"><div class="stat-label">${label}</div><div class="stat-value ${cls}">${value}</div>${extra}</div>`;

  const banner = d.uncategorized > 0
    ? `<a class="banner" href="#/movimientos?cat=none&month=${d.month}"><span>${d.uncategorized} movimiento${d.uncategorized > 1 ? 's' : ''} sin categoría</span><span>Ponerles categoría →</span></a>` : '';

  /* Primeros pasos: una guía corta de tres pasos para quien llega por primera vez. */
  const onlyDefault = S.accounts.length <= 1;
  const welcome = `<div class="card welcome span-12"><h2>¡Bienvenido${S.me ? ', ' + esc(S.me.display_name.split(' ')[0]) : ''}!</h2>
    <p class="muted">Aquí ves en qué se va tu plata. Para empezar, solo hacen falta tres pasos:</p>
    <ol class="steps">
      <li><span class="n">1</span><div><b>Crea tus cuentas</b><small>De dónde sale tu plata: Efectivo, Nequi, Daviplata, tu banco…</small></div><button class="btn ${onlyDefault ? 'btn-primary' : ''}" data-step="acc">${onlyDefault ? 'Crear' : 'Revisar'}</button></li>
      <li><span class="n">2</span><div><b>Anota tu primer gasto</b><small>Monto, qué fue y con qué pagaste. Toma 10 segundos.</small></div><button class="btn ${onlyDefault ? '' : 'btn-primary'}" data-add>Anotar</button></li>
      <li><span class="n">3</span><div><b>O trae tu extracto del banco</b><small>Subes el archivo y la app anota todo por ti.</small></div><a class="btn" href="#/importar">Importar</a></li>
    </ol></div>`;

  const donut = totalExp > 0 ? `<div class="card span-7"><h3>¿En qué se va la plata?</h3>
    <div class="donut-wrap"><div class="donut"><canvas id="c-donut" role="img" aria-label="Gastos por categoría"></canvas>
      <div class="donut-center"><small>Gastos</small><b>${money(totalExp)}</b></div></div>
      <div class="legend">${d.expense_by_category.slice(0, 8).map((c) => `<a class="legend-row" href="${catLink(c)}"><i class="dot" style="background:${esc(safeColor(c.color))}"></i><span class="lname">${esc(c.name)}</span><span class="lpct">${(100 * c.total / totalExp).toFixed(0)}%</span><span class="num">${money(c.total)}</span></a>`).join('')}</div>
    </div></div>` : '';

  const budgets = shared || !d.budgets.length ? '' : `<div class="card span-5"><div class="card-title-row"><h3>Topes del mes</h3><a href="#/presupuestos">Cambiar</a></div>
    ${d.budgets.slice(0, 5).map((b) => {
      const cls = b.pct > 100 ? 'over' : b.pct >= 80 ? 'warn' : '';
      const left = b.budget - b.spent;
      return `<div class="budget-item"><div class="top"><span>${esc(b.name)}</span><span class="num">${money(b.spent)} <span class="muted">/ ${money(b.budget)}</span></span></div>
        <div class="bar ${cls}" role="progressbar" aria-valuenow="${Math.min(b.pct, 100)}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(b.name)}"><i style="width:${Math.min(b.pct, 100)}%"></i></div>
        <small class="${left < 0 ? 'over' : ''}">${left < 0 ? `Te pasaste por ${money(-left)}` : `Te quedan ${money(left)}`}</small></div>`;
    }).join('')}</div>`;

  const accounts = `<div class="card span-5 flush"><div style="padding:18px 18px 4px"><h3 class="card-title">${shared ? 'Lo que hay en las cuentas compartidas' : 'Lo que tienes en cada cuenta'}</h3></div>
    ${cuentas.map((a) => `<div class="row" style="cursor:default">${accBubble(a)}<span class="row-main"><span class="row-title">${esc(a.name)}</span><span class="row-sub">${esc(accSub(a, false))}</span></span><span class="amt ${a.balance < 0 ? '' : 'pos'}">${a.balance < 0 ? '−' : ''}${money(Math.abs(a.balance))}</span></div>`).join('')}
    ${cuentas.length > 1 ? `<div class="total-row"><span><b>Total</b>${deuda ? `<small>A favor ${money(aFavor)} · Deudas ${money(deuda)}</small>` : ''}${!shared && hasShared() ? '<small>Sin contar las cuentas compartidas</small>' : ''}</span>
      <b class="amt ${totalBal < 0 ? '' : 'pos'}">${totalBal < 0 ? '−' : ''}${money(Math.abs(totalBal))}</b></div>` : ''}
    ${d.saved_apart > 0 ? `<a class="row saved-row" href="#/ahorro"><span class="ico acc">${IC.svg('coins')}</span><span class="row-main"><span class="row-title">Apartado en ahorro</span><span class="row-sub">Ya está descontado de tus cuentas</span></span><span class="amt">${money(d.saved_apart)}</span></a>` : ''}</div>`;

  /* Apartado de deudas: cuánto falta por pagar y un botón para abonar desde otra cuenta. */
  const cardDeudas = deudas.length ? `<div class="card span-5 flush deudas-card">
    <div class="acc-total">
      <h3 class="card-title">Lo que debes</h3>
      <div class="stat-value neg">${money(Math.abs(totalDebo))}</div>
      <small class="muted">${deudas.length === 1 ? 'Un préstamo pendiente' : `${deudas.length} préstamos pendientes`} · no se descuenta de lo que tienes</small>
    </div>
    ${deudas.map((a) => `<div class="row deuda-row" style="cursor:default">${accBubble(a)}
      <span class="row-main"><span class="row-title">${esc(a.name)}</span>
        <span class="row-sub">${a.balance < 0 ? 'Te falta por pagar' : a.balance > 0 ? 'Pagaste de más' : 'Saldada'}</span></span>
      <span class="deuda-end"><span class="amt ${a.balance < 0 ? 'neg' : 'pos'}">${money(Math.abs(a.balance))}</span>
        ${a.balance < 0 ? `<button class="btn" data-pagar="${a.id}">Pagar</button>` : ''}</span></div>`).join('')}</div>` : '';

  const more = !empty ? `<details class="card fold span-12" id="more-charts"><summary><h3>Ver más detalle</h3></summary>
      <div style="padding:0 16px 16px"><h4 class="sub">Ingresos y gastos de los últimos 6 meses</h4><div class="chart-box"><canvas id="c-trend" role="img" aria-label="Ingresos y gastos por mes"></canvas></div>
      ${d.top_expenses.length ? `<h4 class="sub" style="margin-top:18px">Tus mayores gastos del mes</h4>${d.top_expenses.map((t) => `<div class="row" style="cursor:default;padding-left:0;padding-right:0"><i class="dot" style="background:${esc(safeColor(t.color))}"></i><span class="row-main"><span class="row-title">${esc(t.description || '(sin descripción)')}</span><span class="row-sub">${esc(t.category)} · ${t.date.slice(8)}/${t.date.slice(5, 7)}</span></span><span class="amt">−${money(t.amount)}</span></div>`).join('')}` : ''}</div></details>` : '';

  const net = d.net;
  const freq = (d.expense_by_category.filter((c) => c.id != null).map((c) => catById(c.id)).filter(Boolean).concat(S.cats.filter((c) => c.kind === 'gasto'))).filter((c, i, a) => a.indexOf(c) === i).slice(0, 5);
  const quick = `<div class="quick"><div class="quick-big"><button type="button" class="qbtn out" data-q="gasto"><span class="ico big">${IC.svg('down')}</span><b>Anotar gasto</b></button><button type="button" class="qbtn in" data-q="ingreso"><span class="ico big">${IC.svg('up')}</span><b>Anotar ingreso</b></button></div>
    ${S.accounts.filter((a) => !a.archived).length >= 2 ? '<button type="button" class="qtransfer" id="q-tr">' + IC.svg('swap') + '<span>Transferir entre mis cuentas</span></button>' : ''}
    ${S.shortcuts.length ? `<div class="quick-cats shortcuts" aria-label="Atajos">${S.shortcuts.map((x) => `<button type="button" class="qcat sc" data-sc="${x.id}">${catBubble({ name: x.category_name, color: x.category_color, icon: x.category_icon, kind: 'gasto' })}<span>${esc(x.label)}<b>${money(x.amount)}</b></span></button>`).join('')}</div>` : ''}
    <div class="quick-cats" aria-label="Gastos frecuentes">${freq.map((c) => `<button type="button" class="qcat" data-qc="${c.id}">${catBubble(c)}<span>${esc(c.name)}</span></button>`).join('')}</div></div>`;
  const firstRun = empty && S.accounts.length <= 1 && !shared;
  v.innerHTML = pageHead('Inicio', { month: true, scope: true }) + sharedNote + banner + (firstRun || shared ? '' : quick) + (firstRun ? '' : `
    <div class="stats three">
      ${statCard('Entró', money(d.income), '', 'pos')}
      ${statCard('Salió', money(d.expense))}
      ${statCard('Te queda hoy', `${totalBal < 0 ? '−' : ''}${money(Math.abs(totalBal))}`,
        `<span class="delta">${esc(shared ? 'En las cuentas compartidas' : 'En total en tus cuentas')}${empty ? '' : net >= 0 ? ` · este mes te sobraron ${money(net)}` : ` · este mes gastaste ${money(-net)} de más`}</span>`,
        totalBal < 0 ? '' : 'pos')}
    </div>`) + `
    <div class="dash">${empty ? welcome : donut + budgets}${cuentas.length && !empty ? accounts : ''}${cardDeudas}${more}</div>`;
  bindHead(VIEWS.resumen);
  $$('[data-add]', v).forEach((b) => b.addEventListener('click', () => txnModal()));
  $$('[data-q]', v).forEach((b) => b.addEventListener('click', () => txnModal(null, { kind: b.dataset.q })));
  $$('[data-qc]', v).forEach((b) => b.addEventListener('click', () => txnModal(null, { kind: 'gasto', category_id: +b.dataset.qc })));
  const qtr = $('#q-tr', v); if (qtr) qtr.addEventListener('click', () => transferModal());
  $$('[data-pagar]', v).forEach((b) => b.addEventListener('click', () => transferModal(null, { to: +b.dataset.pagar })));
  $$('[data-sc]', v).forEach((b) => b.addEventListener('click', () => useShortcut(+b.dataset.sc, b)));
  const stepAcc = $('[data-step="acc"]', v);
  if (stepAcc) stepAcc.addEventListener('click', () => accountModal());

  if (!chartDefaults()) return;
  const surface = cssv('--surface');
  if ($('#c-donut')) {
    S.charts.push(new Chart($('#c-donut'), {
      type: 'doughnut',
      data: { labels: d.expense_by_category.map((c) => c.name), datasets: [{ data: d.expense_by_category.map((c) => c.total), backgroundColor: d.expense_by_category.map((c) => safeColor(c.color)), borderColor: surface, borderWidth: 2 }] },
      options: { cutout: '68%', maintainAspectRatio: true, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.label}: ${money(c.parsed)}` } } } },
    }));
  }
  const fold = $('#more-charts');
  if (fold) {
    let drawn = false;
    const draw = () => {
      if (drawn || !fold.open || !$('#c-trend')) return;
      drawn = true;
      S.charts.push(new Chart($('#c-trend'), {
        type: 'bar',
        data: {
          labels: d.trend.map((t) => MONTHS[+t.month.slice(5) - 1].slice(0, 3)),
          datasets: [
            { label: 'Entró', data: d.trend.map((t) => t.income), backgroundColor: cssv('--income'), borderRadius: 5, maxBarThickness: 26 },
            { label: 'Salió', data: d.trend.map((t) => t.expense), backgroundColor: cssv('--expense'), borderRadius: 5, maxBarThickness: 26 },
          ],
        },
        options: {
          maintainAspectRatio: false,
          scales: { y: { beginAtZero: true, ticks: { callback: (x) => compact(x) }, grid: { color: cssv('--line') } }, x: { grid: { display: false } } },
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 3 } }, tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${money(c.parsed.y)}` } } },
        },
      }));
    };
    fold.addEventListener('toggle', draw);
  }
};

/* Un toque y queda anotado; el aviso deja deshacerlo. */
async function useShortcut(id, btn) {
  const x = S.shortcuts.find((s) => s.id === id);
  if (!x) return;
  if (btn) btn.disabled = true;
  try {
    const r = await api('/transactions', {
      method: 'POST',
      body: { date: today(), amount: -Math.abs(x.amount), description: x.label, note: '',
              account_id: x.account_id, category_id: x.category_id },
    });
    toast(`Anotado: ${x.label} ${money(x.amount)}`, false, {
      label: 'Deshacer',
      fn: async () => {
        try { await api('/transactions/' + r.id, { method: 'DELETE' }); toast('Deshecho'); refresh(); } catch (e) { toast(e.message, true); }
      },
    });
    refresh();
  } catch (e) { toast(e.message, true); if (btn) btn.disabled = false; }
}

/* ════════════════ MOVIMIENTOS ════════════════ */
VIEWS.movimientos = async function (params) {
  const tok = ++S.tok;
  if (['cat', 'month', 'kind', 'all', 'q', 'import'].some((k) => params.has(k))) {
    S.f = { q: params.get('q') || '', account: '', cat: params.get('cat') || '', kind: params.get('kind') || '', all: params.get('all') === '1', import: params.get('import') || '' };
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(params.get('month') || '')) S.month = params.get('month');
    history.replaceState(null, '', '#/movimientos');
  }
  const f = S.f;
  const v = $('#view');
  const catOpts = `<option value="">Todas las categorías</option><option value="none" ${f.cat === 'none' ? 'selected' : ''}>Sin categoría</option>` +
    ['gasto', 'ingreso', 'transferencia'].map((k) => `<optgroup label="${{ gasto: 'Gastos', ingreso: 'Ingresos', transferencia: 'Transferencias' }[k]}">${S.cats.filter((c) => c.kind === k).map((c) => `<option value="${c.id}" ${String(c.id) === String(f.cat) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
  const scope = scopeNow();
  if (f.account && !S.accounts.some((a) => String(a.id) === String(f.account) && !!a.shared === (scope === 'shared'))) f.account = '';
  v.innerHTML = pageHead('Movimientos', { month: !f.all, scope: true }) + `
    <div class="card filters-wrap">
      <div class="search-row"><input class="input" id="f-q" type="search" placeholder="Buscar por descripción…" value="${esc(f.q)}" aria-label="Buscar"><a class="btn" href="#/importar">Importar extracto</a></div>
      <details class="more-filters" ${f.account || f.cat || f.kind || f.all ? 'open' : ''}><summary>Filtrar por cuenta, categoría o tipo</summary><div class="filters">
      <select class="select" id="f-acc" aria-label="Cuenta"><option value="">Todas las cuentas</option>${S.accounts.filter((a) => !!a.shared === (scope === 'shared')).map((a) => `<option value="${a.id}" ${String(a.id) === String(f.account) ? 'selected' : ''}>${esc(accLabel(a))}</option>`).join('')}</select>
      <select class="select" id="f-cat" aria-label="Categoría">${catOpts}</select>
      <select class="select" id="f-kind" aria-label="Tipo">${[['', 'Ingresos y gastos'], ['gasto', 'Solo gastos'], ['ingreso', 'Solo ingresos'], ['transferencia', 'Transferencias']].map(([k, l]) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" id="f-all" ${f.all ? 'checked' : ''}> Todos los meses</label>
    </div></details></div>
    <div class="strip" id="strip"></div>
    <div class="card list" id="list"><div class="loading">Cargando…</div></div>
    <div class="actions" style="justify-content:center"><button class="btn" id="more" hidden>Cargar más</button></div>
    <div id="selbar"></div>`;
  bindHead(() => { $('#mlabel').textContent = monthLabel(S.month); loadMovs(true); }, () => { S.f.account = ''; VIEWS.movimientos(new URLSearchParams()); });

  let t;
  $('#f-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); loadMovs(true); }, 250); });
  $('#f-acc').addEventListener('change', (e) => { f.account = e.target.value; loadMovs(true); });
  $('#f-cat').addEventListener('change', (e) => { f.cat = e.target.value; loadMovs(true); });
  $('#f-kind').addEventListener('change', (e) => { f.kind = e.target.value; loadMovs(true); });
  $('#f-all').addEventListener('change', (e) => { f.all = e.target.checked; VIEWS.movimientos(new URLSearchParams()); });
  $('#more').addEventListener('click', () => loadMovs(false));
  $('#list').addEventListener('click', (e) => {
    const row = e.target.closest('.row[data-id]');
    if (!row) return;
    const it = S.items.find((x) => x.id === +row.dataset.id);
    if (!it) return;
    if (it.pending) { toast('Este movimiento todavía no se ha enviado al servidor', true); return; }
    if (S.sel) {  // modo selección: tocar marca y desmarca
      if (S.sel.has(it.id)) S.sel.delete(it.id); else S.sel.add(it.id);
      row.classList.toggle('picked', S.sel.has(it.id));
      row.setAttribute('aria-pressed', String(S.sel.has(it.id)));
      renderSelBar();
      return;
    }
    if (it.transfer_id) api('/transfers/' + it.transfer_id).then(transferModal).catch((ex) => toast(ex.message, true));
    else if (it.goal_id) savingTxModal(it);
    else txnModal(it);
  });
  S.mtok = tok;
  await loadMovs(true);
};

async function loadMovs(reset) {
  const my = ++S.mreq;
  if (reset) S.items = [];
  const f = S.f;
  const p = new URLSearchParams({ limit: 100, offset: S.items.length, scope: scopeNow() });
  if (!f.all) p.set('month', S.month);
  if (f.q) p.set('q', f.q);
  if (f.account) p.set('account_id', f.account);
  if (f.import) p.set('import_id', f.import);
  if (f.cat) p.set('category_id', f.cat);
  if (f.kind) p.set('kind', f.kind);
  let d;
  try { d = await api('/transactions?' + p); } catch (e) { if ($('#list')) $('#list').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (my !== S.mreq || !$('#list')) return;
  S.items.push(...d.items);
  S.total = d.total;
  $('#strip').innerHTML = `<span>Entró <b>${money(d.income)}</b></span><span>Salió <b>${money(d.expense)}</b></span>` +
    (f.import ? '<span class="chip">de un extracto</span>' : '') +
    (f.q || f.account || f.cat || f.kind || f.import ? '<button class="btn btn-ghost" id="clear" style="min-height:28px;padding:0 8px">Limpiar filtros</button>' : '') +
    (S.items.length ? `<button class="btn btn-ghost" id="selmode" style="min-height:28px;padding:0 8px">${S.sel ? 'Cancelar' : 'Seleccionar'}</button>` : '');
  const sm = $('#selmode');
  if (sm) sm.addEventListener('click', () => { S.sel = S.sel ? null : new Set(); loadMovs(true); });
  const clear = $('#clear');
  if (clear) clear.addEventListener('click', () => { S.f = { q: '', account: '', cat: '', kind: '', all: S.f.all, import: '' }; VIEWS.movimientos(new URLSearchParams()); });
  const list = $('#list');
  if (!S.items.length) {
    const filtered = f.q || f.account || f.cat || f.kind;
    list.innerHTML = `<div class="empty"><h3>${filtered ? 'No encontré nada' : 'Aún no hay movimientos'}</h3><p>${filtered ? 'Prueba quitando los filtros.' : `No hay movimientos en ${f.all ? 'ningún mes' : monthLabel(S.month)}. Toca el botón + para anotar el primero, o importa tu extracto.`}</p></div>`;
  } else {
    let last = '';
    list.innerHTML = S.items.map((t) => {
      const head = t.date !== last ? `<div class="day">${esc(dayLabel(t.date))}</div>` : '';
      last = t.date;
      const picked = S.sel && S.sel.has(t.id);
      return head + `<button class="row ${S.sel ? 'selectable' : ''} ${picked ? 'picked' : ''}" data-id="${t.id}" ${S.sel ? `aria-pressed="${!!picked}"` : ''}>
        ${S.sel ? '<span class="selbox" aria-hidden="true"></span>' : ''}
        ${t.category_id ? catBubble({ name: t.category_name, color: t.category_color, kind: t.amount > 0 ? 'ingreso' : 'gasto' }) : `<span class="ico none">${IC.svg('tag')}</span>`}
        <span class="row-main"><span class="row-title">${esc(t.description || '(sin descripción)')}${t.pending ? ' <em class="tag warn">por enviar</em>' : ''}</span>
        <span class="row-sub ${t.category_id ? '' : 'unc'}">${esc(t.category_name || 'Sin categoría')} · ${esc(t.account_name)}${t.shared && t.created_by_name ? ' · por ' + esc(t.created_by_name) : ''}${t.transfer_id ? ' · transferencia' : t.goal_id ? ' · ahorro' : t.source === 'import' ? ' · importado' : ''}</span></span>
        <span class="amt ${t.amount > 0 ? 'pos' : ''}">${signedMoney(t.amount)}</span></button>`;
    }).join('');
  }
  $('#more').hidden = S.items.length >= S.total;
  renderSelBar();
}
S.mreq = 0;

/* Barra inferior del modo selección. */
function renderSelBar() {
  const bar = $('#selbar');
  if (!bar) return;
  if (!S.sel) { bar.innerHTML = ''; return; }
  const n = S.sel.size;
  const visibles = S.items.length;
  const todas = n >= visibles && visibles > 0;
  bar.innerHTML = `<div class="sticky-bar">
    <button type="button" class="btn btn-ghost" id="sel-all">${todas ? 'Quitar todas' : `Marcar las ${visibles} que ves`}</button>
    <span class="grow"></span>
    <button type="button" class="btn btn-primary" id="sel-cat" ${n ? '' : 'disabled'}>${n ? `Categorizar ${n}` : 'Categorizar'}</button>
    <button type="button" class="btn btn-danger" id="sel-del" ${n ? '' : 'disabled'}>${n ? `Eliminar ${n}` : 'Eliminar'}</button></div>`;
  $('#sel-cat').addEventListener('click', () => bulkCatModal([...S.sel]));
  $('#sel-all').addEventListener('click', () => {
    S.sel = new Set(todas ? [] : S.items.map((x) => x.id));
    loadMovs(true);
  });
  $('#sel-del').addEventListener('click', async () => {
    const ids = [...S.sel];
    if (!ids.length) return;
    if (!confirm(`¿Eliminar ${ids.length} movimiento${ids.length === 1 ? '' : 's'}? No se puede deshacer.`)) return;
    try {
      const r = await api('/transactions/delete', { method: 'POST', body: { ids } });
      S.sel = null;
      toast(`${r.deleted} movimiento${r.deleted === 1 ? '' : 's'} eliminado${r.deleted === 1 ? '' : 's'}`);
      refresh();
    } catch (e) { toast(e.message, true); }
  });
}

/* Palabra en común de varias descripciones, para ofrecer una regla al categorizar en bloque. */
function commonPattern(descs) {
  if (descs.length < 2) return descs.length ? suggestPattern(descs[0]) : '';
  const words = (d) => new Set(suggestPattern(d).split(' ').filter(Boolean));
  let inter = words(descs[0]);
  for (const d of descs.slice(1)) {
    const w = words(d);
    inter = new Set([...inter].filter((x) => w.has(x)));
    if (!inter.size) return '';
  }
  return [...inter].join(' ');
}

function bulkCatModal(ids) {
  const items = S.items.filter((t) => ids.includes(t.id));
  const kind = items.every((t) => t.amount > 0) ? 'ingreso' : 'gasto';
  const pat = commonPattern(items.map((t) => t.description || ''));
  openSheet(`Categorizar ${ids.length} movimiento${ids.length === 1 ? '' : 's'}`, `<form id="bcf" novalidate>
    <p class="muted" style="margin-bottom:12px">Se le pone la misma categoría a los ${ids.length} que marcaste.</p>
    <div class="field"><span class="lbl">Categoría</span><input type="hidden" id="bc-cat" value="">
      <div class="pickgrid" id="bc-grid" role="group" aria-label="Categoría">${catGridInner(kind, '')}</div></div>
    ${pat ? `<div class="rule-box"><label class="check"><input type="checkbox" id="bc-rule"> Usar esta categoría siempre que la descripción diga:</label><input class="input" id="bc-pat" maxlength="100" value="${esc(pat)}"></div>` : ''}
    <p class="form-error" id="bc-err" role="alert"></p>
    <div class="actions"><button type="button" class="btn" id="bc-none">Dejar sin categoría</button><span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    const cat = $('#bc-cat', ov);
    $('#bc-grid', ov).addEventListener('click', (e) => {
      const b = e.target.closest('.pick'); if (!b) return;
      cat.value = b.dataset.id;
      $$('.pick', $('#bc-grid', ov)).forEach((x) => { const on = x.dataset.id === cat.value; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    });
    const save = async (categoryId) => {
      const btns = $$('button', ov); btns.forEach((b) => { b.disabled = true; });
      try {
        const r = await api('/transactions/categorize', { method: 'POST', body: { ids, category_id: categoryId } });
        let msg = `${r.updated} movimiento${r.updated === 1 ? '' : 's'} categorizado${r.updated === 1 ? '' : 's'}`;
        const p = pat && $('#bc-pat', ov) ? $('#bc-pat', ov).value.trim() : '';
        if (categoryId && $('#bc-rule', ov) && $('#bc-rule', ov).checked && p.length >= 2) {
          const rr = await api('/rules', { method: 'POST', body: { pattern: p, category_id: categoryId, apply_existing: true } });
          msg += ` · regla creada (${rr.updated} en total)`;
        }
        S.sel = null;
        closeSheet(); toast(msg); refresh();
      } catch (ex) { btns.forEach((b) => { b.disabled = false; }); $('#bc-err', ov).textContent = ex.message; }
    };
    $('#bc-none', ov).addEventListener('click', () => save(null));
    $('#bcf', ov).addEventListener('submit', (e) => {
      e.preventDefault();
      if (!cat.value) { $('#bc-err', ov).textContent = 'Elige una categoría, o usa «Dejar sin categoría».'; return; }
      save(+cat.value);
    });
  });
}

/* ════════════════ modal de movimiento ════════════════ */
function catOptions(kind, sel) {
  const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.map((c) => `<option value="${c.id}" ${c.id == sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>` : '');
  const main = S.cats.filter((c) => c.kind === kind);
  const tr = S.cats.filter((c) => c.kind === 'transferencia');
  const cur = sel ? catById(+sel) : null;
  const extra = cur && !main.includes(cur) && !tr.includes(cur) ? group('Actual', [cur]) : '';
  return '<option value="">Sin categoría</option>' + group(kind === 'gasto' ? 'Gastos' : 'Ingresos', main) + group('Transferencias', tr) + extra;
}

const GENERIC = new Set(['compra', 'compras', 'pago', 'pagos', 'pse', 'transferencia', 'transf', 'abono', 'retiro', 'debito', 'credito', 'tarjeta', 'en', 'de', 'la', 'el', 'por', 'a', 'tienda', 'comercio', 'cuota', 'pos', 'com', 'www', 'nu', 'cr']);
function suggestPattern(desc) {
  const words = desc.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  return words.slice(0, 2).join(' ');
}

function catGridInner(kind, sel) {
  const main = S.cats.filter((c) => c.kind === kind), tr = S.cats.filter((c) => c.kind === 'transferencia');
  const cur = sel ? catById(+sel) : null;
  const extra = cur && !main.includes(cur) && !tr.includes(cur) ? [cur] : [];
  const btn = (c) => `<button type="button" class="pick ${c.id == sel ? 'on' : ''}" data-id="${c.id}" aria-pressed="${c.id == sel}">${catBubble(c)}<span>${esc(c.name)}</span></button>`;
  return [...main, ...extra, ...tr].map(btn).join('');
}

function txnModal(t, preset = {}) {
  const editing = !!t;
  let kind = t ? (t.amount > 0 ? 'ingreso' : 'gasto') : (preset.kind === 'ingreso' ? 'ingreso' : 'gasto');
  const accs = S.accounts.filter((a) => !a.archived || (t && a.id === t.account_id));
  if (!accs.length) { toast('Primero crea una cuenta en «Más»', true); return; }
  const lastAcc = +store.get('lastAcc') || accs[0].id;
  const inScope = accs.filter((a) => !!a.shared === (scopeNow() === 'shared'));
  const accSel = t ? t.account_id : (inScope.some((a) => a.id === lastAcc) ? lastAcc : (inScope[0] || accs[0]).id);
  const amountVal = t ? String(Math.abs(t.amount)) : '';

  const html = `<form id="txf" novalidate>
    <div class="seg ${editing ? '' : 'three'}" role="group" aria-label="Tipo"><button type="button" data-kind="gasto" class="${kind === 'gasto' ? 'on' : ''}">Gasto</button><button type="button" data-kind="ingreso" class="${kind === 'ingreso' ? 'on' : ''}">Ingreso</button>${editing ? '' : '<button type="button" data-kind="transferencia">Transferir</button>'}</div>
    <label class="field big">¿Cuánto?<input class="input amount" id="f-amount" inputmode="decimal" autocomplete="off" placeholder="$ 0" value="${esc(amountVal)}" required><small id="f-hint"></small></label>
    <label class="field">¿Qué fue?<input class="input" id="f-desc" maxlength="300" autocomplete="off" placeholder="Ej: Almuerzo, mercado, arriendo…" value="${esc(t ? t.description : '')}"></label>
    <div class="field"><span class="lbl">Categoría</span><input type="hidden" id="f-cat2" value="${t ? (t.category_id ?? '') : (preset.category_id ?? '')}"><div class="pickgrid" id="catgrid" role="group" aria-label="Categoría">${catGridInner(kind, t ? t.category_id : preset.category_id)}</div></div>
    <div id="rule-box" class="rule-box" hidden><label class="check"><input type="checkbox" id="f-rule"> Usar esta categoría siempre que la descripción diga:</label><input class="input" id="f-pat" maxlength="100" autocomplete="off"></div>
    <div class="field"><span class="lbl">Pagado con</span><input type="hidden" id="f-acc2" value="${accSel}"><div class="pickgrid acc" id="accgrid" role="group" aria-label="Pagado con">${accs.map((a) => `<button type="button" class="pick ${a.id === accSel ? 'on' : ''}" data-id="${a.id}" aria-pressed="${a.id === accSel}">${accBubble(a)}<span>${esc(accLabel(a))}</span></button>`).join('')}</div></div>
    <label class="field">Fecha<input class="input" type="date" id="f-date" value="${t ? t.date : today()}" required></label>
    ${editing ? '' : '<label class="check" style="margin:2px 0 12px"><input type="checkbox" id="f-sc"> Guardar como atajo rápido en Inicio</label>'}
    <details class="note-fold" ${t && t.note ? 'open' : ''}><summary>+ Agregar una nota</summary><input class="input" id="f-note" maxlength="500" autocomplete="off" aria-label="Nota" placeholder="Algo que quieras recordar" value="${esc(t ? t.note : '')}"></details>
    <p class="form-error" id="f-err" role="alert"></p>
    <div class="actions">
      ${editing ? '<button type="button" class="btn btn-danger" id="f-del">Eliminar</button>' : ''}
      <span class="grow"></span>
      ${editing ? '' : '<button class="btn" data-another="1">Guardar y anotar otro</button>'}
      <button class="btn btn-primary">Guardar</button>
    </div></form>`;

  openSheet(editing ? 'Editar movimiento' : 'Anotar movimiento', html, (ov) => {
    const amount = $('#f-amount', ov), desc = $('#f-desc', ov), cat = $('#f-cat2', ov), pat = $('#f-pat', ov);
    let patDirty = false;
    const hint = () => {
      const n = parseMoney(amount.value);
      $('#f-hint', ov).textContent = amount.value.trim() ? (n === null ? 'Escribe solo números' : '= ' + money(Math.abs(n))) : '';
    };
    const syncRule = () => {
      const changed = !editing || String(cat.value) !== String(t.category_id ?? '');
      const show = !!cat.value && desc.value.trim().length >= 2 && changed;
      $('#rule-box', ov).hidden = !show;
      if (show && !patDirty) pat.value = suggestPattern(desc.value);
    };
    /* botones con icono: categoría (toca otra vez para quitarla) y cuenta */
    const pickIn = (gridId, input, toggle, after) => $(gridId, ov).addEventListener('click', (e) => {
      const b = e.target.closest('.pick'); if (!b) return;
      const was = b.classList.contains('on');
      input.value = toggle && was ? '' : b.dataset.id;
      $$('.pick', $(gridId, ov)).forEach((x) => { const on = !!input.value && x.dataset.id === input.value; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
      if (after) after();
    });
    pickIn('#catgrid', cat, true, syncRule);
    pickIn('#accgrid', $('#f-acc2', ov), false);
    amount.addEventListener('input', hint);
    desc.addEventListener('input', syncRule);
    cat.addEventListener('change', syncRule);
    pat.addEventListener('input', () => { patDirty = true; });
    hint(); syncRule();
    $$('.seg button', ov).forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.kind === 'transferencia') { transferModal(null, { amount: amount.value }); return; }
      kind = b.dataset.kind;
      $$('.seg button', ov).forEach((x) => x.classList.toggle('on', x === b));
      const keepCat = cat.value ? catById(+cat.value) : null;
      if (!keepCat || (keepCat.kind !== kind && keepCat.kind !== 'transferencia')) cat.value = '';
      $('#catgrid', ov).innerHTML = catGridInner(kind, cat.value);
      syncRule();
    }));
    const err = (m) => { $('#f-err', ov).textContent = m; };
    if (editing) {
      $('#f-del', ov).addEventListener('click', async () => {
        if (!confirm('¿Eliminar este movimiento?')) return;
        try { await api('/transactions/' + t.id, { method: 'DELETE' }); closeSheet(); toast('Movimiento eliminado'); refresh(); } catch (e) { err(e.message); }
      });
    }
    $('#txf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      err('');
      const n = parseMoney(amount.value);
      if (n === null || Math.abs(n) < 0.01) { err('Escribe un monto válido'); amount.focus(); return; }
      if (!$('#f-date', ov).value) { err('Elige una fecha'); return; }
      const body = {
        date: $('#f-date', ov).value, amount: kind === 'gasto' ? -Math.abs(n) : Math.abs(n),
        description: desc.value.trim(), note: $('#f-note', ov).value.trim(),
        account_id: +$('#f-acc2', ov).value, category_id: cat.value ? +cat.value : null,
      };
      const another = e.submitter && e.submitter.dataset.another;
      const buttons = $$('button', ov); buttons.forEach((b) => { b.disabled = true; });
      try {
        await api(editing ? '/transactions/' + t.id : '/transactions', { method: editing ? 'PUT' : 'POST', body });
        store.set('lastAcc', body.account_id);
        const savedAcc = S.accounts.find((a) => a.id === body.account_id);
        if (savedAcc && !!savedAcc.shared !== (scopeNow() === 'shared')) { S.scope = savedAcc.shared ? 'shared' : 'private'; store.set('scope', S.scope); }
        let msg = editing ? 'Cambios guardados' : 'Movimiento guardado';
        const scBox = $('#f-sc', ov);
        if (scBox && scBox.checked && kind === 'gasto' && body.description) {
          try {
            await api('/shortcuts', { method: 'POST', body: { label: body.description.slice(0, 40), amount: Math.abs(n), category_id: body.category_id, account_id: body.account_id } });
            msg += ' · atajo creado';
          } catch (ex2) { msg += ' · no pude crear el atajo: ' + ex2.message; }
        }
        const p = pat.value.trim();
        if (!$('#rule-box', ov).hidden && $('#f-rule', ov).checked && body.category_id && p.length >= 2) {
          const r = await api('/rules', { method: 'POST', body: { pattern: p, category_id: body.category_id, apply_existing: true } });
          msg += ` · regla creada (${r.updated} movimiento${r.updated === 1 ? '' : 's'} actualizado${r.updated === 1 ? '' : 's'})`;
        }
        toast(msg);
        if (another) {
          buttons.forEach((b) => { b.disabled = false; });
          amount.value = ''; desc.value = ''; $('#f-note', ov).value = ''; patDirty = false; $('#f-rule', ov).checked = false;
          hint(); syncRule(); amount.focus();
          refresh();
        } else { closeSheet(); refresh(); }
      } catch (ex) { buttons.forEach((b) => { b.disabled = false; }); err(ex.message); }
    });
  });
}

/* Transferencia entre dos cuentas propias: se guardan dos movimientos emparejados
   (salida y entrada) con la categoría «Transferencias propias», así no cuentan como gasto ni ingreso. */
function transferModal(tr, preset = {}) {
  const editing = !!tr;
  const accs = S.accounts.filter((a) => !a.archived || (tr && [tr.from_account_id, tr.to_account_id].includes(a.id)));
  if (accs.length < 2) { toast('Necesitas al menos dos cuentas para transferir', true); return; }
  let from = tr ? tr.from_account_id : (preset.from || +store.get('lastAcc') || accs[0].id);
  let to = tr ? tr.to_account_id : (preset.to || (accs.find((a) => a.id !== from) || accs[0]).id);
  if (from === to) {  // al pagar una deuda, el origen no puede ser ella misma
    const otra = accs.find((a) => a.id !== to && !esDeuda(a)) || accs.find((a) => a.id !== to);
    if (otra) from = otra.id;
  }
  const grid = (id, sel, label) => `<div class="field"><span class="lbl">${label}</span><input type="hidden" id="${id}" value="${sel}"><div class="pickgrid acc" data-grid="${id}" role="group" aria-label="${label}">${accs.map((a) => `<button type="button" class="pick ${a.id === sel ? 'on' : ''}" data-id="${a.id}" aria-pressed="${a.id === sel}">${accBubble(a)}<span>${esc(accLabel(a))}</span></button>`).join('')}</div></div>`;

  openSheet(editing ? 'Editar transferencia' : 'Transferir entre mis cuentas', `<form id="trf" novalidate>
    ${editing ? '' : '<div class="seg three" role="group" aria-label="Tipo"><button type="button" data-to-txn="gasto">Gasto</button><button type="button" data-to-txn="ingreso">Ingreso</button><button type="button" class="on">Transferir</button></div>'}
    <p class="muted" style="margin:0 0 12px">Mover plata de una cuenta tuya a otra (por ejemplo del banco a Nequi). No cuenta como gasto ni como ingreso.</p>
    <label class="field big">¿Cuánto?<input class="input amount" id="tr-amount" inputmode="decimal" autocomplete="off" placeholder="$ 0" value="${esc(tr ? String(tr.amount) : (preset.amount || ''))}" required><small id="tr-hint"></small></label>
    ${grid('tr-from', from, 'Sale de')}
    ${grid('tr-to', to, 'Entra a')}
    <label class="field">Fecha<input class="input" type="date" id="tr-date" value="${tr ? tr.date : today()}" required></label>
    <details class="note-fold" ${tr && tr.note ? 'open' : ''}><summary>+ Agregar una nota</summary><input class="input" id="tr-note" maxlength="500" autocomplete="off" aria-label="Nota" placeholder="Algo que quieras recordar" value="${esc(tr ? tr.note : '')}"></details>
    <p class="form-error" id="tr-err" role="alert"></p>
    <div class="actions">${editing ? '<button type="button" class="btn btn-danger" id="tr-del">Eliminar</button>' : ''}<span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    const err = (m) => { $('#tr-err', ov).textContent = m; };
    const amount = $('#tr-amount', ov);
    const hint = () => { const n = parseMoney(amount.value); $('#tr-hint', ov).textContent = amount.value.trim() ? (n === null ? 'Escribe solo números' : '= ' + money(Math.abs(n))) : ''; };
    amount.addEventListener('input', hint); hint();
    $$('[data-to-txn]', ov).forEach((b) => b.addEventListener('click', () => txnModal(null, { kind: b.dataset.toTxn })));
    $$('[data-grid]', ov).forEach((g) => g.addEventListener('click', (e) => {
      const b = e.target.closest('.pick'); if (!b) return;
      $('#' + g.dataset.grid, ov).value = b.dataset.id;
      $$('.pick', g).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    }));
    if (editing) $('#tr-del', ov).addEventListener('click', async () => {
      if (!confirm('¿Eliminar esta transferencia? Se borran los dos movimientos.')) return;
      try { await api('/transfers/' + tr.transfer_id, { method: 'DELETE' }); closeSheet(); toast('Transferencia eliminada'); refresh(); } catch (e) { err(e.message); }
    });
    $('#trf', ov).addEventListener('submit', async (e) => {
      e.preventDefault(); err('');
      const n = parseMoney(amount.value);
      if (n === null || Math.abs(n) < 0.01) { err('Escribe un monto válido'); return; }
      const f = +$('#tr-from', ov).value, t2 = +$('#tr-to', ov).value;
      if (f === t2) { err('Elige dos cuentas distintas'); return; }
      const body = { date: $('#tr-date', ov).value, amount: Math.abs(n), from_account_id: f, to_account_id: t2, note: $('#tr-note', ov).value.trim() };
      const btns = $$('button', ov); btns.forEach((b) => { b.disabled = true; });
      try {
        await api(editing ? '/transfers/' + tr.transfer_id : '/transfers', { method: editing ? 'PUT' : 'POST', body });
        store.set('lastAcc', f);
        closeSheet(); toast('Transferencia guardada'); refresh();
      } catch (ex) { btns.forEach((b) => { b.disabled = false; }); err(ex.message); }
    });
  });
}

/* ════════════════ IMPORTAR ════════════════ */
/* La contraseña del PDF se guarda solo en este navegador (nunca en el servidor ni en la base de datos),
   una por cuenta, porque cada banco usa la suya. */
const pdfPwKey = (accId) => 'pdfpw:' + accId;
const pdfPwGet = (accId) => store.get(pdfPwKey(accId)) || '';
const pdfPwSet = (accId, v) => store.set(pdfPwKey(accId), v);
function pdfPwForget(accId) {
  try { localStorage.removeItem(pdfPwKey(accId)); } catch { /* modo privado */ }
}
function renderPwNote() {
  const box = $('#pw-note');
  if (!box) return;
  const acc = +$('#imp-acc').value;
  const has = !!pdfPwGet(acc);
  box.innerHTML = has
    ? `<span>Tengo guardada la contraseña del PDF de esta cuenta, en este dispositivo.</span> <button type="button" class="btn btn-ghost" id="pw-forget">Olvidarla</button>`
    : '';
  const f = $('#pw-forget');
  if (f) f.addEventListener('click', () => { pdfPwForget(acc); renderPwNote(); toast('Contraseña olvidada'); });
}
VIEWS.importar = async function () {
  S.tok++;
  S.imp = null;
  const accs = activeAccounts();
  const v = $('#view');
  v.innerHTML = pageHead('Importar extracto') + `
    <div class="page-sub"><p class="muted">Sube el archivo de tu banco y la app anota los movimientos por ti. Antes de guardar vas a ver todo y podrás corregirlo.</p><a class="btn" href="#/extractos">Ver los que ya subí</a></div>
    <div class="card" id="imp-step1">
      <label class="field">¿A qué cuenta pertenece el extracto?<select class="select" id="imp-acc">${accs.map((a) => `<option value="${a.id}">${esc(accLabel(a))}</option>`).join('')}</select></label>
      <label class="drop" id="drop" tabindex="0"><input type="file" id="imp-file" accept=".pdf,.csv,.txt,.xlsx,.xlsm" hidden>
        <strong>Toca aquí para elegir tu extracto</strong><span>El PDF, Excel o CSV que descargas desde la app o página de tu banco (Nequi, Daviplata, Bancolombia…)</span></label>
      <p class="muted pw-note" id="pw-note"></p>
      <details class="tips"><summary>¿Dudas?</summary><ul>
        <li>Puedes volver a subir el mismo extracto o uno que se traslape: lo ya importado se detecta y no se duplica.</li>
        <li>Antes de guardar verás una vista previa y podrás corregir categorías y desmarcar filas.</li>
        <li>Tarjetas de crédito: si las compras salen positivas, activa «Invertir signo» en la vista previa.</li>
        <li>PDF: se leen automáticamente, pero cada banco los arma distinto, así que revisa bien fechas, valores y si es gasto o ingreso. Si tu banco también lo da en Excel o CSV, eso sale más preciso. Los PDF escaneados (fotos) no se pueden leer.</li><li>Si el PDF pide contraseña, en Nequi y Daviplata suele ser tu número de cédula. Puedes decirle a la app que la recuerde: queda guardada solo en este dispositivo, no en el servidor.</li></ul></details>
    </div><div id="imp-step2"></div>`;
  bindHead(() => {});
  const drop = $('#drop'), input = $('#imp-file');
  const start = (file) => { if (file) runPreview(file, +$('#imp-acc').value, {}); };
  renderPwNote();
  $('#imp-acc').addEventListener('change', renderPwNote);
  input.addEventListener('change', () => start(input.files[0]));
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => start(e.dataTransfer.files[0]));
};

async function runPreview(file, accId, ov) {
  const step2 = $('#imp-step2');
  const isPdf = /\.pdf$/i.test(file.name);
  let usedSaved = false;
  if (isPdf && !ov.password) {
    const saved = pdfPwGet(accId);
    if (saved) { ov = { ...ov, password: saved }; usedSaved = true; }
  }
  step2.innerHTML = '<div class="loading">Leyendo el archivo…</div>';
  const fd = new FormData();
  fd.append('file', file);
  fd.append('account_id', accId);
  Object.entries(ov).forEach(([k, val]) => { if (val !== undefined && val !== null && val !== '') fd.append(k, val); });
  try {
    const p = await api('/import/preview', { method: 'POST', form: fd });
    S.imp = { file, accId, ov, p, sel: p.rows.map((r) => !r.duplicate && !r.maybe_manual), cat: p.rows.map((r) => r.category_id), shown: 150 };
    renderPreview();
  } catch (e) {
    const askPw = isPdf && /contraseña/i.test(e.message);
    if (!askPw) { step2.innerHTML = `<div class="card err-card" style="margin-top:14px" role="alert">${esc(e.message)}</div>`; return; }
    if (usedSaved) { pdfPwForget(accId); renderPwNote(); }  // la guardada ya no sirve
    const msg = usedSaved ? 'La contraseña que tenía guardada ya no sirve. Escríbela de nuevo.' : e.message;
    step2.innerHTML = `<form class="card" style="margin-top:14px" id="pdf-pw"><h3>Este PDF tiene contraseña</h3>
      <p class="${ov.password ? 'form-error' : 'muted'}" role="alert" style="margin:4px 0 10px">${esc(msg)}</p>
      <label class="field">Contraseña del PDF<input class="input" type="password" id="pdf-pw-in" autocomplete="off" required></label>
      <label class="check" style="margin-bottom:10px"><input type="checkbox" id="pdf-pw-save" checked> Recordarla para esta cuenta (se guarda solo en este dispositivo, no en el servidor)</label>
      <div class="actions"><button class="btn btn-primary">Leer el PDF</button></div></form>`;
    $('#pdf-pw-in').focus();
    $('#pdf-pw').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const pw = $('#pdf-pw-in').value;
      if ($('#pdf-pw-save').checked) { pdfPwSet(accId, pw); renderPwNote(); }
      runPreview(file, accId, { ...ov, password: pw });
    });
  }
}

function renderPreview() {
  const { p, accId } = S.imp;
  const st = p.stats;
  const acc = S.accounts.find((a) => a.id === accId);
  const colSel = (id, label, cur, optional) => `<label class="field" style="margin:0">${label}<select class="select sm" id="${id}">${optional ? `<option value="-1" ${cur === null ? 'selected' : ''}>— ninguna —</option>` : ''}${p.headers.map((h, i) => `<option value="${i}" ${cur === i ? 'selected' : ''}>${esc(h || 'Columna ' + (i + 1))}</option>`).join('')}</select></label>`;
  const m = p.mapping;
  $('#imp-step2').innerHTML = `
    <div class="card" style="margin-top:14px">
      <div class="card-title-row"><h3>Vista previa · ${esc(S.imp.file.name)} → ${esc(acc ? acc.name : '')}</h3><button class="btn btn-ghost" id="imp-cancel">Cancelar</button></div>
      <div class="chips">
        <span class="chip">${st.total} filas · ${st.from} a ${st.to}</span>
        <span class="chip ok">${st.new} nuevas</span>
        ${st.duplicates ? `<span class="chip">${st.duplicates} ya importadas</span>` : ''}
        ${st.maybe_manual ? `<span class="chip warn">${st.maybe_manual} podrían ser movimientos que anotaste a mano</span>` : ''}
        ${st.uncategorized ? `<span class="chip warn">${st.uncategorized} sin categoría</span>` : ''}
      </div>
      <p class="muted">Ingresos ${money(st.income)} · Gastos ${money(st.expense)}${p.skipped ? ` · ${p.skipped} filas omitidas (totales, encabezados…)` : ''}</p>
      ${p.warnings.map((w) => `<div class="alert" role="alert">${esc(w)}</div>`).join('')}
      ${p.mode === 'pdf' ? `<details style="margin-top:12px"><summary>Ajustes de lectura</summary>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="m-invert" ${S.imp.ov.invert === 'true' ? 'checked' : ''}> Invertir signo (los gastos salieron como ingresos y al revés)</label>
        <div class="actions"><button class="btn" id="m-apply">Aplicar y releer</button></div></details>` : `<details style="margin-top:12px"><summary>Ajustar columnas y formato</summary>
        <div class="map-grid">
          ${colSel('m-date', 'Fecha', m.date, false)}
          ${colSel('m-desc', 'Descripción', m.desc, true)}
          ${colSel('m-amount', 'Valor (con signo)', m.amount, true)}
          ${colSel('m-debit', 'Débitos / retiros', m.debit, true)}
          ${colSel('m-credit', 'Créditos / depósitos', m.credit, true)}
          <label class="field" style="margin:0">Formato de fecha<select class="select sm" id="m-order"><option value="dmy" ${S.imp.ov.date_order !== 'mdy' ? 'selected' : ''}>día/mes/año</option><option value="mdy" ${S.imp.ov.date_order === 'mdy' ? 'selected' : ''}>mes/día/año</option></select></label>
        </div>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="m-invert" ${S.imp.ov.invert === 'true' ? 'checked' : ''}> Invertir signo (las compras aparecen como positivas)</label>
        <div class="actions"><button class="btn" id="m-apply">Aplicar y releer</button></div>
      </details>`}
    </div>
    <div class="card list" style="margin-top:14px" id="imp-list"></div>
    <div class="sticky-bar"><label class="check"><input type="checkbox" id="imp-all"> Marcar todas las nuevas</label>
      <button class="btn btn-primary" id="imp-go"></button></div>`;
  renderImpRows();

  $('#imp-cancel').addEventListener('click', () => { S.imp = null; $('#imp-step2').innerHTML = ''; $('#imp-file').value = ''; });
  $('#m-apply').addEventListener('click', () => {
    if (p.mode === 'pdf') { runPreview(S.imp.file, accId, { password: S.imp.ov.password, invert: $('#m-invert').checked ? 'true' : 'false' }); return; }
    runPreview(S.imp.file, accId, {
      col_date: $('#m-date').value, col_desc: $('#m-desc').value, col_amount: $('#m-amount').value,
      col_debit: $('#m-debit').value, col_credit: $('#m-credit').value,
      date_order: $('#m-order').value, invert: $('#m-invert').checked ? 'true' : 'false',
    });
  });
  $('#imp-all').addEventListener('change', (e) => {
    p.rows.forEach((r, i) => { if (!r.duplicate) S.imp.sel[i] = e.target.checked; });
    renderImpRows();
  });
  $('#imp-list').addEventListener('change', (e) => {
    const i = +e.target.dataset.i;
    if (e.target.classList.contains('chk')) { S.imp.sel[i] = e.target.checked; updateImpCount(); }
    else if (e.target.classList.contains('imp-cat')) S.imp.cat[i] = e.target.value ? +e.target.value : null;
  });
  $('#imp-list').addEventListener('click', (e) => { if (e.target.id === 'imp-more') { S.imp.shown += 150; renderImpRows(); } });
  $('#imp-go').addEventListener('click', commitImport);
  $('#imp-step2').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderImpRows() {
  const { p } = S.imp;
  const shown = p.rows.slice(0, S.imp.shown);
  $('#imp-list').innerHTML = shown.map((r, i) => `<div class="imp-row ${r.duplicate ? 'dim' : ''}">
      <input type="checkbox" class="chk" data-i="${i}" ${S.imp.sel[i] ? 'checked' : ''} aria-label="Incluir ${esc(r.description)}">
      <span class="imp-date">${r.date.slice(8)}/${r.date.slice(5, 7)}/${r.date.slice(0, 4)}</span>
      <span class="imp-desc">${esc(r.description)}${r.duplicate ? ' <em class="tag">ya importado</em>' : r.maybe_manual ? ' <em class="tag warn">¿ya lo anotaste a mano?</em>' : ''}</span>
      <span class="amt ${r.amount > 0 ? 'pos' : ''}">${signedMoney(r.amount)}</span>
      <select class="select sm imp-cat" data-i="${i}" aria-label="Categoría">${catOptions(r.amount > 0 ? 'ingreso' : 'gasto', S.imp.cat[i])}</select></div>`).join('') +
    (p.rows.length > shown.length ? `<div class="empty"><button class="btn" id="imp-more">Mostrar más (${p.rows.length - shown.length} restantes)</button></div>` : '');
  updateImpCount();
}
function updateImpCount() {
  const n = S.imp.sel.filter(Boolean).length;
  const b = $('#imp-go');
  b.textContent = n ? `Importar ${n} movimiento${n === 1 ? '' : 's'}` : 'Nada seleccionado';
  b.disabled = !n;
}

async function commitImport() {
  const { p, accId } = S.imp;
  const rows = [];
  p.rows.forEach((r, i) => { if (S.imp.sel[i]) rows.push({ key: r.key, date: r.date, amount: r.amount, description: r.description, category_id: S.imp.cat[i] || null }); });
  const b = $('#imp-go');
  b.disabled = true; b.textContent = 'Importando…';
  try {
    const res = await api('/import/commit', { method: 'POST', body: { account_id: accId, filename: S.imp.file.name.slice(0, 200), rows } });
    const pending = rows.filter((r) => !r.category_id).length;
    const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort();
    $('#view').innerHTML = pageHead('Importar extracto') + `<div class="card done"><div class="big">✓</div>
      <h2>${res.inserted} movimiento${res.inserted === 1 ? '' : 's'} importado${res.inserted === 1 ? '' : 's'}</h2>
      <p class="muted">${res.skipped ? `${res.skipped} ya existían y se omitieron. ` : ''}${pending ? `${pending} quedaron sin categoría.` : 'Todo quedó categorizado.'}</p>
      <div class="actions">
        ${pending ? '<a class="btn btn-primary" href="#/movimientos?cat=none&all=1">Categorizar pendientes</a>' : ''}
        <a class="btn ${pending ? '' : 'btn-primary'}" href="#/resumen" id="go-sum">Ver resumen</a>
        <button class="btn" id="again">Importar otro</button><a class="btn btn-ghost" href="#/extractos">Ver mis extractos</a></div></div>`;
    bindHead(() => {});
    if (months.length) S.month = months[months.length - 1];
    $('#again').addEventListener('click', route);
    await loadMeta();
  } catch (e) { b.disabled = false; updateImpCount(); toast(e.message, true); }
}

/* ════════════════ EXTRACTOS IMPORTADOS ════════════════ */
VIEWS.extractos = async function () {
  const tok = ++S.tok;
  const v = $('#view');
  const head = pageHead('Extractos importados');
  v.innerHTML = head + '<div class="loading">Cargando…</div>';
  bindHead(() => {});
  const list = await api('/imports');
  if (tok !== S.tok) return;
  if (!list.length) {
    v.innerHTML = head + `<div class="card empty"><h3>Todavía no has subido ningún extracto</h3>
      <p>Cuando importes el archivo de tu banco, aquí queda la lista por mes, con cuántos movimientos trajo cada uno.</p>
      <div class="actions"><a class="btn btn-primary" href="#/importar">Importar extracto</a></div></div>`;
    bindHead(() => {});
    return;
  }
  // se agrupan por el mes del propio extracto (no por el día en que lo subiste)
  const groups = [];
  list.forEach((i) => {
    const key = (i.date_from || '').slice(0, 7) || '?';
    const g = groups.find((x) => x.key === key) || (groups.push({ key, items: [] }), groups[groups.length - 1]);
    g.items.push(i);
  });
  const period = (i) => {
    const d = (x) => `${x.slice(8)}/${x.slice(5, 7)}`;
    return i.date_from === i.date_to ? d(i.date_from) : `${d(i.date_from)} al ${d(i.date_to)}`;
  };
  v.innerHTML = head + `<p class="muted" style="margin-bottom:12px">Cada archivo que subiste, agrupado por el mes al que pertenecen sus movimientos. «Deshacer» borra los movimientos que entraron con ese extracto y no toca los que anotaste a mano.</p>
    ${groups.map((g) => `<div class="card flush imp-group">
      <div class="group-title big">${g.key === '?' ? 'Sin fecha' : esc(monthLabel(g.key))}</div>
      ${g.items.map((i) => `<div class="imp-item">
        ${accBubble({ name: i.account_name, kind: i.account_kind })}
        <div class="imp-text"><b>${esc(i.account_name)}</b>
          <span>${esc(period(i))} · ${i.n_now} de ${i.n_rows} movimiento${i.n_rows === 1 ? '' : 's'}${i.n_now < i.n_rows ? ' (borraste algunos)' : ''}</span>
          <span>Entró ${money(i.income)} · Salió ${money(i.expense)}</span>
          <span>${esc(i.filename || 'Sin nombre de archivo')} · subido el ${esc(fmtDT(i.created_at + 'Z'))}${i.by_name ? ' por ' + esc(i.by_name) : ''}</span></div>
        <div class="imp-acts"><a class="btn" href="#/movimientos?import=${i.id}&all=1">Ver movimientos</a>${i.n_now ? `<button class="btn btn-ghost btn-danger" data-undo="${i.id}" data-n="${i.n_now}">Deshacer</button>` : ''}</div></div>`).join('')}
    </div>`).join('')}`;
  bindHead(() => {});
  v.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-undo]');
    if (!b) return;
    if (!confirm(`¿Deshacer este extracto? Se borran sus ${b.dataset.n} movimientos. No se puede deshacer.`)) return;
    try {
      const r = await api('/imports/' + b.dataset.undo, { method: 'DELETE' });
      toast(`${r.deleted} movimiento${r.deleted === 1 ? '' : 's'} eliminado${r.deleted === 1 ? '' : 's'}`);
      VIEWS.extractos();
    } catch (ex) { toast(ex.message, true); }
  });
};

/* ════════════════ PRESUPUESTOS ════════════════ */
VIEWS.presupuestos = async function () {
  const tok = ++S.tok;
  const v = $('#view');
  v.innerHTML = pageHead('Topes de gasto', { month: true }) + '<div class="loading">Cargando…</div>';
  bindHead(VIEWS.presupuestos);
  const list = await api('/budgets?month=' + S.month);
  if (tok !== S.tok) return;
  const withB = list.filter((b) => b.budget);
  const totB = withB.reduce((a, b) => a + b.budget, 0);
  const totS = withB.reduce((a, b) => a + b.spent, 0);
  const pct = totB ? (100 * totS) / totB : 0;
  const status = (b) => {
    if (!b.budget) return b.spent ? `Gastado este mes: ${money(b.spent)}` : '';
    const left = b.budget - b.spent;
    return left < 0 ? `Te pasaste por ${money(-left)}` : `Te quedan ${money(left)} · gastado ${money(b.spent)}`;
  };
  v.innerHTML = pageHead('Topes de gasto', { month: true }) + `
    ${totB ? `<div class="card" style="margin-bottom:14px"><div class="stat-label">Presupuesto total del mes</div>
      <div class="stat-value">${money(totS)} <span class="muted" style="font-size:.6em;font-weight:500">de ${money(totB)}</span></div>
      <div class="bar ${pct > 100 ? 'over' : pct >= 80 ? 'warn' : ''}" style="margin-top:10px" role="progressbar" aria-valuenow="${Math.min(pct, 100).toFixed(0)}" aria-valuemin="0" aria-valuemax="100" aria-label="Presupuesto total"><i style="width:${Math.min(pct, 100)}%"></i></div></div>` : `<p class="muted" style="margin-bottom:12px">Escribe cuánto quieres gastar como máximo este mes en cada categoría. Déjalo vacío si no quieres ponerle tope. Solo cuentan tus cuentas privadas.</p>`}
    <div class="card list" id="bud-list">${list.map((b) => {
      const p = b.budget ? (100 * b.spent) / b.budget : 0;
      return `<div class="bud-row" data-id="${b.category_id}">
        <div class="bud-name"><i class="dot" style="background:${esc(safeColor(b.color))}"></i><span>${esc(b.name)}</span></div>
        <input class="input" inputmode="numeric" placeholder="Sin tope" aria-label="Presupuesto mensual de ${esc(b.name)}" value="${b.budget ? String(Math.round(b.budget)) : ''}" data-id="${b.category_id}">
        ${b.budget ? `<div class="bar ${p > 100 ? 'over' : p >= 80 ? 'warn' : ''}" role="progressbar" aria-valuenow="${Math.min(p, 100).toFixed(0)}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(b.name)}"><i style="width:${Math.min(p, 100)}%"></i></div>` : ''}
        ${status(b) ? `<small class="${b.budget && b.spent > b.budget ? 'over' : ''}">${status(b)}</small>` : ''}</div>`;
    }).join('')}</div>`;
  bindHead(VIEWS.presupuestos);
  $('#bud-list').addEventListener('change', async (e) => {
    const inp = e.target.closest('input[data-id]');
    if (!inp) return;
    const raw = inp.value.trim();
    const n = raw ? parseMoney(raw) : 0;
    if (n === null || n < 0) { toast('Escribe un monto válido', true); return; }
    try { await api('/budgets/' + inp.dataset.id, { method: 'PUT', body: { amount: n } }); toast(n ? 'Presupuesto guardado' : 'Presupuesto quitado'); VIEWS.presupuestos(); } catch (ex) { toast(ex.message, true); }
  });
};

/* ════════════════ AHORRO ════════════════ */
const scaleFor = (pct) => (0.5 + (0.5 * Math.min(Math.max(pct, 0), 100)) / 100).toFixed(3);

function pigSvg(done) {
  const eye = done
    ? '<path class="pig-eye-happy" d="M146 78q6-8 12 0"/>'
    : '<circle class="pig-eye" cx="152" cy="77" r="4.6"/><circle cx="153.6" cy="75.4" r="1.4" fill="#fff"/>';
  return `<svg class="pig-svg" viewBox="0 0 220 170" aria-hidden="true" focusable="false">
    <ellipse class="pig-shadow" cx="110" cy="161" rx="76" ry="6"/>
    <path class="pig-tail" d="M40 92c-16-2-20-18-8-20 9-1 11 9 3 11"/>
    <rect class="pig-leg back" x="64" y="124" width="22" height="32" rx="9"/>
    <rect class="pig-leg back" x="132" y="124" width="22" height="32" rx="9"/>
    <ellipse class="pig-main" cx="108" cy="92" rx="74" ry="53"/>
    <rect class="pig-leg" x="90" y="124" width="22" height="32" rx="9"/>
    <rect class="pig-leg" x="152" y="122" width="22" height="34" rx="9"/>
    <path class="pig-ear" d="M138 50 148 22 170 48z"/>
    <ellipse class="pig-snout" cx="177" cy="99" rx="20" ry="16"/>
    <ellipse class="pig-nostril" cx="171" cy="99" rx="2.8" ry="5"/><ellipse class="pig-nostril" cx="183" cy="99" rx="2.8" ry="5"/>
    ${eye}
    <ellipse class="pig-cheek" cx="146" cy="96" rx="9" ry="6"/>
    <rect class="pig-slot" x="88" y="42" width="36" height="7" rx="3.5"/>
    <g class="pig-coin"><ellipse cx="106" cy="-6" rx="13" ry="13"/><text x="106" y="-1.5" text-anchor="middle">$</text></g>
  </svg>`;
}

function goalMessage(g) {
  if (g.reached) return '¡Meta cumplida! Lo lograste.';
  if (g.saved <= 0) return 'Empieza con el primer abono y mira cómo crece.';
  if (g.pct < 25) return 'Va tomando forma, sigue así.';
  if (g.pct < 50) return 'Ya se le nota el ahorro.';
  if (g.pct < 75) return 'Más de la mitad del camino.';
  return '¡Casi lo logras!';
}

function deadlineText(g) {
  if (!g.deadline) return '';
  const d = `${g.deadline.slice(8)}/${g.deadline.slice(5, 7)}/${g.deadline.slice(0, 4)}`;
  const days = Math.ceil((new Date(g.deadline + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 864e5);
  if (g.reached) return `Fecha objetivo: ${d}`;
  if (days < 0) return `Fecha objetivo: ${d} · venció hace ${-days} día${days === -1 ? '' : 's'}`;
  if (days === 0) return `Fecha objetivo: hoy (${d})`;
  const perMonth = g.remaining / Math.max(days / 30.4, 1);
  return `Fecha objetivo: ${d} · faltan ${days} día${days === 1 ? '' : 's'} · ≈ ${money(perMonth)} por mes`;
}

function goalCard(g) {
  const prev = S.pigs[g.id] ?? 0;
  return `<article class="card goal ${g.reached ? 'reached' : ''}" data-goal="${g.id}">
    ${window.lottie
      ? `<div class="pig-stage lottie"><div class="lot" data-lot="${g.id}" role="img" aria-label="${g.reached ? 'Meta cumplida' : 'Avance de la meta: ' + g.pct.toFixed(0) + '%'}"></div></div>`
      : `<div class="pig-stage"><div class="pig-wrap ${g.reached ? 'done' : ''}" data-pig="${g.id}" data-pct="${g.pct}" style="--s:${scaleFor(prev)}">${pigSvg(g.reached)}</div></div>`}
    <div class="goal-info">
      <div class="card-title-row"><h3>${esc(g.name)}</h3><button class="btn btn-ghost" data-g-edit>Editar</button></div>
      <div class="stat-value">${money(g.saved)} <span class="muted" style="font-size:.6em;font-weight:500">de ${money(g.target)}</span></div>
      <div class="bar ${g.reached ? 'done' : ''}" role="progressbar" aria-valuenow="${g.pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Avance de ${esc(g.name)}"><i style="width:${g.pct}%"></i></div>
      <small class="goal-msg">${g.pct.toFixed(0)}% · ${esc(goalMessage(g))}${g.reached ? '' : ` Faltan ${money(g.remaining)}.`}</small>
      ${g.deadline ? `<small class="muted">${esc(deadlineText(g))}</small>` : ''}
      ${g.place ? `<span class="place">${IC.svg(placeIcon(g))}<span>${esc(placeLabel(g))}</span></span>` : '<button type="button" class="btn btn-ghost place-set" data-g-edit>¿Dónde guardas esta plata? Elegir</button>'}
      <div class="actions"><button class="btn btn-primary" data-g-add>Abonar</button><button class="btn" data-g-out ${g.saved <= 0 ? 'disabled' : ''}>Retirar</button><button class="btn btn-ghost" data-g-hist>Historial</button>${g.reached ? '<button class="btn btn-ghost" data-g-bills>Repetir celebración</button>' : ''}</div>
    </div></article>`;
}

/* Lluvia de billetes desde la ranura del cerdito (sin movimiento si el sistema pide reducir animaciones). */
function throwBills(pigEl) {
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !pigEl) return;
  const r = (pigEl.querySelector('.pig-slot') || pigEl).getBoundingClientRect();
  const ox = r.left + r.width / 2, oy = r.top + r.height / 2;
  const box = document.createElement('div');
  box.className = 'bills';
  box.setAttribute('aria-hidden', 'true');
  const rnd = (a, b) => a + Math.random() * (b - a);
  const tones = ['b1', 'b2', 'b3'];
  for (let i = 0; i < 38; i++) {
    const b = document.createElement('i');
    b.className = 'bill ' + tones[i % 3];
    b.textContent = '$';
    b.style.left = ox + 'px'; b.style.top = oy + 'px';
    b.style.setProperty('--dx', rnd(-320, 320).toFixed(0) + 'px');
    b.style.setProperty('--up', rnd(-300, -120).toFixed(0) + 'px');
    b.style.setProperty('--fall', rnd(180, 420).toFixed(0) + 'px');
    b.style.setProperty('--rot', rnd(-540, 540).toFixed(0) + 'deg');
    b.style.setProperty('--dur', rnd(1.9, 3).toFixed(2) + 's');
    b.style.setProperty('--delay', rnd(0, 0.5).toFixed(2) + 's');
    box.appendChild(b);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 4000);
}

VIEWS.ahorro = async function () {
  const tok = ++S.tok;
  const v = $('#view');
  const head = '<div class="page-head"><h1>Ahorro</h1><div class="tools"><button class="btn btn-primary" id="g-new">+ Nueva meta</button></div></div>';
  v.innerHTML = head + '<div class="loading">Cargando…</div>';
  $('#g-new').addEventListener('click', () => goalModal());
  const [goals] = await Promise.all([api('/savings'), loadMeta().catch(() => {})]);
  if (tok !== S.tok) return;
  v.innerHTML = head + (goals.length
    ? `<p class="muted" style="margin-bottom:12px">Tus metas son personales: nadie más las ve. La animación avanza a medida que te acercas al objetivo (puedes cambiarla en Ajustes).</p><div class="goals">${goals.map(goalCard).join('')}</div>`
    : `<div class="card empty"><h3>Aún no tienes metas de ahorro</h3><p>Ponle nombre y valor a lo que quieres lograr (un viaje, un fondo de emergencia, un celular) y ve abonando. Verás avanzar la animación con cada abono.</p><div class="actions"><button class="btn btn-primary" id="g-new2">Crear mi primera meta</button></div></div>`);
  $('#g-new').addEventListener('click', () => goalModal());
  const n2 = $('#g-new2'); if (n2) n2.addEventListener('click', () => goalModal());
  const byId = new Map(goals.map((g) => [g.id, g]));
  const drop = S.pigDrop, celebrate = S.celebrate;
  S.pigDrop = S.celebrate = null;
  requestAnimationFrame(() => {
    $$('.lot').forEach((el) => {
      const g = byId.get(+el.dataset.lot);
      const fallback = () => { el.outerHTML = `<div class="pig-wrap ${g.reached ? 'done' : ''}" style="--s:${scaleFor(g.pct)}">${pigSvg(g.reached)}</div>`; };
      const job = g.reached && celebrate !== g.id ? lotMeta(el, S.prefs.anim) : lotGoal(el, g, celebrate === g.id);
      job.catch(fallback);
    });
    $$('.pig-wrap[data-pig]').forEach((el) => {
      el.style.setProperty('--s', scaleFor(+el.dataset.pct));
      S.pigs[el.dataset.pig] = +el.dataset.pct;
      if (+el.dataset.pig === drop) { el.classList.add('dropping'); setTimeout(() => el.classList.remove('dropping'), 1400); }
    });
    if (celebrate && !$('.lot')) setTimeout(() => throwBills($(`[data-pig="${celebrate}"]`)), 1000);
  });
  const list = $('.goals');
  if (list) list.addEventListener('click', (e) => {
    const card = e.target.closest('.goal');
    if (!card) return;
    const g = byId.get(+card.dataset.goal);
    const t = (sel) => e.target.closest(sel);
    if (t('[data-g-edit]')) goalModal(g);
    else if (t('[data-g-add]')) entryModal(g, 1);
    else if (t('[data-g-out]')) entryModal(g, -1);
    else if (t('[data-g-hist]')) historyModal(g);
    else if (t('[data-g-bills]')) {
      const lot = $('.lot', card);
      if (lot && lot._anim && !reduceMotion()) lot._anim.goToAndPlay(0, true); else throwBills($('.pig-wrap', card));
    }
  });
};

/* ── Dónde está guardada la plata de una meta, y con qué cuenta se abona o se retira ── */
const placeIcon = (g) => (g.place === 'efectivo' ? 'cash' : g.place === 'bolsillo' ? IC.accIconName({ name: g.place_name, kind: 'billetera' }) : 'coins');
const placeLabel = (g) => (g.place === 'efectivo' ? 'Guardado en efectivo' : g.place === 'bolsillo' ? `En un bolsillo de ${g.place_name || 'una cuenta'}` : `Guardado en ${g.place_name}`);
const placeShort = (g) => (g.place === 'efectivo' ? 'tu efectivo guardado' : g.place === 'bolsillo' ? `bolsillo de ${g.place_name || 'una cuenta'}` : g.place_name);
/** Las metas son personales: solo cuentas propias con plata (ni compartidas, ni deudas, ni tarjetas). */
const cuentasAhorro = (extra) => S.accounts.filter((a) => !a.shared && !esDeuda(a) && a.kind !== 'tarjeta' && (!a.archived || a.id === extra));
const pickAcc = (a, on) => `<button type="button" class="pick ${on ? 'on' : ''}" data-id="${a.id}" aria-pressed="${on}">${accBubble(a)}<span>${esc(accLabel(a))}</span></button>`;
const pickOtro = (val, icon, txt, on) => `<button type="button" class="pick ${on ? 'on' : ''}" data-id="${val}" aria-pressed="${on}"><span class="ico acc">${IC.svg(icon)}</span><span>${txt}</span></button>`;
/** Conecta una cuadrícula de botones con su campo oculto. */
function bindPick(grid, input, onChange) {
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.pick'); if (!b) return;
    input.value = b.dataset.id;
    $$('.pick', grid).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    if (onChange) onChange();
  });
}
/** Cuadrícula «de dónde sale / a dónde entra», con la opción de no tocar ninguna cuenta. */
function accGrid(label, sel, none, noneLabel) {
  return `<div class="field"><span class="lbl">${label}</span><input type="hidden" id="e-acc" value="${sel || ''}"><div class="pickgrid acc" id="e-grid" role="group" aria-label="${label}">
    ${cuentasAhorro().map((a) => pickAcc(a, a.id === sel)).join('')}${none ? pickOtro('', 'swap', noneLabel, !sel) : ''}</div><small id="e-acc-hint"></small></div>`;
}

/** Un movimiento de la lista que en realidad es un abono o un retiro de una meta. */
function savingTxModal(t) {
  const abono = t.amount < 0;
  openSheet(abono ? 'Abono a un ahorro' : 'Retiro de un ahorro', `<div class="card"><div class="kv"><span>${esc(t.description)}<small class="muted" style="display:block">${esc(dayLabel(t.date))}</small></span><b>${signedMoney(t.amount)}</b></div>
      <div class="kv"><span>${abono ? 'Salió de' : 'Entró a'}</span><b>${esc(t.account_name)}</b></div>${t.note ? `<p class="muted" style="margin-top:8px">${esc(t.note)}</p>` : ''}</div>
    <p class="muted" style="margin:12px 0">No cuenta como gasto ni como ingreso. Para cambiarlo, elimínalo y anótalo otra vez desde Ahorro.</p>
    <p class="form-error" id="st-err" role="alert"></p>
    <div class="actions"><button type="button" class="btn btn-danger" id="st-del">Eliminar</button><span class="grow"></span><button type="button" class="btn btn-primary" id="st-go">Ver en Ahorro</button></div>`, (ov) => {
    $('#st-go', ov).addEventListener('click', () => { closeSheet(); location.hash = '#/ahorro'; });
    $('#st-del', ov).addEventListener('click', async () => {
      if (!confirm(abono ? '¿Eliminar este abono? La plata vuelve a la cuenta y se resta de la meta.' : '¿Eliminar este retiro? Se resta de la cuenta y vuelve a la meta.')) return;
      try { await api('/transactions/' + t.id, { method: 'DELETE' }); closeSheet(); toast('Movimiento eliminado'); refresh(); } catch (e) { $('#st-err', ov).textContent = e.message; }
    });
  });
}

/** Al eliminar una meta con plata adentro, se pregunta a qué cuenta vuelve. */
function deleteGoalModal(g) {
  const accs = cuentasAhorro();
  const def = (accs.find((a) => a.id === g.place_account_id) || accs.find((a) => a.kind === (g.place === 'efectivo' ? 'efectivo' : '')) || accs[0] || {}).id;
  const sel = g.loose > 0.005 ? 0 : def;
  openSheet(`Eliminar «${g.name}»`, `<form id="dgf"><p class="muted" style="margin-bottom:12px">Se borran la meta y su historial de abonos. Todavía tiene <b>${money(g.saved)}</b>.</p>
    ${accGrid('¿A dónde vuelve esa plata?', sel, true, 'A ninguna cuenta')}
    ${g.loose > 0.005 ? `<p class="muted" style="margin-bottom:12px">${money(g.loose)} se anotaron sin descontarlos de una cuenta. Si esa plata sigue contada en tu saldo, deja «A ninguna cuenta».</p>` : ''}
    <p class="form-error" id="dg-err" role="alert"></p>
    <div class="actions"><button type="button" class="btn" data-close>Cancelar</button><span class="grow"></span><button class="btn btn-danger">Eliminar meta</button></div></form>`, (ov) => {
    bindPick($('#e-grid', ov), $('#e-acc', ov));
    $('#dgf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const a = $('#e-acc', ov).value;
      const btns = $$('button', ov); btns.forEach((b) => { b.disabled = true; });
      try { await api(`/savings/${g.id}${a ? '?to_account_id=' + a : ''}`, { method: 'DELETE' }); delete S.pigs[g.id]; closeSheet(); toast('Meta eliminada'); refresh(); }
      catch (ex) { btns.forEach((b) => { b.disabled = false; }); $('#dg-err', ov).textContent = ex.message; }
    });
  });
}

function goalModal(g) {
  const editing = !!g;
  const bolsillos = cuentasAhorro(g && g.place_account_id).filter((a) => a.kind !== 'efectivo');
  const lugar = g ? (g.place === 'bolsillo' ? String(g.place_account_id || '') : g.place) : '';
  openSheet(editing ? 'Editar meta' : 'Nueva meta de ahorro', `<form id="gf" novalidate>
    <label class="field">¿Para qué estás ahorrando?<input class="input" id="g-name" maxlength="60" autocomplete="off" placeholder="Ej: Viaje a San Andrés" value="${esc(g ? g.name : '')}" required></label>
    <label class="field">Meta (cuánto quieres juntar)<input class="input" id="g-target" inputmode="decimal" autocomplete="off" placeholder="0" value="${g ? esc(String(g.target)) : ''}" required><small id="g-hint"></small></label>
    <label class="field">Fecha objetivo (opcional)<input class="input" type="date" id="g-deadline" value="${g && g.deadline ? esc(g.deadline) : ''}"></label>
    <div class="field"><span class="lbl">¿Dónde vas a guardar la plata?</span><input type="hidden" id="g-place" value="${esc(lugar)}"><div class="pickgrid acc" id="g-places" role="group" aria-label="Dónde se guarda">
      ${pickOtro('efectivo', 'cash', 'En efectivo', lugar === 'efectivo')}
      ${bolsillos.map((a) => `<button type="button" class="pick ${lugar === String(a.id) ? 'on' : ''}" data-id="${a.id}" aria-pressed="${lugar === String(a.id)}">${accBubble(a)}<span>Bolsillo de ${esc(accLabel(a))}</span></button>`).join('')}
      ${pickOtro('otro', 'coins', 'Otro lugar', lugar === 'otro')}</div></div>
    <label class="field" id="g-other-box" ${lugar === 'otro' ? '' : 'hidden'}>¿Cuál?<input class="input" id="g-other" maxlength="60" autocomplete="off" placeholder="Ej: CDT, cooperativa, alcancía" value="${esc(g && g.place === 'otro' ? g.place_name : '')}"></label>
    <p class="form-error" id="g-err" role="alert"></p>
    <div class="actions">${editing ? '<button type="button" class="btn btn-danger" id="g-del">Eliminar</button>' : ''}<span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    const err = (m) => { $('#g-err', ov).textContent = m; };
    const target = $('#g-target', ov);
    const hint = () => { const n = parseMoney(target.value); $('#g-hint', ov).textContent = target.value.trim() ? (n === null ? 'Escribe solo números' : '= ' + money(Math.abs(n))) : ''; };
    target.addEventListener('input', hint); hint();
    bindPick($('#g-places', ov), $('#g-place', ov), () => { $('#g-other-box', ov).hidden = $('#g-place', ov).value !== 'otro'; });
    if (editing) $('#g-del', ov).addEventListener('click', async () => {
      if (g.saved > 0.005) { deleteGoalModal(g); return; }
      if (!confirm('¿Eliminar esta meta y todo su historial de abonos?')) return;
      try { await api('/savings/' + g.id, { method: 'DELETE' }); delete S.pigs[g.id]; closeSheet(); toast('Meta eliminada'); refresh(); } catch (e) { err(e.message); }
    });
    $('#gf', ov).addEventListener('submit', async (e) => {
      e.preventDefault(); err('');
      const name = $('#g-name', ov).value.trim(), n = parseMoney(target.value);
      if (!name) { err('Ponle un nombre a la meta'); return; }
      if (/[<>]/.test(name)) { err('No uses los signos < o > en los nombres'); return; }
      if (n === null || n <= 0) { err('Escribe una meta mayor que cero'); return; }
      const body = { name, target: n, deadline: $('#g-deadline', ov).value || null };
      const p = $('#g-place', ov).value, otro = $('#g-other', ov).value.trim();
      if (p === 'otro' && !otro) { err('Escribe dónde guardas este ahorro'); return; }
      if (/[<>]/.test(otro)) { err('No uses los signos < o > en los nombres'); return; }
      body.place = /^\d+$/.test(p) ? 'bolsillo' : p;
      body.place_account_id = body.place === 'bolsillo' ? +p : null;
      body.place_name = p === 'otro' ? otro : '';
      try { await api(editing ? '/savings/' + g.id : '/savings', { method: editing ? 'PUT' : 'POST', body }); closeSheet(); toast('Meta guardada'); refresh(); } catch (ex) { err(ex.message); }
    });
  });
}

function entryModal(g, dir) {
  const out = dir < 0;
  const accs = cuentasAhorro();
  const last = store.get('ahorroAcc:' + g.id);   // la última cuenta usada con esta meta
  const prefer = [accs.find((a) => String(a.id) === last), accs.find((a) => a.id === g.place_account_id), accs.find((a) => g.place === 'efectivo' && a.kind === 'efectivo'), accs.find((a) => a.id === +store.get('lastAcc')), accs[0]].find(Boolean);
  // Lo que se ahorró sin descontarlo de una cuenta puede seguir en el saldo: al retirarlo, por defecto no se suma otra vez.
  const sel = last === '' || (out && g.loose > 0.005) || !prefer ? 0 : prefer.id;
  openSheet(out ? `Retirar de «${g.name}»` : `Abonar a «${g.name}»`, `<form id="ef" novalidate>
    <label class="field">Monto<input class="input" id="e-amount" inputmode="decimal" autocomplete="off" placeholder="0" required><small id="e-hint">${out ? 'Disponible: ' + money(g.saved) : 'Te faltan ' + money(g.remaining)}</small></label>
    ${out && g.place ? `<p class="place">${IC.svg(placeIcon(g))}<span>Sale de: ${esc(placeShort(g))}</span></p>` : ''}
    ${accGrid(out ? '¿A dónde entra la plata?' : '¿De dónde sale la plata?', sel, true, 'No mover cuentas')}
    ${out && g.loose > 0.005 ? `<p class="muted" style="margin-bottom:12px;font-size:13.5px">${money(g.loose)} de esta meta se anotaron sin descontarlos de una cuenta. Si esa plata sigue contada en tu saldo, deja «No mover cuentas».</p>` : ''}
    ${!out && g.place ? `<p class="place">${IC.svg(placeIcon(g))}<span>Entra a: ${esc(placeShort(g))}</span></p>` : ''}
    <label class="field">Fecha<input class="input" type="date" id="e-date" value="${today()}" required></label>
    <label class="field">Nota (opcional)<input class="input" id="e-note" maxlength="200" autocomplete="off" placeholder="${out ? 'Ej: Imprevisto' : 'Ej: Prima de junio'}"></label>
    <p class="form-error" id="e-err" role="alert"></p>
    <div class="actions"><span class="grow"></span><button class="btn btn-primary">${out ? 'Retirar' : 'Abonar'}</button></div></form>`, (ov) => {
    const err = (m) => { $('#e-err', ov).textContent = m; };
    const saldo = () => {
      const a = accs.find((x) => x.id === +$('#e-acc', ov).value);
      const n = Math.abs(parseMoney($('#e-amount', ov).value) || 0), fin = a ? a.balance + (out ? n : -n) : 0;
      const h = $('#e-acc-hint', ov);
      h.textContent = !a ? (out ? 'Se resta de la meta, pero no se suma a ninguna cuenta.' : 'Se suma a la meta, pero no se descuenta de ninguna cuenta.')
        : n ? `${accLabel(a)} quedará en ${fin < 0 ? '−' : ''}${money(Math.abs(fin))}` : `En ${accLabel(a)} tienes ${a.balance < 0 ? '−' : ''}${money(Math.abs(a.balance))}`;
      h.classList.toggle('over', !!a && !out && n > 0 && fin < 0);
    };
    bindPick($('#e-grid', ov), $('#e-acc', ov), saldo);
    $('#e-amount', ov).addEventListener('input', saldo); saldo();
    $('#ef', ov).addEventListener('submit', async (e) => {
      e.preventDefault(); err('');
      const n = parseMoney($('#e-amount', ov).value);
      if (n === null || Math.abs(n) < 0.01) { err('Escribe un monto válido'); return; }
      if (out && Math.abs(n) > g.saved + 0.005) { err('No puedes retirar más de lo que has ahorrado'); return; }
      const btns = $$('button', ov); btns.forEach((b) => { b.disabled = true; });
      try {
        const res = await api(`/savings/${g.id}/entries`, { method: 'POST', body: { amount: out ? -Math.abs(n) : Math.abs(n), date: $('#e-date', ov).value || null, note: $('#e-note', ov).value.trim(), account_id: +$('#e-acc', ov).value || null } });
        store.set('ahorroAcc:' + g.id, $('#e-acc', ov).value);
        closeSheet();
        S.pigDrop = out ? null : g.id;
        S.celebrate = res.just_reached ? g.id : null;
        toast(res.just_reached ? '¡Meta cumplida! 🎉' : out ? 'Retiro registrado' : 'Abono registrado');
        refresh();
      } catch (ex) { btns.forEach((b) => { b.disabled = false; }); err(ex.message); }
    });
  });
}

/** Ponerle cuenta a un abono o retiro que se anotó sin ella. */
function linkEntryModal(g, x) {
  const abono = x.amount > 0, accs = cuentasAhorro();
  if (!accs.length) { toast('Primero crea una cuenta en Más', true); return; }
  openSheet(abono ? '¿De dónde salió este abono?' : '¿A dónde entró este retiro?', `<form id="lf"><p class="muted" style="margin-bottom:12px">${signedMoney(x.amount)} · ${esc(dayLabel(x.date))}. ${abono ? 'Se descontará del saldo de la cuenta que elijas.' : 'Se sumará al saldo de la cuenta que elijas.'}</p>
    ${accGrid('Cuenta', accs[0].id, false)}
    <p class="form-error" id="l-err" role="alert"></p>
    <div class="actions"><span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    bindPick($('#e-grid', ov), $('#e-acc', ov));
    $('#lf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api(`/savings/${g.id}/entries/${x.id}/account`, { method: 'PUT', body: { account_id: +$('#e-acc', ov).value } }); closeSheet(); toast('Cuenta guardada'); refresh(); } catch (ex) { $('#l-err', ov).textContent = ex.message; }
    });
  });
}

async function historyModal(g) {
  let entries;
  try { entries = await api(`/savings/${g.id}/entries`); } catch (e) { toast(e.message, true); return; }
  openSheet(`Historial · ${g.name}`, entries.length
    ? `<div class="card list flush" id="hist">${entries.map((x) => `<div class="row" style="cursor:default"><span class="row-main"><span class="row-title">${esc(x.note || (x.amount > 0 ? 'Abono' : 'Retiro'))}</span><span class="row-sub">${esc(dayLabel(x.date))}${x.account_name ? ` · ${x.amount > 0 ? 'salió de' : 'entró a'} ${esc(x.account_name)}` : ''}</span>${x.tx_id ? '' : `<button type="button" class="linkish" data-link="${x.id}">Sin cuenta · elegir</button>`}</span><span class="amt ${x.amount > 0 ? 'pos' : ''}">${signedMoney(x.amount)}</span><button class="icon-btn" data-del="${x.id}" aria-label="Quitar este registro">✕</button></div>`).join('')}</div>`
    : '<p class="muted">Todavía no hay abonos en esta meta.</p>', (ov) => {
    const box = $('#hist', ov);
    if (box) box.addEventListener('click', async (e) => {
      const l = e.target.closest('[data-link]');
      if (l) { linkEntryModal(g, entries.find((x) => x.id === +l.dataset.link)); return; }
      const b = e.target.closest('[data-del]');
      if (!b || !confirm(entries.find((x) => x.id === +b.dataset.del).tx_id ? '¿Quitar este registro? El saldo de la cuenta también vuelve a como estaba.' : '¿Quitar este registro?')) return;
      try { await api(`/savings/${g.id}/entries/${b.dataset.del}`, { method: 'DELETE' }); closeSheet(); toast('Registro eliminado'); refresh(); } catch (ex) { toast(ex.message, true); }
    });
  });
}

/* ════════════════ AJUSTES ════════════════ */
const isOwner = () => !!S.me && S.me.role === 'owner';
function accLabel(a) { return a.name + (a.members && a.members.length > 1 ? ' · compartida' : ''); }
function accSub(a, withCount) {
  const parts = [KIND_LABEL[a.kind] || a.kind];
  if (withCount) parts.push(`${a.tx_count} movimientos`);
  const members = a.members || [];
  if (a.my_role === 'member') {
    const o = members.find((m) => m.role === 'owner');
    parts.push(`compartida por ${o ? o.name : 'otra persona'}`);
  } else {
    const others = members.filter((m) => m.user_id !== (S.me && S.me.id));
    if (others.length) parts.push(`compartida con ${others.map((m) => m.name).join(', ')}`);
  }
  return parts.join(' · ');
}
function fmtExpires(s) {
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long' });
}
async function copyText(el) {
  const text = el.value;
  try { await navigator.clipboard.writeText(text); toast('Copiado'); return; } catch { /* sin permiso o sin HTTPS */ }
  try {
    el.focus(); el.select();
    if (document.execCommand('copy')) { toast('Copiado'); return; }
  } catch { /* nada */ }
  toast('Selecciónalo y cópialo a mano', true);
}

/** Muestra el link y el código de una invitación recién creada (el código no se vuelve a mostrar). */
function showInvite(inv, { title, intro }) {
  const link = `${location.origin}/#/unirse?code=${inv.code}`;
  openSheet(title, `<p class="muted" style="margin-bottom:14px">${esc(intro)} Sirve <b>una sola vez</b> y vence el ${esc(fmtExpires(inv.expires_at))}.</p>
    <label class="field">Link<input class="input" id="iv-link" readonly value="${esc(link)}"></label>
    <div class="actions" style="margin:-4px 0 14px"><button type="button" class="btn" data-copy="#iv-link">Copiar link</button></div>
    <label class="field">O el código, para escribirlo a mano<input class="input code" id="iv-code" readonly value="${esc(inv.code)}"></label>
    <div class="actions" style="margin:-4px 0 6px"><button type="button" class="btn" data-copy="#iv-code">Copiar código</button><span class="grow"></span><button type="button" class="btn btn-primary" data-close>Listo</button></div>
    <p class="muted" style="font-size:13px;margin-top:10px">El código solo se muestra ahora. Si lo pierdes, revoca la invitación y crea otra.</p>`, (ov) => {
    $$('[data-copy]', ov).forEach((b) => b.addEventListener('click', () => copyText($(b.dataset.copy, ov))));
  });
}
async function createInvite(body, opts) {
  try {
    const inv = await api('/invites', { method: 'POST', body });
    await route(); // refresca la lista de pendientes que queda detrás
    showInvite(inv, opts);
  } catch (e) { toast(e.message, true); }
}

function joinModal() {
  openSheet('Unirme a una cuenta compartida', `<form id="jf">
    <p class="muted" style="margin-bottom:12px">Pega el link o escribe el código que te envió quien comparte la cuenta. Verás su saldo y movimientos, y podrás anotar los tuyos. Tus otras cuentas siguen siendo privadas.</p>
    <label class="field">Link o código<input class="input code" id="j-code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX" required></label>
    <p class="form-error" id="j-err" role="alert"></p>
    <div class="actions"><span class="grow"></span><button class="btn btn-primary">Unirme</button></div></form>`, (ov) => {
    $('#jf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await api('/invites/redeem', { method: 'POST', body: { code: $('#j-code', ov).value.trim() } });
        closeSheet(); toast(`Ahora ves la cuenta «${r.account_name}»`);
        await loadMeta(); route();
      } catch (ex) { $('#j-err', ov).textContent = ex.message; }
    });
  });
}

/** Pantalla a la que lleva un link de invitación estando con sesión iniciada. */
VIEWS.unirse = async function (params) {
  S.tok++;
  const code = params.get('code') || '';
  const v = $('#view');
  v.innerHTML = pageHead('Unirme a una cuenta') + '<div class="loading">Revisando el código…</div>';
  bindHead(() => {});
  let chk;
  try { chk = await api('/invites/check?code=' + encodeURIComponent(code)); } catch (e) {
    v.innerHTML = pageHead('Unirme a una cuenta') + `<div class="card err-card" role="alert">${esc(e.message)}</div><div class="actions"><a class="btn" href="#/ajustes">Ir a Ajustes</a></div>`;
    bindHead(() => {});
    return;
  }
  if (chk.kind !== 'account') {
    v.innerHTML = pageHead('Unirme a una cuenta') + `<div class="card"><h3>Este link es para crear un usuario nuevo</h3><p class="muted">Ya tienes sesión iniciada, así que no hace falta. Si querías entrar con otro usuario, cierra sesión primero.</p><div class="actions"><a class="btn" href="#/resumen">Ir al resumen</a></div></div>`;
    bindHead(() => {});
    return;
  }
  v.innerHTML = pageHead('Unirme a una cuenta') + `<div class="card"><h3>${esc(chk.inviter)} te invita a la cuenta «${esc(chk.account_name)}»</h3>
    <p style="margin:6px 0 4px">Podrás ver su saldo y todos sus movimientos, y anotar los tuyos. Tus otras cuentas siguen siendo privadas.</p>
    <p class="form-error" id="un-err" role="alert"></p>
    <div class="actions"><button class="btn btn-primary" id="un-yes">Unirme a la cuenta</button><a class="btn" href="#/resumen">Ahora no</a></div></div>`;
  bindHead(() => {});
  $('#un-yes').addEventListener('click', async () => {
    try {
      const r = await api('/invites/redeem', { method: 'POST', body: { code } });
      await loadMeta();
      toast(`Ahora ves la cuenta «${r.account_name}»`);
      location.hash = '#/resumen';
    } catch (e) { $('#un-err').textContent = e.message; }
  });
};

VIEWS.apariencia = async function () {
  S.tok++;
  const v = $('#view'), p = S.prefs;
  const TABS = [['temas', 'Temas'], ['letra', 'Letra'], ['forma', 'Forma'], ['menu', 'Menú'], ['ahorro', 'Ahorro']];
  const titulo = (t) => `<div class="group-title" style="padding-left:0">${t}</div>`;
  const opciones = (key, lista, cls = 'themeseg') => `<div class="${cls}" role="group" data-key="${key}">${lista.map(([k, n]) => `<button type="button" data-val="${k}" aria-pressed="${p[key] === k}">${n}</button>`).join('')}</div>`;
  const mio = (m) => p.palette === 'propia' && mismosColores(m, p.custom);
  const cuerpo = {
    temas: () => `${titulo('Claro u oscuro')}${opciones('mode', MODES)}
      ${titulo('Mis temas')}<div class="palettes" id="mios">${p.mine.map((m, i) => `<div class="pal-wrap"><button type="button" class="pal" data-mio="${i}" aria-pressed="${mio(m)}">${muestras(m)}<b>${esc(m.name)}</b></button><button type="button" class="linkish" data-edit="${i}" aria-label="Editar ${esc(m.name)}">Editar</button></div>`).join('')}
        ${p.mine.length < MAX_TEMAS ? '<button type="button" class="pal pal-propia" id="nuevo-tema"><b>+ Crear un tema</b><span class="muted" style="font-size:13px">Con tus colores</span></button>' : ''}</div>
      ${titulo('Con versión clara y oscura')}<div class="palettes">${PALETTES.map(([k, n, c]) => `<button type="button" class="pal" data-pal="${k}" aria-pressed="${p.palette === k}"><span class="sw">${c.map((x) => `<i style="background:${x}"></i>`).join('')}</span><b>${n}</b></button>`).join('')}</div>
      ${titulo('Más temas')}<div class="palettes">${TEMAS.map((t) => `<button type="button" class="pal pal-tema" data-pal="${t[0]}" aria-pressed="${p.palette === t[0]}"><span class="pal-banda" style="background:${t[3]}">${[t[2], t[4], t[5]].map((x) => `<i style="background:${x}"></i>`).join('')}</span><b>${t[1]}</b></button>`).join('')}</div>`,
    letra: () => `${titulo('Tipo de letra')}<div class="palettes fuentes" role="group" data-key="font">${FONTS.map(([k, n]) => `<button type="button" class="pal" data-val="${k}" data-f="${k}" aria-pressed="${p.font === k}"><b>${n}</b><span>$ 85.000</span></button>`).join('')}</div>
      ${titulo('Tamaño')}${opciones('size', SIZES)}`,
    forma: () => `${titulo('Esquinas')}${opciones('corners', CORNERS)}${titulo('Botones')}${opciones('btns', BTNS, 'themeseg envuelve')}${titulo('Espacio')}${opciones('dense', DENSE)}
      ${titulo('Efectos')}${EFECTOS.map(([k, n, max]) => `<label class="rango"><span>${n}<output data-o="${k}">${Math.round((p[k] / max) * 100)}%</output></span><input type="range" min="0" max="${max}" step="1" value="${p[k]}" data-r="${k}"></label>`).join('')}`,
    menu: () => `${titulo('Menú de abajo')}${opciones('menu', MENUS)}`,
    ahorro: () => `${titulo('Animación del ahorro')}<div class="anims" id="anims">${Object.entries(ANIMS).map(([k, n]) => `<button type="button" class="anim-opt" data-anim="${k}" aria-pressed="${p.anim === +k}"><div class="lot-prev" data-prev="${k}"></div><b>${n}</b></button>`).join('')}</div>`,
  };
  destroyLots();
  v.innerHTML = pageHead('Apariencia') + `<a class="btn btn-ghost volver" href="#/ajustes">‹ Volver a Más</a>
    <div class="look"><div class="look-mini" id="mini"></div><div class="card"><div class="look-tabs" role="group" aria-label="Qué cambiar">${TABS.map(([k, n]) => `<button type="button" class="chip" data-look="${k}" aria-pressed="${S.look === k}">${n}</button>`).join('')}</div>
      <div id="look-body">${cuerpo[S.look]()}</div>
      <p class="muted" style="margin-top:14px;font-size:13.5px">Se guarda solo en tu usuario y te acompaña en cualquier dispositivo.</p></div></div>`;
  bindHead(() => {});
  montarMini($('#mini'));
  const marcar = (b, sel) => $$(sel).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  $('.look-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-look]'); if (b) { S.look = b.dataset.look; VIEWS.apariencia(); } });
  $('#look-body').addEventListener('click', (e) => {
    const t = (sel) => e.target.closest(sel);
    let b;
    if ((b = t('[data-edit]'))) temaModal(+b.dataset.edit);
    else if (t('#nuevo-tema')) temaModal();
    else if ((b = t('[data-mio]'))) {
      const { name, ...custom } = S.prefs.mine[+b.dataset.mio];
      savePrefs({ palette: 'propia', custom, mode: modoPara(custom, modoLibre()) });
    } else if ((b = t('[data-pal]'))) {
      const tema = temaDe(b.dataset.pal);   // cada tema se estrena en su modo; luego se puede cambiar arriba
      savePrefs({ palette: b.dataset.pal, mode: tema ? tema[7] : modoLibre() });
    } else if ((b = t('[data-anim]'))) savePrefs({ anim: +b.dataset.anim });
    else if ((b = t('[data-val]'))) savePrefs({ [b.closest('[data-key]').dataset.key]: b.dataset.val });
    if (!b || b.dataset.edit) return;
    if (b.dataset.val) marcar(b, `[data-key="${b.closest('[data-key]').dataset.key}"] [data-val]`);
    else if (b.dataset.anim) marcar(b, '[data-anim]');
    else { marcar(b, '[data-pal], [data-mio]'); $$('[data-key="mode"] [data-val]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.val === S.prefs.mode))); }
  });
  $$('[data-r]').forEach((r) => {
    const k = r.dataset.r;
    r.addEventListener('input', () => { $(`[data-o="${k}"]`).textContent = Math.round((r.value / r.max) * 100) + '%'; pintar({ ...S.prefs, [k]: +r.value }); });
    r.addEventListener('change', () => savePrefs({ [k]: +r.value }));
  });
  if (window.lottie) $$('.lot-prev').forEach((el) => { lotLoad(el, 'ahorrando', +el.dataset.prev).then((a) => { if (a) a.goToAndStop(200, true); }).catch(() => {}); });
};

VIEWS.ajustes = async function () {
  const tok = ++S.tok;
  const v = $('#view');
  v.innerHTML = pageHead('Ajustes') + '<div class="loading">Cargando…</div>';
  const owner = isOwner();
  const sinRed = (vacio) => (e) => { if (e.offline) return vacio; throw e; };   // sin conexión, lo demás de Ajustes sí abre
  const [rules, users, invites, bk, reg] = await Promise.all([
    api('/rules').catch(sinRed([])), owner ? api('/users').catch(sinRed([])) : Promise.resolve([]), api('/invites').catch(sinRed([])), owner ? api('/backup').catch(sinRed(null)) : Promise.resolve(null),
    owner ? api('/settings/registro-abierto').catch(() => ({ open: false })) : Promise.resolve({ open: false }), loadMeta(),
  ]);
  const regAbierto = !!reg.open;
  if (tok !== S.tok) return;
  const act = S.accounts.filter((a) => !a.archived), arch = S.accounts.filter((a) => a.archived);
  const accRow = (a) => `<button class="row" data-acc="${a.id}">${accBubble(a)}<span class="row-main"><span class="row-title">${esc(a.name)}${a.archived ? ' (archivada)' : ''}</span><span class="row-sub">${esc(accSub(a, true))}</span></span><span class="amt">${a.balance < 0 ? '−' : ''}${money(Math.abs(a.balance))}</span></button>`;
  const catRow = (c) => (owner
    ? `<button class="row" data-cat="${c.id}"><i class="dot" style="background:${esc(safeColor(c.color))}"></i><span class="row-main"><span class="row-title">${esc(c.name)}</span></span><span class="muted">Editar</span></button>`
    : `<div class="row" style="cursor:default"><i class="dot" style="background:${esc(safeColor(c.color))}"></i><span class="row-main"><span class="row-title">${esc(c.name)}</span></span></div>`);
  const catGroup = (kind, title) => `<div class="group-title">${title}</div>${S.cats.filter((c) => c.kind === kind).map(catRow).join('')}`;
  const userInvites = invites.filter((i) => i.kind === 'user');

  const people = owner ? `<div class="card flush"><div class="card-title-row" style="padding:16px 16px 0"><h3>Personas</h3><button class="btn btn-primary" id="inv-user">+ Invitar persona</button></div>
      <p class="muted" style="padding:0 16px 8px;font-size:13.5px">Cada persona entra con su propio usuario y tiene sus finanzas privadas. Solo comparten las cuentas que decidan compartir.</p>
      ${users.map((u) => `<div class="row" style="cursor:default"><i class="dot" style="background:${u.disabled ? 'var(--line)' : 'var(--accent)'}"></i><span class="row-main"><span class="row-title">${esc(u.display_name)}${u.role === 'owner' ? ' · propietario' : ''}${u.disabled ? ' · desactivado' : ''}</span><span class="row-sub">@${esc(u.username)}${u.email ? ' · ' + esc(u.email) : ' · sin correo'}</span></span>
        <span class="row-actions">${u.role === 'owner' ? '' : `<button class="btn btn-ghost" data-reset="${u.id}">Nueva contraseña</button><button class="btn btn-ghost" data-toggle="${u.id}" data-off="${u.disabled ? 0 : 1}">${u.disabled ? 'Activar' : 'Desactivar'}</button>`}</span></div>`).join('')}
      ${userInvites.length ? `<div class="group-title">Invitaciones pendientes</div>${userInvites.map((i) => `<div class="rule-row"><span class="grow muted">Invitación de usuario nuevo · vence el ${esc(fmtExpires(i.expires_at))}</span><button class="btn btn-ghost" data-inv-del="${i.id}">Revocar</button></div>`).join('')}` : ''}</div>` : '';

  const fold = (id, title, body, extra = '') => `<details class="card flush fold" id="fold-${id}" ${S.open.has(id) ? 'open' : ''}><summary><h3>${title}</h3>${extra}</summary>${body}</details>`;
  const pad = 'padding:0 16px 14px;font-size:13.5px';
  const menuRow = (href, icon, title, sub, id) => `<${href ? `a href="${href}"` : `button type="button" id="${id}"`} class="row"><span class="mi">${icon}</span><span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span><span class="chev" aria-hidden="true">›</span></${href ? 'a' : 'button'}>`;

  v.innerHTML = pageHead('Más') + `<div id="set-root" class="more-page">
    <div class="card flush menu">
      ${menuRow('#/importar', ICON.importar, 'Importar extracto del banco', 'Sube el archivo y la app anota todo por ti')}
      ${menuRow('#/extractos', ICON.movimientos, 'Extractos que ya subiste', 'La lista por mes, y deshacer una importación')}
      ${menuRow('#/presupuestos', ICON.presupuestos, 'Topes de gasto', 'Cuánto quieres gastar al mes en cada cosa')}
      ${menuRow('#/apariencia', '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.5-1.3-1.7-1.3-2.9 0-.8.7-1.3 1.5-1.3H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z"/><path d="M7.5 12h.01M10 7.8h.01M15 7.8h.01"/></svg>', 'Apariencia', 'Temas, colores, letra, forma y menú')}
      ${puedeBoton() ? menuRow('', '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/></svg>', 'Anotar desde la pantalla de inicio', 'Pone un botón de gasto e ingreso en tu celular', 'poner-boton') : ''}
      ${menuRow('', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01"/></svg>', '¿Cómo funciona?', 'Una guía de un minuto', 'help')}
    </div>
    ${fold('acc', 'Mis cuentas', `<p class="muted" style="${pad}">Son los lugares de donde sale o entra tu plata: efectivo, Nequi, tu banco…</p>
      ${act.map(accRow).join('')}${arch.length ? `<div class="group-title">Archivadas</div>${arch.map(accRow).join('')}` : ''}
      <div class="actions" style="padding:8px 16px 16px"><button class="btn btn-primary" id="add-acc">+ Nueva cuenta</button><button class="btn" id="join-acc">Unirme con código</button></div>`, `<span class="count">${act.length}</span>`)}
    ${owner ? fold('people', 'Personas', `<p class="muted" style="${pad}">Cada persona entra con su propio usuario y sus finanzas son privadas. Solo comparten las cuentas que ellas decidan compartir.</p>
      ${users.map((u) => `<div class="row" style="cursor:default"><i class="dot" style="background:${u.disabled ? 'var(--line)' : 'var(--accent)'}"></i><span class="row-main"><span class="row-title">${esc(u.display_name)}${u.role === 'owner' ? ' · tú (administrador)' : ''}${u.disabled ? ' · desactivado' : ''}</span><span class="row-sub">@${esc(u.username)}${u.email ? ' · ' + esc(u.email) : ''}</span></span>
        <span class="row-actions">${u.role === 'owner' ? '' : `<button class="btn btn-ghost" data-reset="${u.id}">Nueva contraseña</button><button class="btn btn-ghost" data-toggle="${u.id}" data-off="${u.disabled ? 0 : 1}">${u.disabled ? 'Activar' : 'Desactivar'}</button>`}</span></div>`).join('')}
      ${userInvites.length ? `<div class="group-title">Invitaciones pendientes</div>${userInvites.map((i) => `<div class="rule-row"><span class="grow muted">Persona nueva · vence el ${esc(fmtExpires(i.expires_at))}</span><button class="btn btn-ghost" data-inv-del="${i.id}">Revocar</button></div>`).join('')}` : ''}
      <div class="actions" style="padding:8px 16px 16px"><button class="btn btn-primary" id="inv-user">+ Invitar a una persona</button></div>
      <hr class="sep" style="margin:0 16px">
      <div class="kv" style="padding:12px 16px 16px"><span>Cualquiera puede crear su usuario<small class="muted" style="display:block;font-weight:400">${regAbierto ? 'Activado: quien alcance tu servidor puede registrarse sin invitación. Como solo se llega por tu red de Tailscale, basta con que agregues a la persona ahí.' : 'Desactivado: solo entra quien reciba una invitación tuya.'}</small></span>
        <button type="button" class="btn" id="reg-toggle">${regAbierto ? 'Desactivar' : 'Activar'}</button></div>`, `<span class="count">${users.length}</span>`) : ''}
    ${fold('sc', 'Atajos rápidos', `<p class="muted" style="${pad}">Gastos que repites siempre. Aparecen en Inicio y con un toque quedan anotados con la fecha de hoy; el aviso te deja deshacerlo.</p>
      ${S.shortcuts.map((x) => `<div class="row" style="cursor:default">${catBubble({ name: x.category_name, color: x.category_color, icon: x.category_icon, kind: 'gasto' })}
        <span class="row-main"><span class="row-title">${esc(x.label)}</span><span class="row-sub">${money(x.amount)} · ${esc(x.category_name || 'sin categoría')} · ${esc(x.account_name)}</span></span>
        <span class="row-actions"><button class="btn btn-ghost" data-sc-edit="${x.id}">Cambiar</button><button class="icon-btn" data-sc-del="${x.id}" aria-label="Borrar atajo ${esc(x.label)}">✕</button></span></div>`).join('')
        || `<p class="muted" style="${pad}">Todavía no tienes atajos.</p>`}
      <div class="actions" style="padding:8px 16px 16px"><button class="btn btn-primary" id="add-sc">+ Nuevo atajo</button></div>`, `<span class="count">${S.shortcuts.length}</span>`)}
    ${fold('cats', 'Categorías', `${owner ? '' : `<p class="muted" style="${pad}">Son las mismas para todos. Puedes crear las que necesites; solo el administrador puede editarlas o borrarlas.</p>`}
      ${catGroup('gasto', 'Gastos')}${catGroup('ingreso', 'Ingresos')}${catGroup('transferencia', 'Transferencias entre tus cuentas (no cuentan como ingreso ni gasto)')}
      <div class="actions" style="padding:8px 16px 16px"><button class="btn" id="add-cat">+ Nueva categoría</button></div>`)}
    ${fold('rules', 'Categorías automáticas', `<p class="muted" style="${pad}">Si la descripción contiene cierto texto, la app le pone la categoría sola. Por ejemplo: «rappi» → Domicilios.</p>
      ${rules.map((r) => `<div class="rule-row"><span class="grow">si dice <code>${esc(r.pattern)}</code> → <i class="dot" style="background:${esc(r.category_color)}"></i> ${esc(r.category_name)}</span><button class="icon-btn" data-rule-del="${r.id}" aria-label="Borrar regla ${esc(r.pattern)}">✕</button></div>`).join('') || '<p class="muted" style="padding:8px 16px">Sin reglas todavía.</p>'}
      <form class="inline-form" id="rule-form"><input class="input" id="r-pat" placeholder="Texto, ej: rappi" maxlength="100" required minlength="2" aria-label="Texto a buscar">
        <select class="select" id="r-cat" aria-label="Categoría">${S.cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
        <button class="btn btn-primary">Agregar</button></form>
      <div class="actions" style="padding:0 16px 16px"><button class="btn" id="rules-apply">Aplicar a movimientos sin categoría</button></div>`, `<span class="count" aria-label="${rules.length} reglas">${rules.length}</span>`)}
    ${bk ? backupCard(bk, fold) : ''}
    ${fold('export', 'Descargar mis datos', `<div style="padding:0 16px 16px"><p class="muted" style="margin-bottom:12px;font-size:13.5px">Un archivo con todos tus movimientos. «Excel» sirve para abrirlo con Excel en español; «CSV» es el formato universal.</p>
      <div class="actions" style="margin:0"><a class="btn" href="/api/export.csv?fmt=excel" download>Todo · Excel</a><a class="btn" href="/api/export.csv?fmt=csv" download>Todo · CSV</a>${hasShared() ? '<a class="btn" href="/api/export.csv?fmt=excel&scope=shared" download>Compartidas · Excel</a>' : ''}<a class="btn" href="/api/export.csv?fmt=excel&month=${S.month}" download>${monthLabel(S.month)} · Excel</a></div></div>`)}
    ${fold('me', 'Mi usuario', `<div style="padding:0 16px 16px"><form id="me-form"><label class="field">Mi nombre<input class="input" id="me-name" maxlength="60" required value="${esc(S.me.display_name)}"></label>
        <label class="field">Usuario para entrar<input class="input" id="me-user" maxlength="30" required autocapitalize="none" spellcheck="false" value="${esc(S.me.username)}"><small>Si lo cambias, úsalo la próxima vez que entres.</small></label>
        <label class="field">Correo electrónico (opcional)<input class="input" type="email" id="me-email" maxlength="120" autocomplete="email" placeholder="nombre@correo.com" value="${esc(S.me.email || '')}"><small>Si olvidas tu contraseña, quien administra la app verá tu correo y podrá darte una nueva.</small></label>
        <p class="form-error" id="me-err" role="alert"></p>
        <div class="actions" style="margin:0"><button class="btn">Guardar</button></div></form>
      <hr class="sep">
      ${APP_MODE ? `<div class="kv"><span>Servidor<small class="muted" style="display:block;font-weight:400">Esta app está conectada a ${esc(location.host)}.</small></span>
        <button type="button" class="btn" id="srv-cfg">Cambiar</button></div>
      <hr class="sep">` : ''}
      <div class="kv"><span>PIN al abrir la app<small class="muted" style="display:block;font-weight:400">${hayPin() ? 'Activado: pide 4 dígitos cada vez que abres la app.' : 'Desactivado. Útil sobre todo en el celular.'}</small></span>
        <button type="button" class="btn" id="pin-cfg">${hayPin() ? 'Cambiar o quitar' : 'Poner un PIN'}</button></div>
      <hr class="sep">
      <form id="pw-form"><label class="field">Contraseña actual<input class="input" type="password" id="pw-cur" autocomplete="current-password" required></label>
        <label class="field">Contraseña nueva (mínimo 8 caracteres)<input class="input" type="password" id="pw-new" autocomplete="new-password" minlength="8" required></label>
        <p class="form-error" id="pw-err" role="alert"></p>
        <div class="actions" style="margin:0"><button class="btn">Cambiar contraseña</button></div></form></div>`)}
    <div class="actions" style="justify-content:center;margin-top:6px"><button type="button" class="btn" id="logout">Cerrar sesión</button></div>
  </div>`;
  bindHead(() => {});

  $$('#set-root details.fold').forEach((d) => d.addEventListener('toggle', () => { const id = d.id.replace('fold-', ''); if (d.open) S.open.add(id); else S.open.delete(id); }));
  $('#help').addEventListener('click', helpModal);
  const rt = $('#reg-toggle');
  if (rt) rt.addEventListener('click', async () => {
    const nuevo = !regAbierto;
    if (nuevo && !confirm('¿Permitir que cualquiera que alcance tu servidor cree su usuario, sin invitación?\n\nSolo se llega por tu red de Tailscale, así que en la práctica podrán hacerlo quienes tú agregues a esa red.')) return;
    try { await api('/settings/registro-abierto', { method: 'PUT', body: { open: nuevo } }); toast(nuevo ? 'Cualquiera puede crear su usuario' : 'Solo por invitación'); VIEWS.ajustes(); }
    catch (e) { toast(e.message, true); }
  });
  if ($('#poner-boton')) $('#poner-boton').addEventListener('click', () => {
    if (!window.NummusNativo.ponerBoton()) toast('Tu pantalla de inicio no deja ponerlo desde aquí. Mantén el dedo en un espacio vacío, toca «Widgets» y busca Nummus.', true);
  });
  bindBackup(bk);
  $('#add-acc').addEventListener('click', () => accountModal());
  $('#join-acc').addEventListener('click', () => joinModal());
  $('#add-cat').addEventListener('click', () => categoryModal());
  $('#add-sc').addEventListener('click', () => shortcutModal());
  const invUser = $('#inv-user');
  if (invUser) invUser.addEventListener('click', () => createInvite({ kind: 'user' }, { title: 'Invitar a una persona nueva', intro: 'Con este link o código, la persona podrá crear su propio usuario. Sus finanzas serán privadas.' }));

  // un solo manejador, sobre un contenedor nuevo en cada visita (así no se acumulan)
  $('#set-root').addEventListener('click', async (e) => {
    const t = (s) => e.target.closest(s);
    try {
      if (t('[data-acc]')) accountModal(S.accounts.find((x) => x.id === +t('[data-acc]').dataset.acc));
      else if (t('[data-cat]')) categoryModal(catById(+t('[data-cat]').dataset.cat));
      else if (t('[data-rule-del]')) { await api('/rules/' + t('[data-rule-del]').dataset.ruleDel, { method: 'DELETE' }); VIEWS.ajustes(); }
      else if (t('[data-inv-del]')) { await api('/invites/' + t('[data-inv-del]').dataset.invDel, { method: 'DELETE' }); toast('Invitación revocada'); VIEWS.ajustes(); }
      else if (t('[data-toggle]')) {
        const b = t('[data-toggle]');
        await api('/users/' + b.dataset.toggle, { method: 'PUT', body: { disabled: b.dataset.off === '1' } });
        toast(b.dataset.off === '1' ? 'Usuario desactivado: ya no puede entrar' : 'Usuario activado'); VIEWS.ajustes();
      } else if (t('[data-sc-edit]')) shortcutModal(S.shortcuts.find((x) => x.id === +t('[data-sc-edit]').dataset.scEdit));
      else if (t('[data-sc-del]')) {
        if (confirm('¿Borrar este atajo? Los movimientos que ya anotaste con él se quedan.')) {
          await api('/shortcuts/' + t('[data-sc-del]').dataset.scDel, { method: 'DELETE' });
          await loadMeta(); toast('Atajo borrado'); VIEWS.ajustes();
        }
      } else if (t('[data-reset]')) resetPwModal(users.find((x) => x.id === +t('[data-reset]').dataset.reset));
    } catch (ex) { toast(ex.message, true); }
  });
  $('#rule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/rules', { method: 'POST', body: { pattern: $('#r-pat').value.trim(), category_id: +$('#r-cat').value, apply_existing: true } });
      toast(`Regla guardada · ${r.updated} movimiento${r.updated === 1 ? '' : 's'} actualizado${r.updated === 1 ? '' : 's'}`);
      VIEWS.ajustes();
    } catch (ex) { toast(ex.message, true); }
  });
  $('#rules-apply').addEventListener('click', async () => {
    try { const r = await api('/rules/apply', { method: 'POST' }); toast(`${r.updated} movimiento${r.updated === 1 ? '' : 's'} categorizado${r.updated === 1 ? '' : 's'}`); } catch (ex) { toast(ex.message, true); }
  });
  $('#me-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#me-err').textContent = '';
    try {
      await api('/me', { method: 'PUT', body: { display_name: $('#me-name').value.trim(), username: $('#me-user').value.trim().toLowerCase(), email: $('#me-email').value.trim() } });
      S.me = await api('/me'); renderNavUser(); toast('Datos guardados');
    } catch (ex) { $('#me-err').textContent = ex.message; }
  });
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#pw-err').textContent = '';
    try { sessionToken.set((await api('/auth/password', { method: 'POST', body: { current: $('#pw-cur').value, new: $('#pw-new').value } }) || {}).token); toast('Contraseña actualizada'); $('#pw-form').reset(); } catch (ex) { $('#pw-err').textContent = ex.message; }
  });
  $('#logout').addEventListener('click', cerrarSesion);
  $('#pin-cfg').addEventListener('click', pinModal);
  const srv = $('#srv-cfg');
  if (srv) srv.addEventListener('click', () => {
    if (confirm('¿Conectar esta app a otro servidor? Tendrás que escribir la dirección y entrar de nuevo.')) {
      location.href = 'http://localhost/?reset=1';   // la pantalla de configuración del APK
    }
  });
};

const fmtDT = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }); };
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

function backupCard(bk, fold) {
  const opt = (v, l) => `<option value="${v}" ${bk.freq === v ? 'selected' : ''}>${l}</option>`;
  return fold('backup', 'Copias de seguridad', `<div id="bk-card" style="padding:0 16px 16px">
      <p class="muted" style="margin-bottom:12px;font-size:13.5px">Guarda una copia completa de la base de datos (todos los usuarios) en el servidor, en la carpeta <code>data/backups</code>. Descárgalas de vez en cuando y guárdalas en otro lugar: una copia en el mismo disco no te protege si el disco falla.</p>
      <label class="check" style="margin-bottom:10px"><input type="checkbox" id="bk-on" ${bk.enabled ? 'checked' : ''}> Hacer copias automáticamente</label>
      <div class="row2"><label class="field">Frecuencia<select class="select" id="bk-freq">${opt('daily', 'Cada día')}${opt('weekly', 'Cada semana')}${opt('monthly', 'Cada mes')}</select></label>
        <label class="field">Conservar las últimas<input class="input" type="number" id="bk-keep" min="1" max="60" value="${bk.keep}"></label></div>
      <p class="muted" style="font-size:13.5px;margin-bottom:8px">${bk.last ? 'Última copia: ' + esc(fmtDT(bk.last)) : 'Todavía no hay copias.'}${bk.enabled && bk.next ? ' · Próxima: ' + esc(fmtDT(bk.next)) : ''}</p>
      ${bk.last_error ? `<p class="form-error" role="alert">La última copia automática falló: ${esc(bk.last_error)}</p>` : ''}
      <p class="form-error" id="bk-err" role="alert"></p>
      <div class="actions" style="margin:0 0 8px"><button type="button" class="btn btn-primary" id="bk-save">Guardar</button><button type="button" class="btn" id="bk-run">Hacer una copia ahora</button></div>
      ${bk.backups.length ? `<div class="group-title" style="padding-left:0">Copias guardadas (${bk.backups.length})</div><div class="backup-list">${bk.backups.map((b) => `<div class="rule-row"><span class="grow"><span class="row-title">${esc(fmtDT(b.created))}</span><span class="row-sub"> · ${esc(fmtSize(b.size))}${b.name.includes('-manual') ? ' · manual' : ''}</span></span><a class="btn btn-ghost" href="/api/backup/${encodeURIComponent(b.name)}" download>Descargar</a><button type="button" class="icon-btn" data-bk-del="${esc(b.name)}" aria-label="Eliminar copia">✕</button></div>`).join('')}</div>` : ''}
    </div>`);
}

function bindBackup(bk) {
  if (!bk) return;
  const err = (m) => { $('#bk-err').textContent = m; };
  $('#bk-save').addEventListener('click', async () => {
    err('');
    const keep = parseInt($('#bk-keep').value, 10);
    if (!(keep >= 1 && keep <= 60)) { err('Conservar entre 1 y 60 copias'); return; }
    try { await api('/backup', { method: 'PUT', body: { enabled: $('#bk-on').checked, freq: $('#bk-freq').value, keep } }); toast('Copias configuradas'); VIEWS.ajustes(); } catch (ex) { err(ex.message); }
  });
  $('#bk-run').addEventListener('click', async (e) => {
    err(''); e.target.disabled = true;
    try { await api('/backup/run', { method: 'POST' }); toast('Copia creada'); VIEWS.ajustes(); } catch (ex) { err(ex.message); e.target.disabled = false; }
  });
  $('#bk-card').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-bk-del]');
    if (!b || !confirm('¿Eliminar esta copia?')) return;
    try { await api('/backup/' + encodeURIComponent(b.dataset.bkDel), { method: 'DELETE' }); toast('Copia eliminada'); VIEWS.ajustes(); } catch (ex) { toast(ex.message, true); }
  });
}

function helpModal() {
  openSheet('¿Cómo funciona?', `<ol class="steps help">
    <li><span class="n">1</span><div><b>Crea tus cuentas</b><small>En «Más → Mis cuentas». Una por cada lugar donde tienes plata: efectivo, Nequi, tu banco…</small></div></li>
    <li><span class="n">2</span><div><b>Anota lo que gastas o recibes</b><small>Toca el botón <b>+</b>. Escribes cuánto, qué fue y con qué pagaste.</small></div></li>
    <li><span class="n">3</span><div><b>O importa tu extracto</b><small>Descarga el archivo Excel o CSV desde la app de tu banco y súbelo en «Movimientos → Importar extracto».</small></div></li>
    <li><span class="n">4</span><div><b>Mira en qué se va la plata</b><small>En «Inicio» ves cuánto entró, cuánto salió y en qué categorías.</small></div></li>
    <li><span class="n">5</span><div><b>Ahorra para una meta</b><small>En «Ahorro» pones lo que quieres lograr y vas abonando. El cerdito crece contigo.</small></div></li>
  </ol><div class="actions"><span class="grow"></span><button class="btn btn-primary" data-close>Entendido</button></div>`);
}

function resetPwModal(u) {
  openSheet(`Nueva contraseña para ${u.display_name}`, `<form id="rf">
    <p class="muted" style="margin-bottom:12px">Úsalo si olvidó su contraseña. Escribe una temporal y pásasela por un medio privado; podrá cambiarla en Ajustes. Se cerrarán sus sesiones abiertas.</p>
    <label class="field">Contraseña nueva (mínimo 8)<input class="input" id="r-new" autocomplete="off" minlength="8" required></label>
    <p class="form-error" id="r-err" role="alert"></p>
    <div class="actions"><span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    $('#rf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api(`/users/${u.id}/reset-password`, { method: 'POST', body: { new: $('#r-new', ov).value } }); closeSheet(); toast('Contraseña restablecida'); } catch (ex) { $('#r-err', ov).textContent = ex.message; }
    });
  });
}

async function accountModal(a) {
  const editing = !!a;
  const asMember = editing && a.my_role === 'member';
  let pending = [];
  if (editing && !asMember) { try { pending = (await api('/invites')).filter((i) => i.account_id === a.id); } catch { pending = []; } }
  const creator = editing ? (a.members || []).find((m) => m.role === 'owner') : null;

  const quick = editing ? '' : `<div class="chips" id="a-quick" aria-label="Atajos">${[['Efectivo', 'efectivo'], ['Nequi', 'billetera'], ['Daviplata', 'billetera'], ['Tarjeta de crédito', 'tarjeta'], ['Cuenta de ahorros', 'banco'], ['Préstamo que me hicieron', 'deuda']].map(([n, k]) => `<button type="button" class="chip" data-n="${esc(n)}" data-k="${k}">${esc(n)}</button>`).join('')}</div>`;
  const form = `<form id="af">${quick}
    <label class="field">Nombre<input class="input" id="a-name" maxlength="60" required value="${esc(a ? a.name : '')}" placeholder="Ej: Bancolombia ahorros, Nequi, Efectivo"></label>
    <div class="row2"><label class="field">Tipo<select class="select" id="a-kind">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}" ${a && a.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Saldo inicial<input class="input" id="a-bal" inputmode="decimal" value="${a ? String(a.initial_balance) : '0'}"><small>Lo que había en la cuenta <b>antes</b> del movimiento más viejo que vayas a registrar. Si vas a importar extractos de meses pasados, usa el «saldo anterior» del más viejo, no lo que tienes hoy. En tarjetas, la deuda va en negativo.</small></label></div>
    ${editing ? `<div class="hint-box"><p>Según lo registrado, hoy tendrías <b>${(a.balance < 0 ? '−' : '') + money(Math.abs(a.balance))}</b> en esta cuenta.</p>
      <label class="field" style="margin:8px 0 0">¿No cuadra? Escribe cuánto tienes hoy de verdad<input class="input" id="a-today" inputmode="decimal" autocomplete="off" placeholder="0"></label>
      <div class="actions" style="margin:8px 0 0"><button type="button" class="btn" id="a-fix">Ajustar el saldo inicial</button></div>
      <p class="muted" id="a-fix-msg" style="margin:8px 0 0;font-size:13.5px"></p></div>` : ''}
    ${editing ? `<label class="check" style="margin-bottom:8px"><input type="checkbox" id="a-arch" ${a.archived ? 'checked' : ''}> Archivada (se oculta al anotar movimientos)</label>` : ''}
    <p class="form-error" id="a-err" role="alert"></p>
    <div class="actions">${editing && a.tx_count === 0 ? '<button type="button" class="btn btn-danger" id="a-del">Eliminar</button>' : ''}<span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`;

  const sharing = editing && !asMember ? `<hr class="sep"><h3 class="sub">Compartir esta cuenta</h3>
    <p class="muted" style="font-size:13.5px;margin-bottom:8px">Quien se una verá su saldo y movimientos, y podrá anotar y editar movimientos. Tus otras cuentas siguen siendo privadas. La persona debe tener ya su usuario; si no, invítala primero desde «Personas».</p>
    ${(a.members || []).filter((m) => m.role !== 'owner').map((m) => `<div class="member-row"><span>${esc(m.name)}</span><button type="button" class="btn btn-ghost btn-danger" data-kick="${m.user_id}">Quitar</button></div>`).join('')}
    ${pending.map((i) => `<div class="member-row"><span class="muted">Invitación pendiente · vence el ${esc(fmtExpires(i.expires_at))}</span><button type="button" class="btn btn-ghost" data-revoke="${i.id}">Revocar</button></div>`).join('')}
    <div class="actions"><button type="button" class="btn" id="a-share">+ Invitar con link o código</button></div>` : '';

  const readonly = `<p class="muted" style="margin-bottom:12px">Esta cuenta la compartió ${esc(creator ? creator.name : 'otra persona')} contigo. Puedes ver su saldo y movimientos y anotar los tuyos; solo ${esc(creator ? creator.name : 'quien la creó')} puede cambiarle el nombre o el saldo inicial.</p>
    <div class="kv"><span>Nombre</span><b>${esc(a ? a.name : '')}</b></div>
    <div class="kv"><span>Tipo</span><b>${esc(a ? KIND_LABEL[a.kind] || a.kind : '')}</b></div>
    <div class="kv"><span>Saldo</span><b>${a ? (a.balance < 0 ? '−' : '') + money(Math.abs(a.balance)) : ''}</b></div>
    <div class="kv"><span>Personas con acceso</span><b>${esc((a ? a.members || [] : []).map((m) => m.name).join(', '))}</b></div>
    <div class="actions"><button type="button" class="btn btn-danger" id="a-leave">Salir de esta cuenta</button><span class="grow"></span><button type="button" class="btn" data-close>Cerrar</button></div>`;

  openSheet(asMember ? a.name : editing ? 'Editar cuenta' : 'Nueva cuenta', asMember ? readonly : form + sharing, (ov) => {
    const err = (m) => { const el = $('#a-err', ov); if (el) el.textContent = m; };
    const reopen = async () => { await loadMeta(); await route(); accountModal(S.accounts.find((x) => x.id === a.id)); };
    $$('#a-quick .chip', ov).forEach((b) => { b.addEventListener('click', () => { $('#a-name', ov).value = b.dataset.n; $('#a-kind', ov).value = b.dataset.k; }); });
    const fix = $('#a-fix', ov);
    if (fix) fix.addEventListener('click', () => {
      const hoy = parseMoney($('#a-today', ov).value);
      if (hoy === null) { $('#a-fix-msg', ov).textContent = 'Escribe cuánto tienes hoy, en números.'; return; }
      // saldo = saldo inicial + movimientos  ⇒  inicial = hoy − movimientos
      const movs = a.balance - a.initial_balance;
      const nuevo = Math.round((hoy - movs) * 100) / 100;
      $('#a-bal', ov).value = String(nuevo);
      $('#a-fix-msg', ov).textContent = `Saldo inicial ajustado a ${money(nuevo)}. Dale a Guardar para aplicarlo.`;
    });
    const del = $('#a-del', ov);
    if (del) del.addEventListener('click', async () => {
      if (!confirm('¿Eliminar esta cuenta?')) return;
      try { await api('/accounts/' + a.id, { method: 'DELETE' }); closeSheet(); refresh(); } catch (e) { err(e.message); }
    });
    const leave = $('#a-leave', ov);
    if (leave) leave.addEventListener('click', async () => {
      if (!confirm('¿Salir de esta cuenta? Dejarás de verla; lo que anotaste se queda en ella.')) return;
      try { await api(`/accounts/${a.id}/members/${S.me.id}`, { method: 'DELETE' }); closeSheet(); toast('Saliste de la cuenta'); await loadMeta(); route(); } catch (e) { toast(e.message, true); }
    });
    const share = $('#a-share', ov);
    if (share) share.addEventListener('click', () => createInvite({ kind: 'account', account_id: a.id }, { title: `Invitar a «${a.name}»`, intro: `Quien reciba esto (con su usuario ya creado) podrá unirse a la cuenta «${a.name}».` }));
    $$('[data-kick]', ov).forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('¿Quitarle el acceso a esta cuenta? Lo que anotó se queda en ella.')) return;
      try { await api(`/accounts/${a.id}/members/${b.dataset.kick}`, { method: 'DELETE' }); toast('Acceso quitado'); await reopen(); } catch (e) { toast(e.message, true); }
    }));
    $$('[data-revoke]', ov).forEach((b) => b.addEventListener('click', async () => {
      try { await api('/invites/' + b.dataset.revoke, { method: 'DELETE' }); toast('Invitación revocada'); await reopen(); } catch (e) { toast(e.message, true); }
    }));
    const af = $('#af', ov);
    if (af) af.addEventListener('submit', async (e) => {
      e.preventDefault();
      const bal = parseMoney($('#a-bal', ov).value || '0');
      if (bal === null) { err('Saldo inicial inválido'); return; }
      const body = { name: $('#a-name', ov).value.trim(), kind: $('#a-kind', ov).value, initial_balance: bal, archived: editing ? $('#a-arch', ov).checked : false };
      try { await api(editing ? '/accounts/' + a.id : '/accounts', { method: editing ? 'PUT' : 'POST', body }); closeSheet(); toast('Cuenta guardada'); refresh(); } catch (ex) { err(ex.message); }
    });
  });
}

function shortcutModal(x) {
  const editing = !!x;
  const accs = activeAccounts();
  if (!accs.length) { toast('Primero crea una cuenta', true); return; }
  const accSel = x ? x.account_id : (+store.get('lastAcc') || accs[0].id);
  openSheet(editing ? 'Cambiar atajo' : 'Nuevo atajo rápido', `<form id="scf" novalidate>
    <p class="muted" style="margin-bottom:12px">Un gasto que repites: el almuerzo, el bus, el café. Queda en Inicio y se anota con un toque.</p>
    <label class="field">Nombre<input class="input" id="sc-label" maxlength="40" required placeholder="Ej: Almuerzo" value="${esc(x ? x.label : '')}"></label>
    <label class="field big">Monto<input class="input amount" id="sc-amount" inputmode="decimal" placeholder="$ 0" required value="${esc(x ? String(x.amount) : '')}"><small id="sc-hint"></small></label>
    <div class="field"><span class="lbl">Categoría</span><input type="hidden" id="sc-cat" value="${x && x.category_id ? x.category_id : ''}">
      <div class="pickgrid" id="sc-grid" role="group" aria-label="Categoría">${catGridInner('gasto', x ? x.category_id : '')}</div></div>
    <div class="field"><span class="lbl">Pagado con</span><input type="hidden" id="sc-acc" value="${accSel}">
      <div class="pickgrid acc" id="sc-accgrid" role="group" aria-label="Pagado con">${accs.map((a) => `<button type="button" class="pick ${a.id === accSel ? 'on' : ''}" data-id="${a.id}" aria-pressed="${a.id === accSel}">${accBubble(a)}<span>${esc(accLabel(a))}</span></button>`).join('')}</div></div>
    <p class="form-error" id="sc-err" role="alert"></p>
    <div class="actions"><span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    const amount = $('#sc-amount', ov);
    const hint = () => { const n = parseMoney(amount.value); $('#sc-hint', ov).textContent = amount.value.trim() ? (n === null ? 'Escribe solo números' : '= ' + money(Math.abs(n))) : ''; };
    amount.addEventListener('input', hint); hint();
    const pick = (gridId, inputId, toggle) => $(gridId, ov).addEventListener('click', (e) => {
      const b = e.target.closest('.pick'); if (!b) return;
      const inp = $(inputId, ov);
      inp.value = toggle && inp.value === b.dataset.id ? '' : b.dataset.id;
      $$('.pick', $(gridId, ov)).forEach((z) => { const on = !!inp.value && z.dataset.id === inp.value; z.classList.toggle('on', on); z.setAttribute('aria-pressed', String(on)); });
    });
    pick('#sc-grid', '#sc-cat', true);
    pick('#sc-accgrid', '#sc-acc', false);
    $('#scf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const n = parseMoney(amount.value);
      if (n === null || Math.abs(n) < 0.01) { $('#sc-err', ov).textContent = 'Escribe un monto válido'; return; }
      const body = { label: $('#sc-label', ov).value.trim(), amount: Math.abs(n),
                     category_id: $('#sc-cat', ov).value ? +$('#sc-cat', ov).value : null, account_id: +$('#sc-acc', ov).value };
      try {
        await api(editing ? '/shortcuts/' + x.id : '/shortcuts', { method: editing ? 'PUT' : 'POST', body });
        await loadMeta(); closeSheet(); toast('Atajo guardado'); refresh();
      } catch (ex) { $('#sc-err', ov).textContent = ex.message; }
    });
  });
}

function categoryModal(c) {
  const editing = !!c;
  openSheet(editing ? 'Editar categoría' : 'Nueva categoría', `<form id="cf">
    <label class="field">Nombre<input class="input" id="c-name" maxlength="60" required value="${esc(c ? c.name : '')}"></label>
    <div class="row2"><label class="field">Tipo<select class="select" id="c-kind">${[['gasto', 'Gasto'], ['ingreso', 'Ingreso'], ['transferencia', 'Transferencia']].map(([k, l]) => `<option value="${k}" ${c && c.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Color<input class="swatch" type="color" id="c-color" value="${c ? safeColor(c.color, '#5a9a6b') : '#5a9a6b'}"></label></div>
    <div class="field"><span class="lbl">Icono</span>
      <input type="hidden" id="c-icon" value="${esc(IC.catIconName(c || { name: '', kind: 'gasto' }))}">
      <div class="pickgrid icons" id="c-icons" style="--c:${c ? safeColor(c.color, '#5a9a6b') : '#5a9a6b'}" role="group" aria-label="Icono"></div></div>
    <p class="form-error" id="c-err" role="alert"></p>
    <div class="actions">${editing ? '<button type="button" class="btn btn-danger" id="c-del">Eliminar</button>' : ''}<span class="grow"></span><button class="btn btn-primary">Guardar</button></div></form>`, (ov) => {
    const err = (m) => { $('#c-err', ov).textContent = m; };
    const iconIn = $('#c-icon', ov), grid = $('#c-icons', ov), nameIn = $('#c-name', ov);
    let iconDirty = !!(c && c.icon);
    const drawIcons = () => {
      grid.innerHTML = IC.pickable.map((k) => `<button type="button" class="pick ico-opt ${k === iconIn.value ? 'on' : ''}" data-ic="${k}" aria-pressed="${k === iconIn.value}" aria-label="${k}"><span class="ico">${IC.svg(k)}</span></button>`).join('');
    };
    drawIcons();
    grid.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ic]'); if (!b) return;
      iconIn.value = b.dataset.ic; iconDirty = true; drawIcons();
    });
    // mientras no elijas icono a mano, se va adivinando por el nombre
    nameIn.addEventListener('input', () => { if (iconDirty) return; iconIn.value = IC.catIconName({ name: nameIn.value, kind: $('#c-kind', ov).value }); drawIcons(); });
    $('#c-color', ov).addEventListener('input', (e) => grid.style.setProperty('--c', e.target.value));
    if (editing) $('#c-del', ov).addEventListener('click', async () => {
      if (!confirm('¿Eliminar la categoría? Sus movimientos quedarán «sin categoría» (para todos) y se borrarán los presupuestos y reglas que la usan.')) return;
      try { await api('/categories/' + c.id, { method: 'DELETE' }); closeSheet(); refresh(); } catch (e) { err(e.message); }
    });
    $('#cf', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { name: $('#c-name', ov).value.trim(), kind: $('#c-kind', ov).value, color: $('#c-color', ov).value, icon: iconIn.value };
      if (!HEX.test(body.color)) { err('Elige un color válido'); return; }
      if (/[<>]/.test(body.name)) { err('No uses los signos < o > en los nombres'); return; }
      try { await api(editing ? '/categories/' + c.id : '/categories', { method: editing ? 'PUT' : 'POST', body }); closeSheet(); toast('Categoría guardada'); refresh(); } catch (ex) { err(ex.message); }
    });
  });
}

/* ════════════════ arranque ════════════════ */
if (window.OFF) {
  OFF.onChange(renderOfflineBar);
  OFF.load().then(renderOfflineBar);
  window.addEventListener('online', buscarServidor);
  window.addEventListener('offline', () => OFF.setOffline(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (OFF.isOffline()) buscarServidor(); else flushPending(true); });
  OFF.onChange(vigilar);
  vigilar();
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
boot().catch((e) => { if (e.offline) e.message = 'El servidor no contesta y este dispositivo todavía no tiene nada guardado. Entra una vez con el servidor encendido; después podrás abrir la app sin conexión.'; $('#app').innerHTML = `<div class="auth"><div class="card auth-card"><h1>No pude conectar</h1><p class="muted">${esc(e.message)}</p><button class="btn btn-primary" id="otra">Reintentar</button></div></div>`; $('#otra').addEventListener('click', () => location.reload()); });
})();
