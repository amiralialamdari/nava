import { db } from './db.js';
import { readMetadata } from './tags.js';

const VERSION = '1.0.3';

/* ================= helpers ================= */
const $ = (s, r = document) => r.querySelector(s);
const FA = '۰۱۲۳۴۵۶۷۸۹';
const fa = (v) => String(v).replace(/\d/g, (d) => FA[d]);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const icon = (id, cls = '') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
const raf2 = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));
const eqHTML = '<span class="eq"><i></i><i></i><i></i></span>';

function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  return fa(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
}
function fmtLong(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h) return `${fa(h)} ساعت${m ? ` و ${fa(m)} دقیقه` : ''}`;
  if (m) return `${fa(m)} دقیقه`;
  return `${fa(sec)} ثانیه`;
}
function fmtBytes(b) {
  if (!b) return '۰ مگابایت';
  if (b > 1e9) return `${fa((b / 1e9).toFixed(1))} گیگابایت`;
  return `${fa(Math.max(1, Math.round(b / 1e6)))} مگابایت`;
}
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[أإآ]/g, 'ا')
    .replace(/[ً-ٰٟ‌‏]/g, '').replace(/\s+/g, ' ').trim();
}
function hashColor(str) {
  let h = 0;
  for (const ch of String(str)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `hsl(${h % 360},42%,34%)`;
}
function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf' };
const guessType = (name) => TYPES[(String(name).split('.').pop() || '').toLowerCase()] || 'audio/mpeg';
const AUDIO_RE = /\.(mp3|m4a|m4b|mp4|aac|wav|flac|ogg|opus|aiff?|caf)$/i;

/* ================= state ================= */
const S = {
  tracks: new Map(),
  playlists: new Map(),
  liked: [],
  likedSet: new Set(),
  recent: [],
  prefs: { libChip: null, libSort: 'recent' },
};
const saveLiked = () => db.put('meta', S.liked, 'liked');
const saveRecent = () => db.put('meta', S.recent, 'recent');
const savePrefs = () => db.put('meta', S.prefs, 'prefs');

const srcKey = (src) => (src ? `${src.type}:${src.id ?? ''}` : '');
function parseKey(key) {
  const i = key.indexOf(':');
  return { type: key.slice(0, i), id: key.slice(i + 1) };
}

const byAdded = () => [...S.tracks.values()].sort((a, b) => b.addedAt - a.addedAt);
function artistsMap() {
  const m = new Map();
  for (const t of S.tracks.values()) {
    if (!m.has(t.artist)) m.set(t.artist, []);
    m.get(t.artist).push(t);
  }
  return m;
}
function albumsMap() {
  const m = new Map();
  for (const t of S.tracks.values()) {
    if (!t.album) continue;
    if (!m.has(t.album)) m.set(t.album, []);
    m.get(t.album).push(t);
  }
  return m;
}
const titleSort = (a, b) => a.title.localeCompare(b.title, 'fa');

function sourceIds(src) {
  switch (src.type) {
    case 'liked': return S.liked.filter((id) => S.tracks.has(id));
    case 'all': return byAdded().map((t) => t.id);
    case 'playlist': return (S.playlists.get(src.id)?.trackIds || []).filter((id) => S.tracks.has(id));
    case 'artist': return [...S.tracks.values()].filter((t) => t.artist === src.id)
      .sort((a, b) => (a.album || '').localeCompare(b.album || '', 'fa') || titleSort(a, b)).map((t) => t.id);
    case 'album': return [...S.tracks.values()].filter((t) => t.album === src.id).sort(titleSort).map((t) => t.id);
    default: return [];
  }
}
function sourceName(src) {
  if (!src) return '';
  switch (src.type) {
    case 'liked': return 'آهنگ‌های لایک‌شده';
    case 'all': return 'همه آهنگ‌ها';
    case 'playlist': return S.playlists.get(src.id)?.name || 'پلی‌لیست';
    case 'artist': case 'album': return src.id;
    case 'search': return 'نتایج جستجو';
    case 'top': return 'پرپخش‌های شما';
    default: return src.name || '';
  }
}

/* ================= covers ================= */
const coverUrls = new Map();
const coverPending = new Map();
function coverUrl(id) {
  if (!id) return Promise.resolve(null);
  if (coverUrls.has(id)) return Promise.resolve(coverUrls.get(id));
  if (!coverPending.has(id)) {
    coverPending.set(id, db.getBlob('covers', id).then((b) => {
      const u = b ? URL.createObjectURL(b) : null;
      coverUrls.set(id, u);
      coverPending.delete(id);
      return u;
    }).catch(() => null));
  }
  return coverPending.get(id);
}
function dropCover(id) {
  const u = coverUrls.get(id);
  if (u) URL.revokeObjectURL(u);
  coverUrls.delete(id);
}
function hydrate(root) {
  root.querySelectorAll('img[data-cover]').forEach((img) => {
    const id = img.dataset.cover;
    const cached = coverUrls.get(id);
    if (cached) { img.src = cached; img.classList.add('ok'); return; }
    coverUrl(id).then((u) => {
      if (!u) return;
      img.onload = () => img.classList.add('ok');
      img.src = u;
    });
  });
}

const trackColor = (t) => (t && t.color) || hashColor(t ? t.artist + t.title : 'x');
function artHTML(coverId, color, cls = '', ph = 'note') {
  return `<div class="art ${cls}" style="--c:${color}">${icon(ph, 'ph')}${coverId ? `<img data-cover="${esc(coverId)}" alt="">` : ''}</div>`;
}
const trackArt = (t, cls = '') => artHTML(t?.coverId, trackColor(t), cls);
function firstCovered(ids) {
  for (const id of ids) {
    const t = S.tracks.get(id);
    if (t && t.coverId) return t;
  }
  return null;
}
function playlistColor(p) {
  if (p.color) return p.color;
  const t = firstCovered(p.trackIds);
  return t ? trackColor(t) : hashColor(p.name);
}
function playlistArt(p, cls = '') {
  if (p.coverId) return artHTML(p.coverId, p.color || '#333', cls);
  const covers = [];
  for (const id of p.trackIds) {
    const t = S.tracks.get(id);
    if (t?.coverId && !covers.includes(t.coverId)) covers.push(t.coverId);
    if (covers.length === 4) break;
  }
  if (covers.length === 4) return `<div class="art mosaic ${cls}">${covers.map((c) => `<img data-cover="${c}" alt="">`).join('')}</div>`;
  return artHTML(covers[0], playlistColor(p), cls);
}
const specialArt = (type, cls = '') => type === 'liked'
  ? `<div class="art liked-art ${cls}">${icon('heart-f', 'ph')}</div>`
  : `<div class="art all-art ${cls}">${icon('note', 'ph')}</div>`;
function groupArt(tracks, cls, ph) {
  const t = tracks.find((x) => x.coverId) || tracks[0];
  return artHTML(t?.coverId, trackColor(t), cls, ph);
}

function srcInfo(key, cls = '') {
  const { type, id } = parseKey(key);
  switch (type) {
    case 'liked': return { title: 'آهنگ‌های لایک‌شده', sub: `پلی‌لیست • ${fa(sourceIds({ type }).length)} آهنگ`, art: specialArt('liked', cls), color: '#4a33b0' };
    case 'all': return { title: 'همه آهنگ‌ها', sub: `${fa(S.tracks.size)} آهنگ`, art: specialArt('all', cls), color: '#17613f' };
    case 'playlist': {
      const p = S.playlists.get(id);
      if (!p) return null;
      return { title: p.name, sub: `پلی‌لیست • ${fa(sourceIds({ type, id }).length)} آهنگ`, art: playlistArt(p, cls), color: playlistColor(p) };
    }
    case 'artist': {
      const ts = [...S.tracks.values()].filter((t) => t.artist === id);
      if (!ts.length) return null;
      return { title: id, sub: 'هنرمند', art: groupArt(ts, cls + ' round', 'user'), color: trackColor(ts.find((x) => x.coverId) || ts[0]), round: true };
    }
    case 'album': {
      const ts = [...S.tracks.values()].filter((t) => t.album === id);
      if (!ts.length) return null;
      return { title: id, sub: `آلبوم • ${ts[0].artist}`, art: groupArt(ts, cls, 'album'), color: trackColor(ts.find((x) => x.coverId) || ts[0]) };
    }
  }
  return null;
}

/* ================= image processing ================= */
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}
function dominantColor(img, sx, sy, side) {
  const n = 28;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, sx, sy, side, side, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  const bins = Array.from({ length: 24 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  const gray = { w: 0, r: 0, g: 0, b: 0 };
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const [h, s, l] = rgb2hsl(r, gg, b);
    if (l < 0.06 || l > 0.96) continue;
    if (s < 0.18) { gray.w++; gray.r += r; gray.g += gg; gray.b += b; continue; }
    const w = s * s * (1.1 - Math.abs(l - 0.5));
    const bin = bins[Math.floor(h * 24) % 24];
    bin.w += w; bin.r += r * w; bin.g += gg * w; bin.b += b * w;
  }
  let best = -1, bw = 0;
  bins.forEach((bn, i) => {
    const score = bn.w + 0.4 * (bins[(i + 23) % 24].w + bins[(i + 1) % 24].w);
    if (score > bw) { bw = score; best = i; }
  });
  if (best < 0 || bins[best].w < 2) {
    if (!gray.w) return 'hsl(0,0%,30%)';
    const [, , l] = rgb2hsl(gray.r / gray.w, gray.g / gray.w, gray.b / gray.w);
    return `hsl(0,0%,${Math.round(clamp(l, 0.22, 0.38) * 100)}%)`;
  }
  const bn = bins[best];
  const [h, s, l] = rgb2hsl(bn.r / bn.w, bn.g / bn.w, bn.b / bn.w);
  return `hsl(${Math.round(h * 360)},${Math.round(clamp(s, 0.3, 0.72) * 100)}%,${Math.round(clamp(l, 0.3, 0.42) * 100)}%)`;
}
async function processImage(blob, max = 640) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    if (!w0 || !h0) return null;
    const side = Math.min(w0, h0);
    const sx = (w0 - side) / 2, sy = (h0 - side) / 2;
    const size = Math.min(max, side);
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
    return { blob: out || blob, color: dominantColor(img, sx, sy, side) };
  } catch (e) {
    console.warn('image failed', e);
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ================= UI primitives ================= */
let toastTimer = 0;
function toast(html, ms = 2200) {
  const t = $('#toast');
  t.innerHTML = html;
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function drag(el, o) {
  let sx = 0, sy = 0, st = 0, axis = null, dx = 0, dy = 0, active = false;
  el.addEventListener('touchstart', (e) => {
    active = false;
    if (e.touches.length > 1 || e.target.closest('input, textarea') || (o.filter && !o.filter(e))) return;
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; st = performance.now();
    axis = null; dx = dy = 0; active = true;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!active) return;
    const t = e.touches[0];
    dx = t.clientX - sx; dy = t.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (!o.axis.includes(axis) || (o.accept && !o.accept(axis, dx, dy, e))) { active = false; axis = null; return; }
      o.start && o.start(axis, e);
    }
    if (e.cancelable) e.preventDefault();
    o.move && o.move(axis, dx, dy, e);
  }, { passive: false });
  const fin = () => {
    if (!active) return;
    active = false;
    if (!axis) return;
    const dt = Math.max(1, performance.now() - st);
    o.end && o.end(axis, dx, dy, { vx: dx / dt, vy: dy / dt });
  };
  el.addEventListener('touchend', fin);
  el.addEventListener('touchcancel', fin);
}

const layer = () => $('#layer');
function backdrop(onClick) {
  const bd = document.createElement('div');
  bd.className = 'backdrop';
  bd.onclick = onClick;
  layer().appendChild(bd);
  raf2(() => bd.classList.add('show'));
  return bd;
}

function sheet(html, onAction) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    bd.classList.remove('show');
    sh.classList.remove('show');
    sh.style.transform = '';
    setTimeout(() => { bd.remove(); sh.remove(); }, 330);
  };
  const bd = backdrop(close);
  const sh = document.createElement('div');
  sh.className = 'sheet';
  sh.innerHTML = `<div class="grab"></div>${html}`;
  layer().appendChild(sh);
  hydrate(sh);
  raf2(() => sh.classList.add('show'));
  sh.addEventListener('click', (e) => {
    const b = e.target.closest('[data-o]');
    if (b) onAction(b.dataset.o, b, close);
  });
  drag(sh, {
    axis: 'y',
    filter: (e) => !e.target.closest('.sh-body') || sh.querySelector('.sh-body').scrollTop <= 0,
    accept: (a, dx, dy) => dy > 0,
    start: () => sh.classList.add('drag'),
    move: (a, dx, dy) => { sh.style.transform = `translateY(${Math.max(0, dy)}px)`; },
    end: (a, dx, dy, v) => {
      sh.classList.remove('drag');
      if (dy > 110 || v.vy > 0.6) close();
      else sh.style.transform = '';
    },
  });
  return { el: sh, close };
}

function fullPanel(html) {
  let closed = false;
  const el = document.createElement('div');
  el.className = 'full';
  el.innerHTML = html;
  layer().appendChild(el);
  hydrate(el);
  raf2(() => el.classList.add('show'));
  const close = () => {
    if (closed) return;
    closed = true;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 380);
  };
  return { el, close };
}

function dialog({ title, text = '', fields = [], ok = 'تأیید', cancel = 'لغو', danger = false, big = false }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const bd = backdrop(() => finish(null));
    const fh = fields.map((f, i) => big && i === 0
      ? `<input class="big-input" name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" dir="auto" autocomplete="off">`
      : `<label class="field"><span>${esc(f.label)}</span>${f.type === 'textarea'
        ? `<textarea name="${f.name}" dir="auto" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`
        : `<input name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" dir="auto" autocomplete="off">`}</label>`).join('');
    wrap.innerHTML = `<form class="dialog"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${fh}
      <div class="btns"><button type="button" class="btn ghost" data-c>${esc(cancel)}</button><button class="btn ${danger ? '' : 'green'}" ${danger ? 'style="background:var(--danger);color:#fff"' : ''}>${esc(ok)}</button></div></form>`;
    layer().appendChild(wrap);
    const form = wrap.querySelector('form');
    raf2(() => form.classList.add('show'));
    const first = form.querySelector('input,textarea');
    // focus in the same tap (iOS only shows the keyboard for focus inside a user gesture)
    if (first) { try { first.focus({ preventScroll: true }); first.select && first.select(); } catch { /* */ } }
    function finish(v) {
      form.classList.remove('show');
      bd.classList.remove('show');
      document.activeElement && document.activeElement.blur();
      setTimeout(() => { wrap.remove(); bd.remove(); }, 230);
      resolve(v);
    }
    wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(null); });
    form.querySelector('[data-c]').onclick = () => finish(null);
    form.onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      fields.forEach((f) => { out[f.name] = form.elements[f.name].value.trim(); });
      finish(fields.length ? out : true);
    };
  });
}
const confirmDlg = (title, text, ok, danger = true) => dialog({ title, text, ok, danger });

function pickFiles(input) {
  return new Promise((resolve) => {
    input.value = '';
    input.onchange = () => resolve([...(input.files || [])]);
    input.click();
  });
}

/* ================= navigation ================= */
const tabs = { home: [{ v: 'home' }], search: [{ v: 'search', p: {} }], library: [{ v: 'library' }] };
let curTab = 'home';
let curEl = null;
const stack = () => tabs[curTab];
const topEntry = () => stack()[stack().length - 1];
const VIEWS = {};

function saveScroll() { if (curEl) topEntry().scroll = curEl.scrollTop; }
function go(v, p = {}) {
  saveScroll();
  stack().push({ v, p });
  show('push');
}
function back() {
  if (stack().length <= 1) return;
  stack().pop();
  show('pop');
}
function switchTab(t) {
  if (t === curTab) {
    if (stack().length > 1) { tabs[t].length = 1; tabs[t][0].scroll = 0; show('pop'); }
    else curEl && curEl.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  saveScroll();
  curTab = t;
  document.querySelectorAll('#tabs button').forEach((b) => {
    const on = b.dataset.tab === t;
    b.classList.toggle('on', on);
    const base = { home: 'home', search: 'search', library: 'lib' }[b.dataset.tab];
    b.querySelector('use').setAttribute('href', `#i-${base}${on ? '-f' : ''}`);
  });
  show('fade');
}

function build(entry) {
  const el = document.createElement('div');
  el.className = 'view';
  el._entry = entry;
  VIEWS[entry.v](el, entry.p || (entry.p = {}));
  hydrate(el);
  markPlaying(el);
  return el;
}
function show(mode) {
  const entry = topEntry();
  const views = $('#views');
  const old = curEl;
  const el = build(entry);
  if (mode === 'pop' && old) {
    views.insertBefore(el, old);
    el.scrollTop = entry.scroll || 0;
    el.classList.add('under-in');
    old.classList.add('pop-out');
    setTimeout(() => old.remove(), 320);
  } else {
    views.appendChild(el);
    el.scrollTop = entry.scroll || 0;
    if (old) {
      if (mode === 'push') { el.classList.add('push-in'); setTimeout(() => old.remove(), 380); }
      else { el.classList.add('fade-in'); old.remove(); }
    }
  }
  el.onscroll && el.onscroll();
  el.addEventListener('animationend', () => el.classList.remove('push-in', 'under-in', 'fade-in'), { once: true });
  curEl = el;
}
function refresh() {
  if (!curEl) return;
  const st = curEl.scrollTop;
  const entry = topEntry();
  if (entry.v === 'col' && entry.p.type === 'playlist' && !S.playlists.has(entry.p.id)) { back(); return; }
  const el = build(entry);
  $('#views').replaceChild(el, curEl);
  curEl = el;
  el.scrollTop = st;
  el.onscroll && el.onscroll();
}

// swipe from the right edge to go back (RTL)
function initEdgeBack() {
  const views = $('#views');
  let under = null, cur = null, w = 0;
  drag(views, {
    axis: 'x',
    filter: (e) => stack().length > 1 && e.touches[0].clientX > innerWidth - 26,
    accept: (a, dx) => dx < 0,
    start: () => {
      w = innerWidth;
      cur = curEl;
      saveScroll();
      const prev = stack()[stack().length - 2];
      under = build(prev);
      views.insertBefore(under, cur);
      under.scrollTop = prev.scroll || 0;
      under.style.transform = 'translateX(30%)';
      cur.style.boxShadow = '0 0 40px rgba(0,0,0,.6)';
    },
    move: (a, dx) => {
      const x = Math.min(0, dx);
      const p = -x / w;
      cur.style.transform = `translateX(${x}px)`;
      under.style.transform = `translateX(${30 * (1 - p)}%)`;
    },
    end: (a, dx, dy, v) => {
      const doneBack = -dx > w * 0.33 || v.vx < -0.5;
      const tr = 'transform .28s cubic-bezier(.2,.8,.2,1)';
      cur.style.transition = tr;
      under.style.transition = tr;
      const c = cur, u = under;
      if (doneBack) {
        c.style.transform = 'translateX(-100%)';
        u.style.transform = 'none';
        stack().pop();
        curEl = u;
        setTimeout(() => { c.remove(); u.style.transition = ''; u.style.transform = ''; }, 300);
      } else {
        c.style.transform = 'none';
        u.style.transform = 'translateX(30%)';
        setTimeout(() => { u.remove(); c.style.transition = ''; c.style.transform = ''; c.style.boxShadow = ''; }, 300);
      }
    },
  });
}

/* ================= row templates ================= */
function trackRow(t, i, sub) {
  return `<div class="row" data-act="play-row" data-i="${i}" data-id="${t.id}">
    ${trackArt(t)}
    <div class="meta"><div class="t" dir="auto">${esc(t.title)}</div>
      <div class="s">${eqHTML}${S.likedSet.has(t.id) ? icon('heart-f', 'pin') : ''}<span dir="auto">${esc(sub ?? t.artist)}</span></div></div>
    <button class="icon more" data-act="track-more" data-id="${t.id}" aria-label="گزینه‌ها">${icon('more')}</button>
  </div>`;
}
function srcRow(key) {
  const info = srcInfo(key);
  if (!info) return '';
  return `<div class="row" data-act="open" data-src="${esc(key)}">${info.art}
    <div class="meta"><div class="t" dir="auto">${esc(info.title)}</div><div class="s">${eqHTML}<span dir="auto">${esc(info.sub)}</span></div></div></div>`;
}
function srcCard(key) {
  const info = srcInfo(key);
  if (!info) return '';
  return `<button class="card ${info.round ? 'artist' : ''}" data-act="open" data-src="${esc(key)}">${info.art}
    <div class="ct" dir="auto">${esc(info.title)}</div><div class="cs" dir="auto">${esc(info.sub)}</div></button>`;
}
function importEmpty(title = 'کتابخانه‌ات خالیه', text = 'آهنگ‌هات رو از فایل‌های گوشی اضافه کن تا همیشه آفلاین در دسترس باشن.') {
  return `<div class="empty"><div class="big">${icon('note')}</div><h3>${title}</h3><p>${text}</p>
    <button class="btn green" data-act="import">${icon('upload')} افزودن آهنگ</button></div>`;
}

/* ================= views ================= */
VIEWS.home = (el) => {
  const h = new Date().getHours();
  const greet = h >= 5 && h < 12 ? 'صبح بخیر' : h >= 12 && h < 17 ? 'عصر بخیر' : 'شب بخیر';
  const cur = S.tracks.get(P.cur);
  let html = `<div class="home-wrap"><div class="home-grad" style="--hg:${cur ? trackColor(cur) : '#1d3a2a'}"></div>
    <div class="top"><h1>${greet}</h1>
      <button class="icon" data-act="import" aria-label="افزودن آهنگ">${icon('plus')}</button>
      <button class="icon" data-act="settings" aria-label="تنظیمات">${icon('gear')}</button></div>`;
  if (!S.tracks.size) {
    el.innerHTML = html + importEmpty('به نوا خوش اومدی') + '</div>';
    return;
  }
  const quick = [];
  const pushQ = (k) => { if (!quick.includes(k) && srcInfo(k)) quick.push(k); };
  if (S.liked.length) pushQ('liked:');
  pushQ('all:');
  S.recent.forEach(pushQ);
  [...S.playlists.values()].sort((a, b) => b.updatedAt - a.updatedAt).forEach((p) => pushQ(`playlist:${p.id}`));
  [...artistsMap().entries()].sort((a, b) => b[1].length - a[1].length).forEach(([a]) => pushQ(`artist:${a}`));
  [...albumsMap().keys()].forEach((a) => pushQ(`album:${a}`));
  html += `<div class="quick">${quick.slice(0, 6).map((k) => {
    const info = srcInfo(k, '');
    return `<button class="qi" data-act="open" data-src="${esc(k)}">${info.art}<span dir="auto">${esc(info.title)}</span></button>`;
  }).join('')}</div>`;

  const recentSrc = S.recent.filter((k) => srcInfo(k));
  if (recentSrc.length) {
    html += `<section class="sec"><h2>اخیراً پخش‌شده</h2><div class="carousel">${recentSrc.map(srcCard).join('')}</div></section>`;
  }
  const added = byAdded();
  el._secs = { added: added.map((t) => t.id) };
  html += `<section class="sec"><h2>تازه‌ها<small>آخرین آهنگ‌هایی که اضافه کردی</small></h2><div class="carousel" data-sec="added">${added.slice(0, 14).map((t, i) => `
      <button class="card" data-act="play-sec" data-i="${i}" data-id="${t.id}">${trackArt(t)}<div class="ct" dir="auto">${esc(t.title)}</div><div class="cs" dir="auto">${esc(t.artist)}</div></button>`).join('')}</div></section>`;

  const pls = [...S.playlists.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  html += `<section class="sec"><h2>پلی‌لیست‌های تو</h2><div class="carousel">${pls.map((p) => srcCard(`playlist:${p.id}`)).join('')}
    <button class="card" data-act="new-pl"><div class="art" style="--c:#2a2a2a">${icon('plus', 'ph')}</div><div class="ct">پلی‌لیست جدید</div><div class="cs">بساز و آهنگ اضافه کن</div></button></div></section>`;

  const top = [...S.tracks.values()].filter((t) => t.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 14);
  if (top.length >= 3) {
    el._secs.top = top.map((t) => t.id);
    html += `<section class="sec"><h2>پرپخش‌های تو</h2><div class="carousel" data-sec="top">${top.map((t, i) => `
      <button class="card" data-act="play-sec" data-i="${i}" data-id="${t.id}">${trackArt(t)}<div class="ct" dir="auto">${esc(t.title)}</div><div class="cs" dir="auto">${esc(t.artist)}</div></button>`).join('')}</div></section>`;
  }
  const artists = [...artistsMap().entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 14);
  if (artists.length) {
    html += `<section class="sec"><h2>هنرمندان تو</h2><div class="carousel">${artists.map(([a]) => srcCard(`artist:${a}`)).join('')}</div></section>`;
  }
  el.innerHTML = html + '</div>';
};

VIEWS.library = (el) => {
  const chip = S.prefs.libChip;
  const sort = S.prefs.libSort;
  let html = `<div class="top"><div class="avatar">ن</div><h1>کتابخانه تو</h1>
    <button class="icon" data-act="import" aria-label="افزودن آهنگ">${icon('upload')}</button>
    <button class="icon" data-act="new-pl" aria-label="پلی‌لیست جدید">${icon('plus')}</button></div>
    <div class="chips">${[['playlists', 'پلی‌لیست‌ها'], ['artists', 'هنرمندان'], ['albums', 'آلبوم‌ها']].map(([k, l]) =>
    `<button class="chip ${chip === k ? 'on' : ''}" data-act="chip" data-v="${k}">${chip === k ? icon('close') : ''}${l}</button>`).join('')}</div>`;
  if (!S.tracks.size && !S.playlists.size) {
    el.innerHTML = html + importEmpty();
    return;
  }
  html += `<div class="libtools"><button data-act="sort">${icon('sort')} ${sort === 'recent' ? 'اخیر' : 'الفبایی'}</button></div><div class="rows">`;
  const keys = [];
  if (!chip || chip === 'playlists') {
    keys.push('liked:', 'all:');
    let pls = [...S.playlists.values()];
    pls = sort === 'recent' ? pls.sort((a, b) => b.updatedAt - a.updatedAt) : pls.sort((a, b) => a.name.localeCompare(b.name, 'fa'));
    pls.forEach((p) => keys.push(`playlist:${p.id}`));
  }
  if (!chip || chip === 'artists') {
    let ar = [...artistsMap().entries()];
    ar = sort === 'recent' ? ar.sort((a, b) => Math.max(...b[1].map((t) => t.addedAt)) - Math.max(...a[1].map((t) => t.addedAt))) : ar.sort((a, b) => a[0].localeCompare(b[0], 'fa'));
    ar.forEach(([a]) => keys.push(`artist:${a}`));
  }
  if (!chip || chip === 'albums') {
    let al = [...albumsMap().entries()];
    al = sort === 'recent' ? al.sort((a, b) => Math.max(...b[1].map((t) => t.addedAt)) - Math.max(...a[1].map((t) => t.addedAt))) : al.sort((a, b) => a[0].localeCompare(b[0], 'fa'));
    al.forEach(([a]) => keys.push(`album:${a}`));
  }
  html += keys.map(srcRow).join('');
  if (!chip || chip === 'playlists') {
    html += `<div class="row" data-act="new-pl"><div class="art round" style="--c:#2a2a2a">${icon('plus', 'ph')}</div><div class="meta"><div class="t">ساخت پلی‌لیست</div></div></div>`;
  }
  el.innerHTML = html + '</div>';
};

VIEWS.search = (el, p) => {
  el.innerHTML = `<div class="search-box"><h1>جستجو</h1>
    <label class="sfield">${icon('search')}<input type="search" placeholder="چی دوست داری گوش بدی؟" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false"><button type="button" class="x" hidden>${icon('close')}</button></label></div>
    <div class="sres"></div>`;
  const input = $('input', el);
  const x = $('.x', el);
  const res = $('.sres', el);
  input.value = p.q || '';
  const run = () => {
    p.q = input.value;
    x.hidden = !p.q;
    renderSearch(res, el, p.q);
    hydrate(res);
    markPlaying(res);
  };
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  x.onclick = (e) => { e.preventDefault(); input.value = ''; run(); input.focus(); };
  // hide the keyboard only when the user drags the results, not when iOS scrolls to show the keyboard
  res.addEventListener('touchmove', () => { if (document.activeElement === input) input.blur(); }, { passive: true });
  run();
};
function renderSearch(res, el, q) {
  const nq = norm(q);
  el._ctx = null;
  if (!nq) {
    if (!S.tracks.size) { res.innerHTML = importEmpty('چیزی برای جستجو نیست'); return; }
    const tiles = ['liked:', 'all:', ...[...S.playlists.keys()].map((id) => `playlist:${id}`),
      ...[...artistsMap().keys()].map((a) => `artist:${a}`), ...[...albumsMap().keys()].map((a) => `album:${a}`)];
    res.innerHTML = `<section class="sec" style="margin-top:8px"><h2>مرور همه</h2><div class="tiles">${tiles.map((k) => {
      const info = srcInfo(k, '');
      if (!info) return '';
      const art = info.art.replace('class="art ', 'class="art ').replace(' round', '');
      return `<button class="tile" style="--c:${info.color}" data-act="open" data-src="${esc(k)}"><span dir="auto">${esc(info.title)}</span>${art}</button>`;
    }).join('')}</div></section>`;
    return;
  }
  const words = nq.split(' ');
  const hit = (s) => { const n = norm(s); return words.every((w) => n.includes(w)); };
  const tracks = [...S.tracks.values()].filter((t) => hit(`${t.title} ${t.artist} ${t.album}`))
    .sort((a, b) => (norm(b.title).startsWith(nq) - norm(a.title).startsWith(nq)) || titleSort(a, b));
  const pls = [...S.playlists.values()].filter((p) => hit(p.name)).slice(0, 4).map((p) => `playlist:${p.id}`);
  const ars = [...artistsMap().keys()].filter(hit).slice(0, 4).map((a) => `artist:${a}`);
  const als = [...albumsMap().keys()].filter(hit).slice(0, 3).map((a) => `album:${a}`);
  const ids = tracks.map((t) => t.id);
  el._ctx = { src: { type: 'search', id: q }, ids };
  if (!ids.length && !pls.length && !ars.length && !als.length) {
    res.innerHTML = `<div class="empty"><h3>نتیجه‌ای برای «${esc(q)}» پیدا نشد</h3><p>املای کلمه رو چک کن یا کلمه دیگه‌ای امتحان کن.</p></div>`;
    return;
  }
  res.innerHTML = `<div class="rows">${[...ars, ...pls, ...als].map(srcRow).join('')}${tracks.map((t, i) => trackRow(t, i, `آهنگ • ${t.artist}`)).join('')}</div>`;
}

VIEWS.col = (el, p) => {
  const src = { type: p.type, id: p.id };
  const key = srcKey(src);
  const ids = sourceIds(src);
  const tracks = ids.map((id) => S.tracks.get(id));
  const info = srcInfo(key, 'cover');
  if (!info) { el.innerHTML = `<div class="top"><button class="icon" data-act="back">${icon('right')}</button></div><div class="empty"><h3>پیدا نشد</h3></div>`; return; }
  el._ctx = { src, ids };
  const pl = p.type === 'playlist' ? S.playlists.get(p.id) : null;
  const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  let extra = '';
  if (pl) {
    extra = `<button class="icon" data-act="pl-add" aria-label="افزودن آهنگ">${icon('plus-c')}</button>
      <button class="icon" data-act="pl-edit" aria-label="ویرایش">${icon('edit')}</button>
      <button class="icon" data-act="pl-more" aria-label="بیشتر">${icon('more')}</button>`;
  } else if (p.type === 'all') {
    extra = `<button class="icon" data-act="import" aria-label="افزودن آهنگ">${icon('plus-c')}</button>`;
  }
  const desc = pl?.desc ? `<p class="desc" dir="auto">${esc(pl.desc)}</p>` : '';
  const owner = (pl || p.type === 'liked' || p.type === 'all')
    ? `<div class="owner"><div class="avatar">ن</div>تو</div>`
    : `<div class="owner" style="color:var(--sub);font-weight:500">${esc(info.sub)}</div>`;
  let html = `<div class="stickybar"><div class="bar" style="--hc:${info.color}"><div class="bar-bg"></div>
      <button class="icon" data-act="back" aria-label="بازگشت">${icon('right')}</button>
      <div class="bar-title" dir="auto">${esc(info.title)}</div><span style="width:46px"></span></div></div>
    <div class="hero" style="--hc:${info.color}">${info.art}
      <h1 dir="auto">${esc(info.title)}</h1>${desc}${owner}
      <div class="stats">${fa(ids.length)} آهنگ${ids.length ? ` • ${fmtLong(total)}` : ''}</div></div>
    <div class="actions">${extra}<span class="grow"></span>
      ${ids.length ? `<button class="icon ${P.shuffle ? 'on shuf-on' : ''}" data-act="shuffle-src" aria-label="شافل">${icon('shuffle')}</button>
      <button class="bigplay" data-act="play-src" aria-label="پخش">${icon('play')}</button>` : ''}</div>`;
  if (!ids.length) {
    if (pl) html += `<div class="empty" style="padding-top:30px"><h3>بیا این پلی‌لیست رو پر کنیم</h3><p>از کتابخانه‌ات یا فایل‌های گوشی آهنگ اضافه کن.</p><button class="btn" data-act="pl-add">افزودن آهنگ</button></div>`;
    else if (p.type === 'liked') html += `<div class="empty" style="padding-top:30px"><h3>آهنگ‌هایی که لایک می‌کنی اینجا میان</h3><p>روی ${'قلب'} کنار هر آهنگ بزن تا ذخیره بشه.</p></div>`;
    else html += importEmpty();
  } else {
    const showNum = p.type === 'album';
    html += `<div class="rows">${pl ? `<div class="addrow" data-act="pl-add"><div class="art">${icon('plus')}</div><div class="meta"><div class="t" style="font-weight:600">افزودن آهنگ</div></div></div>` : ''}
      ${tracks.map((t, i) => trackRow(t, i, showNum ? t.artist : undefined)).join('')}</div>`;
    if (pl) html += `<div class="foot-note">${fa(ids.length)} آهنگ، ${fmtLong(total)}</div>`;
  }
  el.innerHTML = html;
  const cover = $('.hero .cover', el);
  const hero = $('.hero', el);
  el.onscroll = () => {
    const st = el.scrollTop;
    const hh = hero.offsetHeight || 400;
    el.style.setProperty('--hdr', clamp((st - hh * 0.45) / (hh * 0.35), 0, 1).toFixed(3));
    if (cover) {
      const k = clamp(st / (hh * 0.8), 0, 1);
      cover.style.transform = `translateY(${st * 0.35}px) scale(${1 - k * 0.3})`;
      cover.style.opacity = String(1 - k * 1.1);
    }
  };
  el.addEventListener('scroll', el.onscroll, { passive: true });
};

/* ================= player ================= */
const audio = new Audio();
audio.preload = 'auto';
audio.setAttribute('playsinline', '');
audio.setAttribute('webkit-playsinline', '');
document.body.appendChild(audio);
const SILENT = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAAAA';

const P = {
  ctx: [], order: [], pos: 0, manual: [], cur: null, fromManual: false,
  source: null, shuffle: false, repeat: 'off', loaded: null, restoreTime: 0,
};
let loadToken = 0;
let pendingSeek = 0;
let errStreak = 0;
let unlocking = false;
const isRealSrc = () => P.loaded && !unlocking;

let unlockedOnce = false;
function unlockAudio(e) {
  if (unlockedOnce || P.loaded || unlocking) return;
  if (e && e.target && e.target.closest && e.target.closest('input, textarea, label')) return;
  unlockedOnce = true;
  unlocking = true;
  audio.src = SILENT;
  const pr = audio.play();
  const fin = () => { if (unlocking) { audio.pause(); unlocking = false; } };
  if (pr && pr.then) pr.then(fin, () => { unlocking = false; });
  else unlocking = false;
}

function buildOrder(startIdx) {
  const idx = P.ctx.map((_, i) => i);
  if (P.shuffle) {
    const rest = shuffleArr(idx.filter((i) => i !== startIdx));
    P.order = startIdx >= 0 ? [startIdx, ...rest] : rest;
    P.pos = 0;
  } else {
    P.order = idx;
    P.pos = Math.max(0, startIdx);
  }
}

function addRecent(src) {
  if (!src || !['liked', 'all', 'playlist', 'artist', 'album'].includes(src.type)) return;
  const k = srcKey(src);
  S.recent = [k, ...S.recent.filter((x) => x !== k)].slice(0, 12);
  saveRecent();
}

async function playContext(ids, startIdx, source, opts = {}) {
  const startId = startIdx != null && startIdx >= 0 ? ids[startIdx] : null;
  ids = ids.filter((id) => S.tracks.has(id));
  if (!ids.length) return;
  P.ctx = ids.slice();
  P.source = source;
  if (opts.shuffle !== undefined) P.shuffle = opts.shuffle;
  let si = startId ? ids.indexOf(startId) : -1;
  if (si < 0) si = P.shuffle ? Math.floor(Math.random() * ids.length) : 0;
  buildOrder(si);
  P.fromManual = false;
  addRecent(source);
  await loadTrack(P.ctx[P.order[P.pos]], true);
}

async function loadTrack(id, autoplay, startTime = 0) {
  const t = S.tracks.get(id);
  if (!t) return;
  const token = ++loadToken;
  P.cur = id;
  P.restoreTime = 0;
  updateNow();
  let blob = null;
  try { blob = await db.getBlob('audio', id); } catch (e) { console.error(e); }
  if (token !== loadToken) return;
  if (!blob) { toast('فایل این آهنگ پیدا نشد'); return; }
  if (P.url) URL.revokeObjectURL(P.url);
  const typed = blob.type ? blob : new Blob([blob], { type: t.type || guessType(t.fileName) });
  P.url = URL.createObjectURL(typed);
  unlocking = false;
  P.loaded = id;
  pendingSeek = startTime;
  audio.src = P.url;
  audio.load();
  if (autoplay) {
    playAudio();
    t.plays = (t.plays || 0) + 1;
    t.lastPlayed = Date.now();
    db.put('tracks', t);
  }
  updateMediaSession(t);
  saveState();
}

/* ---------- volume booster (Web Audio gain + limiter, up to 200%) ---------- */
const BOOST = { value: clamp(+(localStorage.getItem('nava.boost') || 100) || 100, 100, 200), ctx: null, src: null, gain: null, comp: null };
function setupAudioSession() {
  // lets Web Audio keep playing with the screen locked / silent switch on (Safari 16.4+)
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* unsupported */ }
}
function ensureBoostGraph() {
  if (BOOST.ctx) return true;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  try {
    setupAudioSession();
    const ctx = new AC({ latencyHint: 'playback' });
    const src = ctx.createMediaElementSource(audio);
    const gain = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -2;
    comp.knee.value = 0;
    comp.ratio.value = 20;
    comp.attack.value = 0.002;
    comp.release.value = 0.2;
    src.connect(gain);
    Object.assign(BOOST, { ctx, src, gain, comp });
    ctx.addEventListener('statechange', () => { if (ctx.state !== 'running' && isRealSrc() && !audio.paused) resumeBoost(); });
    routeBoost();
    return true;
  } catch (e) {
    console.warn('boost unavailable', e);
    return false;
  }
}
function routeBoost() {
  const { ctx, gain, comp } = BOOST;
  if (!ctx) return;
  gain.disconnect();
  comp.disconnect();
  if (BOOST.value > 100) { gain.connect(comp); comp.connect(ctx.destination); }
  else gain.connect(ctx.destination);
  gain.gain.setTargetAtTime(BOOST.value / 100, ctx.currentTime, 0.04);
}
function resumeBoost() {
  if (BOOST.ctx && BOOST.ctx.state !== 'running') BOOST.ctx.resume().catch(() => {});
}
function setBoost(v) {
  BOOST.value = clamp(Math.round(v / 5) * 5, 100, 200);
  localStorage.setItem('nava.boost', String(BOOST.value));
  if (BOOST.value > 100 && !ensureBoostGraph()) {
    BOOST.value = 100;
    toast('مرورگر این دستگاه از تقویت صدا پشتیبانی نمی‌کنه');
  }
  routeBoost();
  resumeBoost();
  updateBoostUI();
}
function updateBoostUI() {
  const b = np.querySelector('.boost-btn');
  b.classList.toggle('on', BOOST.value > 100);
  b.querySelector('.boost-lbl').textContent = BOOST.value > 100 ? `${fa(BOOST.value)}٪` : '';
}
function boostSheet() {
  const presets = [100, 125, 150, 175, 200];
  const { el } = sheet(`<div class="sh-title">تقویت صدا</div>
    <div class="boost">
      <div class="boost-val">${fa(BOOST.value)}٪</div>
      <input type="range" min="100" max="200" step="5" value="${BOOST.value}" dir="ltr" aria-label="میزان صدا">
      <div class="boost-presets" dir="ltr">${presets.map((p) => `<button class="chip" data-o="p" data-v="${p}">${fa(p)}٪</button>`).join('')}</div>
      <p class="boost-note">بالای ۱۰۰٪ یه محدودکننده جلوی خش‌دار شدن صدا رو می‌گیره. با هدفون زیاد بالا نبرش تا به گوشت آسیب نرسه.</p>
    </div>`, (o, b) => { if (o === 'p') { setBoost(+b.dataset.v); sync(); } });
  const range = el.querySelector('input');
  const val = el.querySelector('.boost-val');
  const sync = () => {
    range.value = BOOST.value;
    range.style.setProperty('--p', `${BOOST.value - 100}%`);
    val.textContent = `${fa(BOOST.value)}٪`;
    val.classList.toggle('hot', BOOST.value > 100);
    el.querySelectorAll('.boost-presets .chip').forEach((c) => c.classList.toggle('on', +c.dataset.v === BOOST.value));
  };
  range.addEventListener('input', () => { setBoost(+range.value); sync(); });
  sync();
}

function playAudio() {
  if (BOOST.value > 100) ensureBoostGraph();
  resumeBoost();
  const pr = audio.play();
  if (pr && pr.catch) pr.catch((e) => { console.warn('play blocked', e); updatePlayState(); });
}

function togglePlay() {
  if (!P.cur) {
    const ids = sourceIds({ type: 'all' });
    if (ids.length) playContext(ids, 0, { type: 'all' });
    return;
  }
  if (P.loaded !== P.cur || unlocking) { loadTrack(P.cur, true, P.restoreTime); return; }
  if (audio.paused) playAudio();
  else audio.pause();
}

function ctxTrackAt(pos) { return P.ctx[P.order[pos]]; }

function next(auto = false) {
  if (!P.cur) return;
  if (auto && P.repeat === 'one') { audio.currentTime = 0; playAudio(); return; }
  if (P.manual.length) {
    P.fromManual = true;
    loadTrack(P.manual.shift(), true);
    return;
  }
  if (!P.ctx.length) { audio.pause(); return; }
  let np = P.pos + 1;
  let play = true;
  if (P.fromManual) np = P.pos + 1;
  if (np >= P.order.length) {
    if (P.shuffle) { const cur = P.order[P.pos]; P.order = shuffleArr(P.ctx.map((_, i) => i)); if (P.order.length > 1 && P.order[0] === cur) P.order.push(P.order.shift()); }
    np = 0;
    play = P.repeat === 'all' || !auto;
    if (!auto && P.repeat !== 'all') play = !audio.paused;
  }
  P.fromManual = false;
  P.pos = np;
  loadTrack(ctxTrackAt(np), play);
}

function prev() {
  if (!P.cur) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (P.fromManual) {
    P.fromManual = false;
    loadTrack(ctxTrackAt(P.pos), true);
    return;
  }
  if (P.pos <= 0) {
    if (P.repeat === 'all' && P.order.length > 1) P.pos = P.order.length - 1;
    else { audio.currentTime = 0; return; }
  } else P.pos--;
  loadTrack(ctxTrackAt(P.pos), true);
}

function toggleShuffle() {
  P.shuffle = !P.shuffle;
  if (P.ctx.length) buildOrder(P.order[P.pos] ?? 0);
  saveState();
  updateModes();
  toast(P.shuffle ? 'پخش تصادفی روشن شد' : 'پخش تصادفی خاموش شد', 1400);
}
function cycleRepeat() {
  P.repeat = P.repeat === 'off' ? 'all' : P.repeat === 'all' ? 'one' : 'off';
  saveState();
  updateModes();
  toast({ off: 'تکرار خاموش', all: 'تکرار همه', one: 'تکرار همین آهنگ' }[P.repeat], 1400);
}

function playNextTrack(id) {
  if (!P.cur) { playContext([id], 0, { type: 'all' }); return; }
  P.manual.unshift(id);
  saveState();
  toast('بعد از این آهنگ پخش می‌شه');
}
function addToQueue(ids) {
  if (!P.cur) { playContext(ids, 0, { type: 'all' }); return; }
  P.manual.push(...ids);
  saveState();
  toast(ids.length > 1 ? `${fa(ids.length)} آهنگ به صف اضافه شد` : 'به صف اضافه شد');
}

function removeFromPlayback(id) {
  P.manual = P.manual.filter((x) => x !== id);
  if (!P.ctx.includes(id)) return;
  const curIdx = P.order[P.pos];
  const curId = P.ctx[curIdx];
  const removedIdx = P.ctx.indexOf(id);
  P.ctx.splice(removedIdx, 1);
  P.order = P.order.filter((i) => i !== removedIdx).map((i) => (i > removedIdx ? i - 1 : i));
  const np = P.order.findIndex((i) => P.ctx[i] === curId);
  P.pos = np >= 0 ? np : Math.min(P.pos, Math.max(0, P.order.length - 1));
}

function saveState() {
  try {
    localStorage.setItem('nava.player', JSON.stringify({
      ctx: P.ctx, order: P.order, pos: P.pos, manual: P.manual, cur: P.cur, fromManual: P.fromManual,
      source: P.source, shuffle: P.shuffle, repeat: P.repeat,
      time: isRealSrc() ? audio.currentTime : P.restoreTime,
    }));
  } catch { /* quota */ }
}
function restoreState() {
  try {
    const s = JSON.parse(localStorage.getItem('nava.player') || 'null');
    if (!s || !S.tracks.has(s.cur)) return;
    const valid = s.ctx.every((id) => S.tracks.has(id)) && s.order.length === s.ctx.length;
    Object.assign(P, {
      ctx: valid ? s.ctx : [s.cur], order: valid ? s.order : [0], pos: valid ? s.pos : 0,
      manual: (s.manual || []).filter((id) => S.tracks.has(id)), cur: s.cur, fromManual: !!s.fromManual && valid,
      source: s.source, shuffle: !!s.shuffle, repeat: s.repeat || 'off', restoreTime: s.time || 0,
    });
  } catch { /* ignore */ }
}

let saveT = 0;
audio.addEventListener('timeupdate', () => {
  if (!isRealSrc()) return;
  const now = Date.now();
  if (now - saveT > 4000) { saveT = now; saveState(); }
  if (!loopOn) updateProgress();
});
audio.addEventListener('play', () => { if (isRealSrc()) { resumeBoost(); updatePlayState(); startLoop(); } });
audio.addEventListener('playing', () => { errStreak = 0; });
audio.addEventListener('pause', () => { if (isRealSrc()) { updatePlayState(); stopLoop(); saveState(); } });
audio.addEventListener('ended', () => { if (isRealSrc()) next(true); });
audio.addEventListener('loadedmetadata', () => {
  if (!isRealSrc()) return;
  if (pendingSeek > 0) { try { audio.currentTime = pendingSeek; } catch { /* */ } pendingSeek = 0; }
  const t = S.tracks.get(P.loaded);
  if (t && Number.isFinite(audio.duration) && audio.duration > 0 && Math.abs((t.duration || 0) - audio.duration) > 1.5) {
    t.duration = audio.duration;
    db.put('tracks', t);
  }
  updateProgress(true);
  updatePosState();
});
audio.addEventListener('error', () => {
  if (!isRealSrc() || !audio.error) return;
  errStreak++;
  toast('پخش این فایل روی این دستگاه ممکن نیست');
  updatePlayState();
  if (errStreak < 3 && P.ctx.length > 1) setTimeout(() => next(true), 900);
});

/* ---------- media session ---------- */
const coverData = new Map();
async function coverDataUrl(id) {
  if (!id) return null;
  if (coverData.has(id)) return coverData.get(id);
  const b = await db.getBlob('covers', id).catch(() => null);
  if (!b) return null;
  const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.onerror = () => r(null); fr.readAsDataURL(b); });
  if (coverData.size > 30) coverData.clear();
  coverData.set(id, url);
  return url;
}
async function updateMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  const u = await coverDataUrl(t.coverId);
  if (P.cur !== t.id) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: t.album || sourceName(P.source),
      artwork: u ? [{ src: u, sizes: '640x640', type: 'image/jpeg' }] : [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }],
    });
  } catch (e) { console.warn(e); }
}
function updatePosState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  const d = audio.duration;
  if (!Number.isFinite(d) || d <= 0) return;
  try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: clamp(audio.currentTime, 0, d) }); } catch { /* */ }
}
function initMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a, f) => { try { ms.setActionHandler(a, f); } catch { /* unsupported */ } };
  set('play', () => togglePlay());
  set('pause', () => audio.pause());
  set('previoustrack', () => prev());
  set('nexttrack', () => next());
  set('seekto', (d) => { if (d.seekTime != null) { audio.currentTime = d.seekTime; updatePosState(); } });
}

/* ---------- player UI ---------- */
const mini = $('#mini');
const np = $('#np');
let loopOn = false;
let loopId = 0;
let seeking = false;
let seekRatio = 0;
let lastSec = -1;

function startLoop() {
  if (loopOn) return;
  loopOn = true;
  const f = () => { if (!loopOn) return; updateProgress(); loopId = requestAnimationFrame(f); };
  loopId = requestAnimationFrame(f);
}
function stopLoop() { loopOn = false; cancelAnimationFrame(loopId); updateProgress(true); }

function curDuration() {
  const d = audio.duration;
  if (isRealSrc() && Number.isFinite(d) && d > 0) return d;
  return S.tracks.get(P.cur)?.duration || 0;
}
function updateProgress(force) {
  if (document.hidden && !force) return;
  const d = curDuration();
  const c = seeking ? seekRatio * d : (isRealSrc() ? audio.currentTime : P.restoreTime);
  const r = d ? clamp(c / d, 0, 1) : 0;
  mini.querySelector('.mini-prog div').style.transform = `scaleX(${r})`;
  if (np.classList.contains('open') || force) {
    np.querySelector('.seek-fill').style.transform = `scaleX(${r})`;
    np.querySelector('.seek-thumb').style.left = `${r * 100}%`;
    const sec = Math.floor(c);
    if (sec !== lastSec || force) {
      lastSec = sec;
      np.querySelector('.seek-times .cur').textContent = fmtTime(c);
      np.querySelector('.seek-times .dur').textContent = fmtTime(d);
    }
  }
}

function setArt(artEl, t) {
  artEl.style.setProperty('--c', trackColor(t));
  const img = artEl.querySelector('img');
  img.classList.remove('ok');
  img.removeAttribute('src');
  if (!t.coverId) return;
  const id = t.id;
  coverUrl(t.coverId).then((u) => {
    if (!u || P.cur !== id) return;
    img.onload = () => img.classList.add('ok');
    img.src = u;
  });
}

function updateLikeButtons() {
  const liked = P.cur && S.likedSet.has(P.cur);
  [mini.querySelector('.mini-like'), np.querySelector('.np-like')].forEach((b) => {
    b.classList.toggle('liked', !!liked);
    b.querySelector('use').setAttribute('href', liked ? '#i-heart-f' : '#i-heart');
  });
}
function updateModes() {
  const sh = np.querySelector('.c-sh');
  sh.classList.toggle('on', P.shuffle);
  const rp = np.querySelector('.c-rp');
  rp.classList.toggle('on', P.repeat !== 'off');
  rp.querySelector('use').setAttribute('href', P.repeat === 'one' ? '#i-repeat1' : '#i-repeat');
  document.querySelectorAll('[data-act="shuffle-src"]').forEach((b) => b.classList.toggle('on', P.shuffle) || b.classList.toggle('shuf-on', P.shuffle));
}

function updateNow() {
  const t = S.tracks.get(P.cur);
  if (!t) {
    mini.hidden = true;
    document.documentElement.style.setProperty('--mini-h', '0px');
    return;
  }
  const wasHidden = mini.hidden;
  mini.hidden = false;
  document.documentElement.style.setProperty('--mini-h', '64px');
  if (wasHidden) { mini.style.opacity = '0'; mini.style.transform = 'translateY(12px)'; raf2(() => { mini.style.opacity = ''; mini.style.transform = ''; }); }
  const color = trackColor(t);
  mini.style.setProperty('--mc', color);
  mini.querySelector('.t').textContent = t.title;
  mini.querySelector('.s').textContent = t.artist;
  setArt(mini.querySelector('.mini-art'), t);
  np.style.setProperty('--nc', color);
  np.querySelector('.np-meta .t').textContent = t.title;
  np.querySelector('.np-meta .s').textContent = t.artist;
  np.querySelector('.np-src b').textContent = sourceName(P.source) || 'کتابخانه';
  setArt(np.querySelector('.np-art'), t);
  updateLikeButtons();
  updateModes();
  updatePlayState();
  updateProgress(true);
  const hg = curEl && curEl.querySelector('.home-grad');
  if (hg) hg.style.setProperty('--hg', color);
}

function updatePlayState() {
  const playing = isRealSrc() && !audio.paused;
  const ic = playing ? '#i-pause' : '#i-play';
  mini.querySelector('.mini-play use').setAttribute('href', ic);
  np.querySelector('.c-pp use').setAttribute('href', ic);
  np.classList.toggle('paused', !playing);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  markPlaying(document);
  updatePosState();
}

function markPlaying(root) {
  const key = srcKey(P.source);
  const playing = isRealSrc() && !audio.paused;
  document.body.classList.toggle('paused', !playing);
  root.querySelectorAll('.row[data-id]').forEach((r) => r.classList.toggle('playing', r.dataset.id === P.cur));
  root.querySelectorAll('[data-src]').forEach((r) => r.classList.toggle('playing', !!key && r.dataset.src === key));
  root.querySelectorAll('.bigplay').forEach((b) => {
    const v = b.closest('.view');
    const isCur = v && v._ctx && srcKey(v._ctx.src) === key;
    b.querySelector('use').setAttribute('href', isCur && playing ? '#i-pause' : '#i-play');
  });
}

function openNP() {
  if (!P.cur) return;
  np.classList.add('open');
  np.setAttribute('aria-hidden', 'false');
  updateProgress(true);
}
function closeNP() {
  np.classList.remove('open', 'drag');
  np.style.transform = '';
  np.setAttribute('aria-hidden', 'true');
}

function initPlayerUI() {
  const onPact = (a) => {
    switch (a) {
      case 'toggle': togglePlay(); break;
      case 'next': next(); break;
      case 'prev': prev(); break;
      case 'shuffle': toggleShuffle(); break;
      case 'repeat': cycleRepeat(); break;
      case 'close': closeNP(); break;
      case 'like': if (P.cur) toggleLike(P.cur, true); break;
      case 'queue': queuePanel(); break;
      case 'boost': boostSheet(); break;
      case 'more': if (P.cur) trackMenu(P.cur, P.source, true); break;
    }
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pact]');
    if (b) { e.stopPropagation(); onPact(b.dataset.pact); return; }
    if (e.target.closest('#mini')) openNP();
  });

  // mini: swipe to skip
  const inner = mini.querySelector('.mini-inner');
  drag(mini, {
    axis: 'xy',
    start: (axis) => { if (axis === 'x') inner.style.transition = 'none'; },
    move: (axis, dx, dy) => {
      if (axis === 'x') { inner.style.transform = `translateX(${dx}px)`; inner.style.opacity = String(1 - Math.min(1, Math.abs(dx) / 220)); }
    },
    end: (axis, dx, dy, v) => {
      inner.style.transition = 'transform .25s var(--ease), opacity .25s';
      if (axis === 'y') { if (dy < -30) openNP(); return; }
      if (Math.abs(dx) > 80 || Math.abs(v.vx) > 0.5) {
        const dir = dx < 0 ? -1 : 1;
        inner.style.transform = `translateX(${dir * 260}px)`;
        inner.style.opacity = '0';
        setTimeout(() => {
          dir < 0 ? next() : prev();
          inner.style.transition = 'none';
          inner.style.transform = `translateX(${-dir * 120}px)`;
          raf2(() => { inner.style.transition = 'transform .28s var(--ease), opacity .28s'; inner.style.transform = ''; inner.style.opacity = ''; });
        }, 180);
      } else { inner.style.transform = ''; inner.style.opacity = ''; }
    },
  });

  // now playing: drag down to close, swipe artwork to skip
  const art = np.querySelector('.np-art');
  let onArt = false;
  drag(np.querySelector('.np-body'), {
    axis: 'xy',
    filter: (e) => { onArt = !!e.target.closest('.np-art'); return !e.target.closest('.seek-hit'); },
    accept: (axis, dx, dy) => (axis === 'y' ? dy > 0 : onArt),
    start: (axis) => { if (axis === 'y') np.classList.add('drag'); else art.classList.add('swipe'); },
    move: (axis, dx, dy) => {
      if (axis === 'y') np.style.transform = `translateY(${Math.max(0, dy)}px)`;
      else { art.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`; art.style.opacity = String(1 - Math.min(0.7, Math.abs(dx) / 400)); }
    },
    end: (axis, dx, dy, v) => {
      if (axis === 'y') {
        np.classList.remove('drag');
        if (dy > 140 || v.vy > 0.6) closeNP();
        else np.style.transform = '';
        return;
      }
      art.classList.remove('swipe');
      if (Math.abs(dx) > 90 || Math.abs(v.vx) > 0.5) {
        const dir = dx < 0 ? -1 : 1;
        art.style.transform = `translateX(${dir * innerWidth}px) rotate(${dir * 8}deg)`;
        art.style.opacity = '0';
        setTimeout(() => {
          dir < 0 ? next() : prev();
          art.classList.add('swipe');
          art.style.transform = `translateX(${-dir * innerWidth * 0.6}px)`;
          raf2(() => { art.classList.remove('swipe'); art.style.transform = ''; art.style.opacity = ''; });
        }, 200);
      } else { art.style.transform = ''; art.style.opacity = ''; }
    },
  });

  // seek bar
  const seek = np.querySelector('.seek');
  const hit = np.querySelector('.seek-hit');
  const bar = np.querySelector('.seek-bar');
  const ratioAt = (x) => { const r = bar.getBoundingClientRect(); return clamp((x - r.left) / r.width, 0, 1); };
  hit.addEventListener('pointerdown', (e) => {
    if (!P.cur) return;
    seeking = true;
    seek.classList.add('active');
    try { hit.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    seekRatio = ratioAt(e.clientX);
    updateProgress(true);
  });
  hit.addEventListener('pointermove', (e) => { if (seeking) { seekRatio = ratioAt(e.clientX); updateProgress(true); } });
  const endSeek = () => {
    if (!seeking) return;
    seeking = false;
    seek.classList.remove('active');
    const d = curDuration();
    if (isRealSrc()) { try { audio.currentTime = seekRatio * d; } catch { /* */ } }
    else P.restoreTime = seekRatio * d;
    updateProgress(true);
    updatePosState();
    saveState();
  };
  hit.addEventListener('pointerup', endSeek);
  hit.addEventListener('pointercancel', endSeek);
}

/* ================= actions ================= */
function toggleLike(id, animate) {
  if (S.likedSet.has(id)) {
    S.likedSet.delete(id);
    S.liked = S.liked.filter((x) => x !== id);
    toast('از آهنگ‌های لایک‌شده حذف شد', 1500);
  } else {
    S.likedSet.add(id);
    S.liked.unshift(id);
    toast('به آهنگ‌های لایک‌شده اضافه شد', 1500);
  }
  saveLiked();
  updateLikeButtons();
  if (animate) [mini.querySelector('.mini-like'), np.querySelector('.np-like')].forEach((b) => { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); });
  refresh();
}

async function importFlow(plId) {
  const files = await pickFiles($('#file-audio'));
  if (files.length) await importFiles(files, plId);
}

async function importFiles(files, plId) {
  files = files.filter((f) => /^audio\//.test(f.type) || AUDIO_RE.test(f.name));
  if (!files.length) { toast('فایل صوتی انتخاب نشد'); return []; }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const ids = [];
  let added = 0, dup = 0, fail = 0;
  const n = files.length;
  for (let i = 0; i < n; i++) {
    const f = files[i];
    toast(`در حال افزودن ${fa(i + 1)} از ${fa(n)}…<div class="pbar"><i style="width:${Math.round((i / n) * 100)}%"></i></div>`, 0);
    const existing = [...S.tracks.values()].find((t) => t.fileName === f.name && t.size === f.size);
    if (existing) { dup++; ids.push(existing.id); continue; }
    try {
      const m = await readMetadata(f);
      const id = uid();
      let coverId = null, color = null;
      if (m.picture) {
        const r = await processImage(new Blob([m.picture.data], { type: m.picture.mime }));
        if (r) { coverId = `c_${id}`; await db.putBlob('covers', r.blob, coverId); color = r.color; }
      }
      const type = f.type || guessType(f.name);
      await db.putBlob('audio', f.type ? f : new Blob([f], { type }), id);
      const t = { id, title: m.title, artist: m.artist, album: m.album, duration: m.duration, coverId, color, fileName: f.name, size: f.size, type, addedAt: Date.now(), plays: 0 };
      await db.put('tracks', t);
      S.tracks.set(id, t);
      ids.push(id);
      added++;
    } catch (e) {
      console.error('import failed', f.name, e);
      fail++;
    }
  }
  if (plId && S.playlists.has(plId)) await addToPlaylist(plId, ids, true);
  let msg = added ? `${fa(added)} آهنگ اضافه شد` : 'آهنگ جدیدی اضافه نشد';
  if (dup) msg += ` • ${fa(dup)} تکراری`;
  if (fail) msg += ` • ${fa(fail)} خطا`;
  toast(msg, 3000);
  refresh();
  return ids;
}

async function savePlaylist(p) {
  p.updatedAt = Date.now();
  S.playlists.set(p.id, p);
  await db.put('playlists', p);
}
async function createPlaylist(initialIds = [], open = true) {
  const v = await dialog({
    title: 'اسم پلی‌لیستت رو بنویس', big: true, ok: 'ساختن',
    fields: [{ name: 'name', value: `پلی‌لیست من شماره ${fa(S.playlists.size + 1)}` }],
  });
  if (!v || !v.name) return null;
  const p = { id: uid(), name: v.name, desc: '', trackIds: [...new Set(initialIds)], coverId: null, color: null, createdAt: Date.now(), updatedAt: Date.now() };
  await savePlaylist(p);
  if (open) go('col', { type: 'playlist', id: p.id });
  else refresh();
  if (initialIds.length) toast(`به «${esc(p.name)}» اضافه شد`);
  return p;
}
async function addToPlaylist(plId, ids, quiet) {
  const p = S.playlists.get(plId);
  if (!p) return;
  const fresh = ids.filter((id) => !p.trackIds.includes(id));
  p.trackIds.push(...fresh);
  await savePlaylist(p);
  if (!quiet) toast(fresh.length ? `به «${esc(p.name)}» اضافه شد` : `قبلاً توی «${esc(p.name)}» بود`);
  refresh();
}
async function removeFromPlaylist(plId, id) {
  const p = S.playlists.get(plId);
  if (!p) return;
  p.trackIds = p.trackIds.filter((x) => x !== id);
  await savePlaylist(p);
  toast(`از «${esc(p.name)}» حذف شد`);
  refresh();
}

async function deleteTrack(id) {
  const t = S.tracks.get(id);
  if (!t) return;
  const ok = await confirmDlg('حذف از دستگاه؟', `«${t.title}» از همه پلی‌لیست‌ها و حافظه گوشی حذف می‌شه.`, 'حذف');
  if (!ok) return;
  if (P.cur === id) {
    const hasOther = P.ctx.length > 1 || P.manual.some((x) => x !== id);
    removeFromPlayback(id);
    if (hasOther && P.ctx.length) { loadTrack(ctxTrackAt(Math.min(P.pos, P.order.length - 1)), !audio.paused); }
    else { audio.pause(); audio.removeAttribute('src'); P.cur = null; P.loaded = null; P.ctx = []; P.order = []; updateNow(); }
  } else removeFromPlayback(id);
  S.tracks.delete(id);
  await db.del('tracks', id);
  await db.del('audio', id);
  if (t.coverId) { await db.del('covers', t.coverId); dropCover(t.coverId); }
  if (S.likedSet.has(id)) { S.likedSet.delete(id); S.liked = S.liked.filter((x) => x !== id); saveLiked(); }
  for (const p of S.playlists.values()) {
    if (p.trackIds.includes(id)) { p.trackIds = p.trackIds.filter((x) => x !== id); await db.put('playlists', p); }
  }
  saveState();
  toast('آهنگ حذف شد');
  refresh();
}

async function deletePlaylist(id) {
  const p = S.playlists.get(id);
  if (!p) return;
  const ok = await confirmDlg('حذف پلی‌لیست؟', `«${p.name}» حذف می‌شه. آهنگ‌ها توی کتابخانه می‌مونن.`, 'حذف');
  if (!ok) return;
  S.playlists.delete(id);
  await db.del('playlists', id);
  if (p.coverId) { await db.del('covers', p.coverId); dropCover(p.coverId); }
  S.recent = S.recent.filter((k) => k !== `playlist:${id}`);
  saveRecent();
  toast('پلی‌لیست حذف شد');
  const e = topEntry();
  if (e.v === 'col' && e.p.id === id) back();
  else refresh();
}

/* ---------- menus ---------- */
function goFromNP(v, p) { closeNP(); setTimeout(() => go(v, p), np.classList.contains('open') ? 0 : 60); }

function trackMenu(id, ctxSrc, fromNP) {
  const t = S.tracks.get(id);
  if (!t) return;
  const liked = S.likedSet.has(id);
  const inPl = ctxSrc && ctxSrc.type === 'playlist' && S.playlists.has(ctxSrc.id);
  const opt = (o, ic, label, cls = '') => `<button class="opt ${cls}" data-o="${o}">${icon(ic, o === 'like' && liked ? 'on' : '')}<span class="grow">${label}</span></button>`;
  sheet(`<div class="sh-head">${trackArt(t)}<div><div class="t" dir="auto">${esc(t.title)}</div><div class="s" dir="auto">${esc(t.artist)}</div></div></div>
    <div class="sh-body">
      ${opt('like', liked ? 'heart-f' : 'heart', liked ? 'حذف از آهنگ‌های لایک‌شده' : 'افزودن به آهنگ‌های لایک‌شده')}
      ${opt('addpl', 'plus-c', 'افزودن به پلی‌لیست')}
      ${inPl ? opt('rmpl', 'minus-c', 'حذف از این پلی‌لیست') : ''}
      ${opt('next', 'playnext', 'پخش بعدی')}
      ${opt('queue', 'addq', 'افزودن به صف')}
      ${opt('artist', 'user', 'رفتن به هنرمند')}
      ${t.album ? opt('album', 'album', 'رفتن به آلبوم') : ''}
      ${opt('edit', 'edit', 'ویرایش اطلاعات آهنگ')}
      ${opt('del', 'trash', 'حذف از دستگاه', 'danger')}
    </div>`, (o, b, close) => {
    close();
    switch (o) {
      case 'like': toggleLike(id); break;
      case 'addpl': setTimeout(() => addToPlaylistSheet([id]), 200); break;
      case 'rmpl': removeFromPlaylist(ctxSrc.id, id); break;
      case 'next': playNextTrack(id); break;
      case 'queue': addToQueue([id]); break;
      case 'artist': fromNP ? goFromNP('col', { type: 'artist', id: t.artist }) : go('col', { type: 'artist', id: t.artist }); break;
      case 'album': fromNP ? goFromNP('col', { type: 'album', id: t.album }) : go('col', { type: 'album', id: t.album }); break;
      case 'edit': setTimeout(() => editTrack(id), 150); break;
      case 'del': deleteTrack(id); break;
    }
  });
}

function addToPlaylistSheet(ids) {
  const pls = [...S.playlists.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  sheet(`<div class="sh-title">افزودن به پلی‌لیست</div>
    <div style="text-align:center;padding:0 0 10px"><button class="btn sm" data-o="new">پلی‌لیست جدید</button></div>
    <div class="sh-body">${pls.map((p) => {
    const has = ids.every((id) => p.trackIds.includes(id));
    return `<div class="row ${has ? 'sel' : ''}" data-o="pl" data-id="${p.id}" data-pl="${p.id}">${playlistArt(p)}
        <div class="meta"><div class="t" dir="auto">${esc(p.name)}</div><div class="s"><span>${fa(p.trackIds.length)} آهنگ</span></div></div>
        <span class="chk">${icon(has ? 'check-c' : 'plus-c')}</span></div>`;
  }).join('') || '<div class="foot-note" style="text-align:center">هنوز پلی‌لیستی نساختی</div>'}</div>`, (o, b, close) => {
    close();
    if (o === 'new') setTimeout(() => createPlaylist(ids, false), 150);
    if (o === 'pl') addToPlaylist(b.dataset.pl, ids);
  });
}

function playlistMenu(id) {
  const p = S.playlists.get(id);
  if (!p) return;
  sheet(`<div class="sh-head">${playlistArt(p)}<div><div class="t" dir="auto">${esc(p.name)}</div><div class="s">${fa(p.trackIds.length)} آهنگ</div></div></div>
    <div class="sh-body">
      <button class="opt" data-o="add">${icon('plus-c')}<span class="grow">افزودن آهنگ</span></button>
      <button class="opt" data-o="edit">${icon('edit')}<span class="grow">ویرایش پلی‌لیست</span></button>
      <button class="opt" data-o="queue">${icon('addq')}<span class="grow">افزودن به صف</span></button>
      <button class="opt danger" data-o="del">${icon('trash')}<span class="grow">حذف پلی‌لیست</span></button>
    </div>`, (o, b, close) => {
    close();
    if (o === 'add') setTimeout(() => addSongsPanel(id), 150);
    if (o === 'edit') setTimeout(() => editPlaylist(id), 150);
    if (o === 'queue') { const ids = sourceIds({ type: 'playlist', id }); if (ids.length) addToQueue(ids); }
    if (o === 'del') deletePlaylist(id);
  });
}

async function settingsSheet() {
  let est = { usage: 0, quota: 0 };
  let persisted = false;
  try { if (navigator.storage?.estimate) est = await navigator.storage.estimate(); } catch { /* */ }
  try { if (navigator.storage?.persisted) persisted = await navigator.storage.persisted(); } catch { /* */ }
  const pct = est.quota ? clamp((est.usage / est.quota) * 100, 1, 100) : 0;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  sheet(`<div class="sh-title">تنظیمات</div>
    <div class="stor"><b>فضای ذخیره‌سازی</b>
      <div class="bar2"><i style="width:${pct}%"></i></div>
      <div class="row2"><span>${fmtBytes(est.usage)} استفاده‌شده</span><span>${est.quota ? `از ${fmtBytes(est.quota)}` : ''}</span></div>
      <div class="row2" style="margin-top:6px"><span>${fa(S.tracks.size)} آهنگ • ${fa(S.playlists.size)} پلی‌لیست</span><span>${persisted ? 'حافظه دائمی ✓' : ''}</span></div>
    </div>
    <div class="sh-body">
      <button class="opt" data-o="import">${icon('upload')}<span class="grow">افزودن آهنگ از فایل‌ها</span></button>
      <button class="opt" data-o="boost">${icon('vol')}<span class="grow">تقویت صدا</span><span style="color:var(--sub);font-size:14px">${fa(BOOST.value)}٪</span></button>
      ${standalone ? '' : `<button class="opt" data-o="howto">${icon('plus-c')}<span class="grow">نصب روی صفحه اصلی</span></button>`}
      <button class="opt danger" data-o="wipe">${icon('trash')}<span class="grow">پاک کردن همه داده‌ها</span></button>
      <div class="ver">نوا • نسخه ${fa(VERSION)} • کاملاً آفلاین</div>
    </div>`, async (o, b, close) => {
    if (o === 'import') { importFlow(); close(); return; }
    close();
    if (o === 'boost') setTimeout(boostSheet, 200);
    if (o === 'howto') dialog({ title: 'نصب روی آیفون', text: 'در سافاری دکمه اشتراک‌گذاری (مربع با فلش رو به بالا) رو بزن، بعد «Add to Home Screen» رو انتخاب کن.', ok: 'فهمیدم', cancel: 'بستن' });
    if (o === 'wipe') {
      const ok = await confirmDlg('همه چیز پاک بشه؟', 'همه آهنگ‌ها، پلی‌لیست‌ها و لایک‌ها از این دستگاه حذف می‌شن و قابل برگشت نیست.', 'پاک کن');
      if (!ok) return;
      audio.pause();
      await db.clearAll();
      localStorage.removeItem('nava.player');
      location.reload();
    }
  });
}

/* ---------- full panels ---------- */
function queuePanel() {
  const panel = fullPanel(`<div class="full-head"><button class="icon" data-q="close">${icon('down')}</button><h3>صف پخش</h3><span style="width:44px"></span></div><div class="full-body"></div>`);
  const body = $('.full-body', panel.el);
  const render = () => {
    const t = S.tracks.get(P.cur);
    if (!t) { panel.close(); return; }
    const upcoming = P.order.slice(P.pos + 1).map((i) => P.ctx[i]).filter((id) => S.tracks.has(id)).slice(0, 100);
    const qrow = (tr, kind, i, rm) => `<div class="row" data-q="${kind}" data-i="${i}" data-id="${tr.id}">${trackArt(tr)}
      <div class="meta"><div class="t" dir="auto">${esc(tr.title)}</div><div class="s"><span dir="auto">${esc(tr.artist)}</span></div></div>
      ${rm ? `<button class="icon more" data-q="rm" data-i="${i}">${icon('minus-c')}</button>` : ''}</div>`;
    body.innerHTML = `<div class="qh">در حال پخش</div>${qrow(t, 'cur', 0, false).replace('class="row"', 'class="row playing"')}
      ${P.manual.length ? `<div class="qh" style="display:flex;justify-content:space-between;align-items:center">بعدی در صف <button class="btn sm ghost" data-q="clear">پاک کردن صف</button></div>
        ${P.manual.map((id, i) => S.tracks.get(id) && qrow(S.tracks.get(id), 'man', i, true)).join('')}` : ''}
      ${upcoming.length ? `<div class="qh">بعدی از <small dir="auto">${esc(sourceName(P.source))}</small></div>${upcoming.map((id, i) => qrow(S.tracks.get(id), 'ctx', i, false)).join('')}` : ''}`;
    hydrate(body);
  };
  render();
  panel.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    const i = +b.dataset.i;
    switch (b.dataset.q) {
      case 'close': panel.close(); return;
      case 'clear': P.manual = []; saveState(); break;
      case 'rm': e.stopPropagation(); P.manual.splice(i, 1); saveState(); break;
      case 'man': { const [id] = P.manual.splice(i, 1); P.fromManual = true; loadTrack(id, true); break; }
      case 'ctx': P.pos = P.pos + 1 + i; P.fromManual = false; loadTrack(ctxTrackAt(P.pos), true); break;
      default: return;
    }
    setTimeout(render, 30);
  });
}

function addSongsPanel(plId) {
  const p = S.playlists.get(plId);
  if (!p) return;
  const panel = fullPanel(`<div class="full-head"><span style="width:64px"></span><h3>افزودن به پلی‌لیست</h3><button class="txtbtn ac" data-a="done">تمام</button></div>
    <div style="padding:12px 16px 4px"><label class="sfield" style="background:#2a2a2a;color:#fff">${icon('search')}<input type="search" placeholder="جستجو در کتابخانه" style="color:#fff" autocomplete="off"></label></div>
    <div class="full-body"><div class="row" data-a="files"><div class="art" style="--c:#2a2a2a">${icon('upload', 'ph')}</div><div class="meta"><div class="t" style="font-weight:600">افزودن از فایل‌های گوشی</div><div class="s"><span>آهنگ جدید وارد کن و مستقیم به پلی‌لیست اضافه کن</span></div></div></div><div class="list"></div></div>`);
  const list = $('.list', panel.el);
  const input = $('input', panel.el);
  const render = () => {
    const nq = norm(input.value);
    const tracks = byAdded().filter((t) => !nq || norm(`${t.title} ${t.artist} ${t.album}`).includes(nq));
    list.innerHTML = tracks.map((t) => {
      const has = p.trackIds.includes(t.id);
      return `<div class="row ${has ? 'sel' : ''}" data-a="tog" data-id="${t.id}">${trackArt(t)}
        <div class="meta"><div class="t" dir="auto">${esc(t.title)}</div><div class="s"><span dir="auto">${esc(t.artist)}</span></div></div>
        <span class="chk icon">${icon(has ? 'check-c' : 'plus-c')}</span></div>`;
    }).join('') || '<div class="foot-note" style="text-align:center">آهنگی پیدا نشد</div>';
    hydrate(list);
  };
  render();
  input.addEventListener('input', render);
  panel.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'done') { panel.close(); refresh(); }
    if (b.dataset.a === 'files') {
      const files = await pickFiles($('#file-audio'));
      if (files.length) { await importFiles(files, plId); render(); }
    }
    if (b.dataset.a === 'tog') {
      const id = b.dataset.id;
      const has = p.trackIds.includes(id);
      p.trackIds = has ? p.trackIds.filter((x) => x !== id) : [...p.trackIds, id];
      b.classList.toggle('sel', !has);
      b.querySelector('use').setAttribute('href', has ? '#i-plus-c' : '#i-check-c');
      await savePlaylist(p);
    }
  });
}

function editPlaylist(id) {
  const p = S.playlists.get(id);
  if (!p) return;
  let order = p.trackIds.filter((x) => S.tracks.has(x));
  let newCover = null;
  let removeCover = false;
  const panel = fullPanel(`<div class="full-head"><button class="txtbtn" data-e="cancel">لغو</button><h3>ویرایش پلی‌لیست</h3><button class="txtbtn ac" data-e="save">ذخیره</button></div>
    <div class="full-body">
      <div class="edit-cover"><div class="cov"></div><button class="link" data-e="cover">تغییر تصویر</button></div>
      <div class="edit-fields">
        <label class="field"><span>نام</span><input name="name" value="${esc(p.name)}" dir="auto" autocomplete="off"></label>
        <label class="field"><span>توضیحات</span><textarea name="desc" dir="auto" placeholder="یه توضیح کوتاه اضافه کن">${esc(p.desc || '')}</textarea></label>
      </div>
      <div class="list"></div>
    </div>`);
  const cov = $('.cov', panel.el);
  const list = $('.list', panel.el);
  let previewUrl = null;
  const renderCover = () => {
    if (newCover) cov.innerHTML = `<div class="art" style="--c:${newCover.color}"><img class="ok" src="${previewUrl}" alt=""></div>`;
    else if (removeCover || !p.coverId) cov.innerHTML = playlistArt({ ...p, coverId: null, trackIds: order });
    else cov.innerHTML = playlistArt(p);
    hydrate(cov);
  };
  const renderList = () => {
    list.innerHTML = order.map((tid, i) => {
      const t = S.tracks.get(tid);
      return `<div class="erow" data-i="${i}"><button class="icon rm" data-e="rm" data-i="${i}">${icon('minus-c')}</button>${trackArt(t)}
        <div class="meta"><div class="t" dir="auto">${esc(t.title)}</div><div class="s" dir="auto">${esc(t.artist)}</div></div>
        <div class="handle">${icon('grip')}</div></div>`;
    }).join('');
    hydrate(list);
  };
  renderCover();
  renderList();

  list.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.handle');
    if (!h) return;
    e.preventDefault();
    const row = h.closest('.erow');
    const rows = [...list.children];
    const from = rows.indexOf(row);
    const rh = row.offsetHeight;
    const sy = e.clientY;
    let to = from;
    row.classList.add('dragging');
    try { h.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    const move = (ev) => {
      const dy = ev.clientY - sy;
      row.style.transform = `translateY(${dy}px)`;
      to = clamp(from + Math.round(dy / rh), 0, rows.length - 1);
      rows.forEach((r, i) => {
        if (r === row) return;
        let s = 0;
        if (from < to && i > from && i <= to) s = -rh;
        if (from > to && i < from && i >= to) s = rh;
        r.style.transform = s ? `translateY(${s}px)` : '';
      });
    };
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.removeEventListener('pointercancel', up);
      const [m] = order.splice(from, 1);
      order.splice(to, 0, m);
      renderList();
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  });

  panel.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    switch (b.dataset.e) {
      case 'cancel': if (previewUrl) URL.revokeObjectURL(previewUrl); panel.close(); break;
      case 'rm': order.splice(+b.dataset.i, 1); renderList(); if (!p.coverId || removeCover) renderCover(); break;
      case 'cover': {
        const hasCustom = (p.coverId && !removeCover) || newCover;
        if (hasCustom) {
          sheet(`<div class="sh-body"><button class="opt" data-o="pick">${icon('image')}<span class="grow">انتخاب عکس جدید</span></button>
            <button class="opt danger" data-o="rm">${icon('trash')}<span class="grow">حذف تصویر</span></button></div>`, (o, bb, close) => {
            close();
            if (o === 'pick') pickCover();
            if (o === 'rm') { newCover = null; removeCover = true; renderCover(); }
          });
        } else pickCover();
        break;
      }
      case 'save': {
        const name = panel.el.querySelector('[name=name]').value.trim() || p.name;
        p.name = name;
        p.desc = panel.el.querySelector('[name=desc]').value.trim();
        p.trackIds = order;
        if (newCover) {
          if (p.coverId) { await db.del('covers', p.coverId); dropCover(p.coverId); }
          p.coverId = `p_${uid()}`;
          await db.putBlob('covers', newCover.blob, p.coverId);
          p.color = newCover.color;
        } else if (removeCover && p.coverId) {
          await db.del('covers', p.coverId);
          dropCover(p.coverId);
          p.coverId = null;
          p.color = null;
        }
        await savePlaylist(p);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        panel.close();
        refresh();
        toast('ذخیره شد', 1400);
        break;
      }
    }
  });
  async function pickCover() {
    const [f] = await pickFiles($('#file-image'));
    if (!f) return;
    const r = await processImage(f, 800);
    if (!r) { toast('این عکس قابل استفاده نیست'); return; }
    newCover = r;
    removeCover = false;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(r.blob);
    renderCover();
  }
}

function editTrack(id) {
  const t = S.tracks.get(id);
  if (!t) return;
  let newCover = null;
  let previewUrl = null;
  const panel = fullPanel(`<div class="full-head"><button class="txtbtn" data-e="cancel">لغو</button><h3>ویرایش آهنگ</h3><button class="txtbtn ac" data-e="save">ذخیره</button></div>
    <div class="full-body">
      <div class="edit-cover"><div class="cov">${trackArt(t)}</div><button class="link" data-e="cover">تغییر کاور</button></div>
      <div class="edit-fields">
        <label class="field"><span>نام آهنگ</span><input name="title" value="${esc(t.title)}" dir="auto" autocomplete="off"></label>
        <label class="field"><span>هنرمند</span><input name="artist" value="${esc(t.artist)}" dir="auto" autocomplete="off"></label>
        <label class="field"><span>آلبوم</span><input name="album" value="${esc(t.album || '')}" dir="auto" autocomplete="off"></label>
        <div class="foot-note" style="padding:14px 0" dir="auto">${esc(t.fileName || '')} • ${fmtBytes(t.size)}</div>
      </div>
    </div>`);
  panel.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    if (b.dataset.e === 'cancel') { if (previewUrl) URL.revokeObjectURL(previewUrl); panel.close(); }
    if (b.dataset.e === 'cover') {
      const [f] = await pickFiles($('#file-image'));
      if (!f) return;
      const r = await processImage(f, 640);
      if (!r) { toast('این عکس قابل استفاده نیست'); return; }
      newCover = r;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(r.blob);
      $('.cov', panel.el).innerHTML = `<div class="art" style="--c:${r.color}"><img class="ok" src="${previewUrl}" alt=""></div>`;
    }
    if (b.dataset.e === 'save') {
      const v = (n) => panel.el.querySelector(`[name=${n}]`).value.trim();
      t.title = v('title') || t.title;
      t.artist = v('artist') || 'هنرمند ناشناس';
      t.album = v('album');
      if (newCover) {
        if (t.coverId) { await db.del('covers', t.coverId); dropCover(t.coverId); coverData.delete(t.coverId); }
        t.coverId = `c_${uid()}`;
        await db.putBlob('covers', newCover.blob, t.coverId);
        t.color = newCover.color;
      }
      await db.put('tracks', t);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      panel.close();
      if (P.cur === id) { updateNow(); updateMediaSession(t); }
      refresh();
      toast('ذخیره شد', 1400);
    }
  });
}

/* ================= view click delegation ================= */
function initViews() {
  $('#views').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const view = a.closest('.view');
    const ctx = view && view._ctx;
    switch (a.dataset.act) {
      case 'back': back(); break;
      case 'open': go('col', parseKey(a.dataset.src)); break;
      case 'play-row': {
        if (!ctx) return;
        const id = a.dataset.id;
        if (P.cur === id && srcKey(P.source) === srcKey(ctx.src)) { if (audio.paused || !isRealSrc()) togglePlay(); openNP(); return; }
        playContext(ctx.ids, +a.dataset.i, ctx.src);
        break;
      }
      case 'play-sec': {
        const sec = a.closest('[data-sec]').dataset.sec;
        const ids = view._secs[sec];
        if (sec === 'added') playContext(ids, +a.dataset.i, { type: 'all' });
        else playContext(ids, +a.dataset.i, { type: 'top' });
        break;
      }
      case 'track-more': trackMenu(a.dataset.id, ctx && ctx.src); break;
      case 'play-src': {
        if (!ctx || !ctx.ids.length) return;
        if (srcKey(P.source) === srcKey(ctx.src) && P.cur) togglePlay();
        else playContext(ctx.ids, null, ctx.src);
        break;
      }
      case 'shuffle-src': {
        toggleShuffle();
        a.classList.toggle('on', P.shuffle);
        a.classList.toggle('shuf-on', P.shuffle);
        break;
      }
      case 'import': importFlow(ctx && ctx.src.type === 'playlist' ? ctx.src.id : undefined); break;
      case 'new-pl': createPlaylist(); break;
      case 'settings': settingsSheet(); break;
      case 'pl-add': addSongsPanel(ctx.src.id); break;
      case 'pl-edit': editPlaylist(ctx.src.id); break;
      case 'pl-more': playlistMenu(ctx.src.id); break;
      case 'chip': S.prefs.libChip = S.prefs.libChip === a.dataset.v ? null : a.dataset.v; savePrefs(); refresh(); break;
      case 'sort': S.prefs.libSort = S.prefs.libSort === 'recent' ? 'alpha' : 'recent'; savePrefs(); refresh(); break;
    }
  });
  document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
}

/* ================= boot ================= */
async function boot() {
  try {
    const [tracks, pls, liked, recent, prefs] = await Promise.all([
      db.getAll('tracks'), db.getAll('playlists'), db.get('meta', 'liked'), db.get('meta', 'recent'), db.get('meta', 'prefs'),
    ]);
    tracks.forEach((t) => S.tracks.set(t.id, t));
    pls.forEach((p) => S.playlists.set(p.id, p));
    S.liked = (liked || []).filter((id) => S.tracks.has(id));
    S.likedSet = new Set(S.liked);
    S.recent = recent || [];
    if (prefs) Object.assign(S.prefs, prefs);
  } catch (e) {
    console.error(e);
    toast('خطا در باز کردن حافظه دستگاه', 5000);
  }
  restoreState();
  initViews();
  initPlayerUI();
  initEdgeBack();
  initMediaSession();
  show('fade');
  updateNow();

  document.addEventListener('touchend', unlockAudio, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { saveState(); if (!document.hidden) { updateProgress(true); if (!audio.paused) resumeBoost(); } });
  updateBoostUI();
  addEventListener('pagehide', saveState);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw failed', e));
  }
}
boot();
