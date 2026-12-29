import { Renderer, parseProxy } from './shader.js';
import { buildQuickProxy, loadImage } from './quickproxy.js';
import { initTools, fmtBytes } from './tools.js';
import { initUpload } from './upload.js';
import { initAlbumList } from './albumlist.js';
import { initAlbumFilter } from './albumfilter.js';
import { initAlbumPane, SORTS as ALBUM_SORTS } from './albumpane.js';
import { outToSrc, srcToOut, geoMatrix, applyH } from './geo.js';
import { initLocal, newMask, MAX_MASKS } from './local.js';
import { initVideoEditor } from './vedit.js';
import { attachZoom } from './zoom.js';
import { initScrubber, monthName } from './scrubber.js';
import { initThumbWait } from './thumbwait.js';
import { initPrint, printDialog } from './print.js';
import { initManage, renderKeywords, keywordsDialog, exportDialog, versionsDialog, compareView, mergeDialog, denoiseDialog, loadTags, tagName } from './manage.js';
import {
  defaultRecipe, mergeRecipe, clone, curveLut, wbMult, wbFromNeutral, isDefaultCurve,
  HSL_NAMES, HSL_COLORS,
} from './recipe.js';

// ====================================================================== utils
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toLogin() {
  location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash);
}
/** fetch() that sends the user to the login page when the session expired */
async function authFetch(path, opts) {
  const r = await fetch(path, opts);
  if (r.status === 401) {
    const j = await r.clone().json().catch(() => ({}));
    if (j.login) { toLogin(); throw new Error('Nicht angemeldet'); }
  }
  return r;
}

async function api(path, opts = {}) {
  const o = { ...opts, headers: { ...(opts.headers || {}) } };
  if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers['content-type'] = 'application/json'; delete o.json; }
  const r = await authFetch(path, o);
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = j.error || j.detail || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  // a background task was started: show it in the task list at once
  if (o.method === 'POST' && TASK_START.test(path)) setTimeout(() => tasks.refresh(), 150);
  // photos deleted, moved, added to albums …: the album counts on the left anew
  if (o.method && o.method !== 'GET' && ALBUM_CHANGE.test(path)) albumsChanged();
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r;
}
const ALBUM_CHANGE = /^\/api\/(delete$|families\/delete|originals\/trash|cleanup\/trash|version\/|versions\/|stack-member\/|replace-original\/|albums\/(add|remove|rename|delete|merge|share|unshare)|stack-albums\/fix|fakeraw\/fix|rotation\/fix|duplicates\/fix|gaps\/(add|undo)|export\/|upload\/album)/;
let albumsTimer = 0;
/** reload the album list a moment later (several changes in a row: once) */
function albumsChanged(ms = 600) { clearTimeout(albumsTimer); albumsTimer = setTimeout(() => loadAlbums(), ms); }
const TASK_START = /^\/api\/(auto\/batch|merge|denoise|download|print|video\/[^/]+\/export|(rotation|duplicates)\/(scan|fix)|gaps\/scan|fakeraw\/(scan|fix)|import\/(scan|apply|refresh-presets))/;

function toast(msg, { error = false, ms = 4000, html = false } = {}) {
  const t = $('#toast');
  if (html) t.innerHTML = msg; else t.textContent = msg;
  t.classList.toggle('err', error);
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

/** news from the background: does not take away a toast whose button ("Rückgängig") can still be used */
function notice(msg, opt) {
  if ($('#toast:not(.hidden) .toast-act')) setTimeout(() => notice(msg, opt), 700);
  else toast(msg, opt);
}

/** a toast with a button (e.g. "Entrauschen + Auto") */
function actionToast(msg, label, fn, { ms = 12000 } = {}) {
  toast(msg, { ms });
  $('#toast').append(' ', h('button', { class: 'small primary toast-act', onclick: () => { $('#toast').classList.add('hidden'); fn(); } }, label));
}

function getPath(o, p) { return p.split('.').reduce((a, k) => a[k], o); }
function setPath(o, p, v) {
  const ks = p.split('.'); const last = ks.pop();
  ks.reduce((a, k) => a[k], o)[last] = v;
}

const H2F = (() => {
  const t = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const s = i & 0x8000 ? -1 : 1, e = (i >> 10) & 0x1f, f = i & 0x3ff;
    t[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024);
  }
  return t;
})();

initThumbWait();

// ====================================================================== state
const S = {
  ai: {}, eraseSeq: 0,
  view: 'library',
  lib: { items: [], page: 1, next: null, loading: false, query: '', albumId: null, fav: false, drafts: false,
    filters: JSON.parse(sessionStorage.getItem('darkroom-filters') || '{}'),
    sort: (() => { try { return JSON.parse(localStorage.getItem('darkroom-list-sort')) || { key: 'date', dir: 'desc' }; } catch { return { key: 'date', dir: 'desc' }; } })() },
  sel: new Set(), selecting: false, lastPick: null,
  id: null, info: null, mode: 'raw', recipe: null, px: null,
  history: [], hIndex: -1,
  zoom: 'fit', center: [0.5, 0.5],
  tool: null, before: false, status: null,
  presets: [], clipboard: null, clip: 0, hoverId: null,
};
let R = null; // renderer
// the edited look while a photo is being saved: its tile and the viewer show the picture
// rendered here (with "Speichert…"), not Immich's old one or none at all
const savingLook = new Map(); // tile id -> { url, orig }
const savingNow = new Set(); // photos saved with the editor's button right now
const lookUrl = (id) => savingLook.get(id)?.url || null;
const coarse = matchMedia('(any-pointer: coarse)'); // a touch screen (also in the desktop layout)
window.__darkroom = S; // for debugging / tests

// ====================================================================== routing
let tools = null;
let local = null; // masks + spot removal (local.js)
let vedit = null; // video editor (vedit.js)
// Every history entry carries its depth (history.state.depth): "back" from the viewer jumps straight
// to the overview it was opened from (photos, album, day), however many photos, editor visits or
// versions came in between.
const nav = (() => {
  let list = null;
  try { list = JSON.parse(sessionStorage.getItem('darkroom-list') || 'null'); } catch { /* ignore */ }
  return { depth: 0, first: true, replacing: false, list, expect: null };
})();
/** location.replace that keeps the depth of the entry it replaces */
function replaceHash(h) {
  if (location.hash === h || (!location.hash && h === '#/')) return;
  nav.replacing = true;
  location.replace(h);
}
window.__replaceHash = replaceHash; // (vedit.js)
function trackHistory() {
  const st = history.state;
  const replaced = nav.replacing;
  nav.replacing = false;
  if (st && typeof st.depth === 'number') nav.depth = st.depth;
  else {
    if (!nav.first && !replaced) nav.depth += 1; // a new entry (link, typed address); else: the first one, or replaced in place
    history.replaceState({ ...(st || {}), depth: nav.depth }, '');
    // the entries from here on were cut off (or replaced): the overview is gone if it was one of them
    if (nav.list && nav.depth <= nav.list.depth && !isListHash(location.hash)) setList(null);
  }
  nav.first = false;
}
function setList(l) {
  nav.list = l;
  try { sessionStorage.setItem('darkroom-list', JSON.stringify(l)); } catch { /* ignore */ }
}
/** back to the overview the photo was opened from, through the history (no new entry);
 *  want: which overviews qualify (hash test). false when there is none to go back to. */
function goToList(want) {
  const L = nav.list;
  if (!L || nav.depth <= L.depth || (want && !want(L.hash))) return false;
  nav.expect = L.hash;
  history.go(L.depth - nav.depth);
  return true;
}
const isListHash = (h) => h === '' || h === '#' || h === '#/' || /^#\/(album|day)\//.test(h) || /^#\/albums/.test(h);
function route() {
  trackHistory();
  if (nav.expect) { // arrived where goToList aimed? (else the history was not what we thought)
    const want = nav.expect; nav.expect = null;
    if (!isListHash(location.hash)) { replaceHash(want); return; }
  }
  if (isListHash(location.hash)) setList({ depth: nav.depth, hash: location.hash || '#/' });
  const m = location.hash.match(/^#\/edit\/([0-9a-f-]+)/i);
  const t = location.hash.match(/^#\/tools(?:\/([\w-]+))?/);
  const vw = location.hash.match(/^#\/view\/([0-9a-f-]+)/i);
  const ve = location.hash.match(/^#\/video\/([0-9a-f-]+)/i);
  const br = S.backReplace;
  S.backReplace = null;
  if (vw && br && vw[1] === br.from) { replaceHash(`#/view/${br.to}`); return; } // back from the editor: show the saved version
  if (ve) { if (S.view === 'vedit' && vedit.state.id && vedit.state.id !== ve[1]) S.fromViewer = null; showView('vedit'); vedit.open(ve[1]); return; } // another video typed in: back goes to its viewer
  const al = location.hash.match(/^#\/album\/([\w-]+)/);
  const dm = location.hash.match(/^#\/day\/(\d{4}-\d\d-\d\d)/);
  if (dm) {
    if (S.lib.albumId) { S.lib.albumId = null; renderAlbumChip(); $$('#collections li').forEach((x) => x.classList.toggle('active', x.dataset.coll === 'all')); }
    if (S.lib.filters.day !== dm[1]) { setFilters({ day: dm[1] }); renderFilterPanel(); $('#grid-wrap').scrollTop = 0; }
    showView('library');
    return;
  }
  // leaving a memory's day (back gesture, "Fotos"): all photos again
  if (!m && !vw && !t && S.lib.filters.day) { const f = { ...S.lib.filters }; delete f.day; setFilters(f); renderFilterPanel(); }
  if (al) {
    if (goneAlbums.has(al[1])) { // deleted or merged meanwhile (back gesture): the merged album or the overview
      const to = goneAlbums.get(al[1]);
      replaceHash(to ? `#/album/${to}` : '#/albums');
      return;
    }
    if (S.lib.albumId !== al[1]) selectCollection({ albumId: al[1] }, $('#coll-album'));
    showView('library');
    return;
  }
  if (!m && !vw && !t && S.lib.albumId) selectCollection({}, $('#collections li[data-coll="all"]')); // back from an album
  if (m) { if (S.id !== m[1] || S.reload === m[1]) openAsset(m[1]); showView('develop'); }
  else if (vw) { showView('viewer'); openViewer(vw[1]); }
  else if (t) { showView('tools'); tools.open(t[1]); }
  else if (/^#\/albums/.test(location.hash)) showView('albums');
  else showView('library');
}
window.addEventListener('hashchange', route);

function showView(v) {
  if (S.view === 'develop' && v !== 'develop') leaveAsset();
  if (v === 'develop' && S.view !== 'develop') {
    autoDefault(); // coming into the editor: the chosen start profile
    // phone: the controls open or closed, as set ("last": as they were)
    if (S.mobile && settings.mSheet !== 'last' && S.mcat !== undefined) {
      const want = settings.mSheet === 'closed' ? '' : 'light';
      if (S.mcat !== want) setCat(want || S.mcat);
    }
  }
  if (S.view === 'vedit' && v !== 'vedit') vedit?.leave();
  if (S.view === 'viewer' && v !== 'viewer') vMediaStop();
  S.view = v;
  document.body.dataset.view = v;
  $('#library').classList.toggle('hidden', v !== 'library');
  $('#develop').classList.toggle('hidden', v !== 'develop');
  $('#tools').classList.toggle('hidden', v !== 'tools');
  $('#albums-view').classList.toggle('hidden', v !== 'albums');
  $('#viewer').classList.toggle('hidden', v !== 'viewer');
  $('#vedit').classList.toggle('hidden', v !== 'vedit');
  $('#ve-tools').classList.toggle('hidden', v !== 'vedit');
  $('#view-tools').classList.toggle('hidden', v !== 'viewer');
  $('#m-back').title = v === 'develop' || v === 'vedit' ? 'Zurück zur Ansicht' : 'Zur Bibliothek';
  if (v === 'viewer') requestAnimationFrame(vLayout);
  if (v === 'library' && S.vid) revealCell(S.vid);
  if (v === 'albums') renderAlbumsView();
  $('#dev-tools').classList.toggle('hidden', v !== 'develop');
  const nav = v === 'viewer' || v === 'library' ? (S.lib.albumId ? 'albums' : 'library') : v === 'vedit' ? 'develop' : v; // inside an album: the Alben tab
  $$('.mode-btn, .m-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === nav));
  if (v === 'library' || v === 'albums') S.vFromLib = false;
  if (v === 'develop') requestAnimationFrame(() => { layout(); draw(); });
  if (v === 'library' && (!S.lib.items.length || S.lib.stale)) { S.lib.stale = false; loadGrid(true); }
  else if (v === 'library') refreshDraftCount();
  if (v !== 'develop' && updates.ready) updates.apply();
}
$$('.mode-btn, .m-nav-btn').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.view === 'library') {
    if (S.view === 'library') $('#grid-wrap').scrollTo({ top: 0, behavior: 'smooth' }); // like Immich: tap again = back to the top
    if ((S.view === 'viewer' || S.view === 'develop' || S.view === 'vedit') && goToList((h) => h === '#/' || h === '' || h === '#')) return; // no extra history entry
    location.hash = '#/';
  } else if (b.dataset.view === 'albums') {
    if ((S.view === 'viewer' || S.view === 'develop' || S.view === 'vedit') && goToList((h) => /^#\/album/.test(h))) return; // a photo of an album (or the album list): back to it
    location.hash = '#/albums';
  } else if (b.dataset.view === 'tools') location.hash = '#/tools';
  else if (S.view === 'viewer' && S.vid) editFromViewer();
  else if (S.id) location.hash = `#/edit/${S.id}`;
  else toast('Wähle zuerst ein Foto in der Bibliothek.');
}));

// ====================================================================== status
/** small CPU / RAM meter of the server in the top bar (polled while the tab is visible) */
const srvLoad = {
  timer: null,
  fmtGb: (mb) => `${(mb / 1024).toFixed(1).replace('.', ',')} GB`,
  bar(el, pct) {
    el.style.width = `${Math.max(2, Math.min(100, pct))}%`;
    el.className = pct >= 85 ? 'high' : pct >= 60 ? 'mid' : '';
    // the same in the rings (sl-cpu-bar -> slr-cpu)
    const ring = $('#slr-' + el.id.slice(3, -4));
    if (ring) {
      ring.style.strokeDasharray = `${Math.max(1.5, Math.min(100, pct)).toFixed(1)} 100`;
      ring.classList.toggle('mid', pct >= 60 && pct < 85);
      ring.classList.toggle('high', pct >= 85);
    }
  },
  async tick() {
    const box = $('#srvload');
    if (settings.serverLoad === false || document.visibilityState !== 'visible') return;
    try {
      const l = await api('/api/server/load');
      const pc = (v) => `${Math.round(v)} %`;
      $('#sl-cpu').textContent = pc(l.cpu);
      this.bar($('#sl-cpu-bar'), l.cpu);
      $('#sl-ram').textContent = l.rssMb != null ? this.fmtGb(l.rssMb) : '–';
      this.bar($('#sl-ram-bar'), l.rssMb && l.memTotalMb ? l.rssMb / l.memTotalMb * 100 : 0);
      const g = l.gpu;
      $('#sl-gpu-item').classList.toggle('hidden', !g);
      box.classList.toggle('has-gpu', !!g);
      if (g) {
        $('#sl-gpu').textContent = this.fmtGb(g.memUsedMb);
        this.bar($('#sl-gpu-bar'), g.memTotalMb ? g.memUsedMb / g.memTotalMb * 100 : 0);
      }
      box.title = [
        `Darkroom: CPU ${pc(l.cpu)} von ${String(l.cores).replace('.', ',')} Kernen, Arbeitsspeicher ${l.rssMb != null ? this.fmtGb(l.rssMb) : '–'}${l.memTotalMb ? ` von ${this.fmtGb(l.memTotalMb)}` : ''}`,
        l.hostCpu != null || l.hostMemUsedMb != null
          ? `Server gesamt: CPU ${l.hostCpu != null ? pc(l.hostCpu) : '–'}, Arbeitsspeicher ${l.hostMemUsedMb != null ? `${this.fmtGb(l.hostMemUsedMb)} von ${this.fmtGb(l.hostMemTotalMb)} belegt` : '–'}`
          : '',
        g ? `Grafikkarte${g.name ? ` (${g.name})` : ''}: ${g.util != null ? `${g.util} % ausgelastet, ` : ''}Grafikspeicher ${this.fmtGb(g.memUsedMb)} von ${this.fmtGb(g.memTotalMb)} belegt (alle Programme, auch Immich)` : '',
        g ? `Darkroom-Modelle im Grafikspeicher: ${g.models.length ? g.models.join(', ') : 'keine'}` : '',
        'Ausblenden: Einstellungen → Bibliothek',
      ].filter(Boolean).join('\n');
      box.classList.remove('hidden');
      fitMeter();
    } catch { box.classList.add('hidden'); }
  },
  start() {
    clearInterval(this.timer);
    $('#srvload').classList.toggle('hidden', settings.serverLoad === false);
    if (settings.serverLoad === false) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), 3000);
  },
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') srvLoad.tick(); });
/**
 * The server meter shows as much as fits in the top bar: the bars with their values, or three rings
 * in each other (CPU, RAM, GPU; no numbers - a tap shows them), or nothing - tried in this order
 * whenever the bar changes (view, window, buttons). On the phone in the viewer and the editor
 * always the rings.
 */
const fitMeter = (() => {
  const bar = $('#topbar'), box = $('#srvload');
  // too little room: the bar overflows, or one of its parts is squeezed below its content
  // (the mode tabs, the tool buttons: they would run into each other)
  // (right-aligned tool buttons run out to the left, where scrollWidth does not see it)
  // (and a squeezed group, e.g. the split "Verwerfen ▾": its buttons stick out of it)
  const spills = (c, depth = 0) => {
    if (c.scrollWidth > c.clientWidth + 1) return true;
    const r = c.getBoundingClientRect();
    return [...c.children].some((k) => {
      const svg = k instanceof SVGElement; // an icon sticking out of its squeezed button
      if ((!svg && k.offsetParent === null) || k.classList.contains('file-name')) return false; // the name shortens itself (…)
      const q = k.getBoundingClientRect();
      return q.width && (q.left < r.left - 1 || q.right > r.right + 1 || (!svg && depth < 3 && k.children.length > 0 && spills(k, depth + 1)));
    });
  };
  const tight = () => bar.scrollWidth > bar.clientWidth + 1 || [...bar.children].some((c) => c !== box && c.offsetParent !== null && spills(c));
  // as large as possible: first with the buttons as they are, then moved together ("tight"). On
  // the phone the buttons move together for the meter (a little narrower); on the computer the
  // buttons come first (tight there hides labels, 1:1 …: only when the bar is full without it)
  // (in steps: 1 labels, file name …, 2 the rating, 3 Einpassen / 1:1)
  const LV = ['full', 'rings'];
  const PHONE = [...LV.map((l) => [0, l]), ...LV.map((l) => [1, l]), [0, 'off'], [1, 'off']];
  const PHONE_PHOTO = [[0, 'rings'], [1, 'rings'], [2, 'rings'], [0, 'off'], [1, 'off'], [2, 'off']]; // 2: before/after by holding the photo
  const DESK = [0, 1, 2, 3].flatMap((t) => [...LV, 'off'].map((l) => [t, l]));
  const tighten = (t) => {
    document.body.classList.toggle('tbar-tight', t >= 1);
    document.body.classList.toggle('tbar-t2', t >= 2);
    document.body.classList.toggle('tbar-t3', t >= 3);
  };
  let raf = 0;
  function fit() {
    raf = 0;
    const off = box.classList.contains('hidden');
    const phone = document.body.classList.contains('mobile'), photo = ['develop', 'viewer', 'vedit'].includes(document.body.dataset.view);
    for (const [t, l] of phone ? (photo ? PHONE_PHOTO : PHONE) : DESK) {
      if (off && l !== 'off') continue;
      tighten(t);
      box.dataset.fit = l;
      if (!tight()) return;
    }
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(fit); };
  new ResizeObserver(later).observe(bar);
  new MutationObserver((recs) => { if (recs.some((r) => !box.contains(r.target))) later(); })
    .observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  return later;
})();
$('#srvload').addEventListener('click', () => { const t = $('#srvload').title; if (t) toast(t.split('\n').slice(0, -1).join(' · '), { ms: 6000 }); });

async function checkStatus() {
  const c = $('#conn');
  try {
    const s = await api('/api/status');
    S.status = s;
    $('#btn-logout').classList.toggle('hidden', !s.auth);
    c.className = 'conn ' + (s.ok ? 'ok' : 'err');
    c.title = s.ok ? `Immich ${s.immich.major}.${s.immich.minor}.${s.immich.patch} · ${s.user.name}` : `Keine Verbindung: ${s.error}`;
    S.connTitle = c.title;
    if (s.ok) imq.refresh();
    if (!s.ok) toast('Keine Verbindung zu Immich: ' + s.error, { error: true, ms: 8000 });
  } catch (e) {
    c.className = 'conn err'; c.title = e.message;
  }
}

/** what Immich works on in the background (thumbnails, machine learning, faces …): the dot at
 *  the top turns into a pulsing count, a click lists the queues */
const fmtN = (n) => n.toLocaleString('de-DE');
const imq = {
  st: null, timer: 0, open: false,
  async refresh() {
    clearTimeout(this.timer);
    if (document.visibilityState === 'visible') {
      try { this.st = await api('/api/immich-queues'); } catch { /* keep the last */ }
      this.render();
    }
    this.timer = setTimeout(() => this.refresh(), !this.st?.available ? 300000 : this.st.busy ? 5000 : 30000);
  },
  render() {
    const c = $('#conn'), st = this.st;
    if (!c || !c.classList.contains('ok') && !c.classList.contains('busy')) return;
    const busy = !!(st?.available && st.busy);
    c.classList.toggle('busy', busy);
    c.classList.toggle('ok', true);
    c.textContent = busy ? fmtN(st.pending) : '';
    const what = busy ? st.queues.map((q) => `${q.label}: ${fmtN(q.active + q.waiting)}`).join(' · ') : '';
    c.title = [S.connTitle, busy ? `Immich arbeitet – ${what}` : st?.available ? 'Immich hat gerade nichts zu tun' : ''].filter(Boolean).join('\n');
    if (this.open) this.renderPop();
  },
  toggle(on = !this.open) {
    this.open = on;
    const pop = $('#imq-pop');
    pop.classList.toggle('hidden', !on);
    if (!on) return;
    this.renderPop();
    const r = $('#conn').getBoundingClientRect();
    pop.style.top = `${r.bottom + 8}px`;
    if (!S.mobile) pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth))}px`;
    this.refresh();
  },
  renderPop() {
    const pop = $('#imq-pop'), st = this.st, s = S.status;
    pop.innerHTML = '';
    pop.append(h('div', { class: 'jp-head' }, s?.ok ? `Immich ${s.immich.major}.${s.immich.minor}.${s.immich.patch} · verbunden` : 'Immich',
      h('button', { class: 'icon-btn jp-close', 'aria-label': 'Schließen', onclick: () => this.toggle(false) }, '✕')));
    const list = h('div', { class: 'jp-list' });
    if (!st) list.append(h('div', { class: 'hint jp-empty' }, h('span', { class: 'spinner' }), ' Frage Immich …'));
    else if (!st.available) list.append(h('div', { class: 'hint jp-empty', id: 'imq-reason' }, st.reason || 'Nicht verfügbar.'));
    else if (!st.busy) list.append(h('div', { class: 'hint jp-empty' }, 'Immich hat gerade nichts zu tun – alle Fotos sind verarbeitet.'));
    else {
      list.append(h('div', { class: 'jp-sec' }, `Immich arbeitet: ${fmtN(st.pending)} offen`));
      for (const q of st.queues) {
        list.append(h('div', { class: 'jp-row imq-row ' + (q.active ? 'run' : 'wait'), 'data-q': q.name },
          h('span', { class: 'jp-ico', 'aria-hidden': 'true' }, q.active && !q.paused ? h('span', { class: 'spinner' }) : '⏸'),
          h('span', { class: 'jp-txt' }, h('span', { class: 'jp-name' }, q.label),
            h('span', { class: 'jp-st' }, q.paused ? `angehalten · ${fmtN(q.waiting)} warten` : `${fmtN(q.active)} in Arbeit${q.waiting ? ` · ${fmtN(q.waiting)} warten` : ''}`))));
      }
      if (st.byDarkroom?.length) list.append(h('div', { class: 'hint imq-note', id: 'imq-paused' }, `⏸ Von Darkroom angehalten, geht danach von selbst weiter: ${st.byDarkroom.join(', ')}`));
      list.append(h('div', { class: 'hint imq-note' }, 'Neue Fotos bekommen erst danach Miniaturen, Smart Search, Gesichter usw. in Darkroom und Immich.'));
    }
    pop.append(list);
  },
};
$('#conn').addEventListener('click', () => imq.toggle());
document.addEventListener('pointerdown', (e) => { if (imq.open && !e.target.closest('#imq-pop, #conn')) imq.toggle(false); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.status?.ok) imq.refresh(); });
window.__darkroomImq = imq;

// ====================================================================== library
async function loadAlbums() {
  try {
    const al = await api('/api/albums');
    S.albums = al;
    if (S.view === 'albums') renderAlbumsView();
    queueMicrotask(renderAlbumChip);
  } catch (e) { /* ignore */ }
}
// ---------------------------------------------------------------- albums view (own tab, like the Immich app)
const goneAlbums = new Map(); // deleted here -> the album it was merged into, or null
const albumActs = {
  $, h, api, toast, modal, albums: () => S.albums, open: openAlbum, reload: loadAlbums,
  gone: (ids, to) => {
    for (const id of ids) goneAlbums.set(id, to);
    for (const [k, v] of goneAlbums) if (ids.includes(v)) goneAlbums.set(k, to); // merged on: straight to the last one
    // the photos behind this tab are of an album that is gone or has grown
    if (ids.includes(S.lib.albumId)) { S.lib.albumId = null; S.lib.stale = true; renderAlbumChip(); $('#collections li[data-coll="all"]').classList.add('active'); } else if (ids.length) S.lib.stale = true;
    // changed from the pane beside the photos: these follow at once
    if (S.view !== 'library') return;
    const open = /^#\/album\/([^/]+)/.exec(location.hash)?.[1];
    if (open && goneAlbums.has(open)) location.hash = goneAlbums.get(open) ? `#/album/${goneAlbums.get(open)}` : '#/';
    else if (S.lib.albumId ? S.lib.albumId === to : S.lib.filters.notInAlbum) { S.lib.stale = false; loadGrid(true); }
  },
};
const albumList = initAlbumList({ ...albumActs, grid: '#album-grid', pre: 'alb', sortKey: 'darkroom-album-sort' });
const albumPane = initAlbumPane({
  $, h, api, toast, toastAction: actionToast, modal, S, settings: () => settings, store: () => storeSettings(), open: openAlbum, badge: albumList.badge, listActs: albumActs,
  syncPicked: () => syncPicked(), takeOut: takeOutOfGrid,
  unsorted: (on) => { setFilters({ ...S.lib.filters, notInAlbum: on }); if (!$('#filter-panel').classList.contains('hidden')) renderFilterPanel(); },
});
const albumFilter = initAlbumFilter({ $, h, albums: () => S.albums, changed: debounce(() => renderAlbumsView(), 120) });
const albumListOn = () => settings.albumView === 'list';
$$('#album-view-switch button').forEach((b) => b.addEventListener('click', () => {
  if ((b.dataset.aview === 'list') === albumListOn()) return;
  settings.albumView = b.dataset.aview;
  storeSettings();
  albumList.clear();
  renderAlbumsView();
}));
function renderAlbumsView() {
  const grid = $('#album-grid'), asList = albumListOn();
  $$('#album-view-switch button').forEach((b) => b.classList.toggle('active', (b.dataset.aview === 'list') === asList));
  grid.classList.toggle('list', asList);
  $('.albums-bar .size-ctl').classList.toggle('hidden', asList);
  $('#album-sort').classList.toggle('hidden', asList); // the list has its column heads
  $('#album-sort').value = settings.albumTileSort in ALBUM_SORTS ? settings.albumTileSort : 'updated';
  if (!S.albums) { grid.innerHTML = '<div class="grid-more"><span class="spinner"></span></div>'; loadAlbums(); return; }
  const q = ($('#album-search').value || '').trim().toLowerCase();
  const list = albumFilter.apply(S.albums.filter((a) => !q || (a.name || '').toLowerCase().includes(q)));
  $('#albums-count').textContent = !S.albums.length ? '' : list.length < S.albums.length ? `${list.length} von ${S.albums.length}` : String(S.albums.length);
  grid.innerHTML = '';
  if (!list.length) { grid.append(h('div', { class: 'grid-more' }, S.albums.length ? 'Kein Album gefunden' : 'Noch keine Alben in Immich',
    albumFilter.count() ? h('button', { class: 'small', style: 'margin-left:10px', onclick: albumFilter.reset }, 'Filter zurücksetzen') : null)); if (asList && !S.albums.length) albumList.clear(); return; }
  if (asList) { albumList.render(list); return; }
  list.sort(ALBUM_SORTS[$('#album-sort').value]);
  for (const a of list) {
    const card = h('button', { class: 'album-card' + (S.lib.albumId === a.id ? ' active' : ''), 'data-album': a.id, title: a.name || '' },
      h('span', { class: 'album-cover' }, a.thumb ? h('img', { src: thumbSrc(a.thumb, 'album'), alt: '', loading: 'lazy' }) : null, albumList.badge(a)),
      h('span', { class: 'album-name' }, a.name || '(ohne Name)'),
      h('span', { class: 'album-count muted' }, `${a.count ?? 0} ${a.count === 1 ? 'Foto' : 'Fotos'}`));
    card.addEventListener('click', () => openAlbum(a.id));
    grid.append(card);
  }
}
$('#album-sort').addEventListener('change', (e) => { settings.albumTileSort = e.target.value; storeSettings(); renderAlbumsView(); });
$('#album-search').addEventListener('input', debounce(renderAlbumsView, 150));
function openAlbum(id) {
  location.hash = `#/album/${id}`; // own history entry: the back gesture returns to where the album was opened
}
/** the library view to go back to: the open album or all photos */
const libHash = () => (S.lib.albumId ? `#/album/${S.lib.albumId}` : S.lib.filters.day ? `#/day/${S.lib.filters.day}` : '#/');
/** viewer -> library: step back in the history when we came from there (keeps album vs. photos, no extra entry) */
function backToLibrary() {
  if (!goToList()) replaceHash(libHash()); // opened directly (link, reload): to the photos without a loop back here
}

function renderAlbumChip() {
  const id = S.lib.albumId;
  const chip = $('#coll-album');
  const al = id && (S.albums || []).find((a) => a.id === id);
  albumList.info(al || null); // who has the album, above its photos
  albumPane.render(); albumPane.sync();
  chip.classList.toggle('hidden', !id);
  chip.innerHTML = '';
  if (!id) return;
  const x = h('span', { class: 'chip-x', title: 'Album schließen', role: 'button' }, '×');
  x.addEventListener('click', (e) => { e.stopPropagation(); location.hash = '#/'; });
  chip.append(h('span', {}, '▣ ' + (al?.name || 'Album')), x);
  chip.classList.add('active');
}
function selectCollection(opts, li) {
  $$('#collections li').forEach((x) => x.classList.remove('active'));
  li.classList.add('active');
  // the album being shown, as a chip (on the phone the album list is in the Alben tab)
  S.lib.albumId = opts.albumId || null;
  if (S.lib.albumId && S.lib.filters.notInAlbum) { // "in no album" makes no sense inside one
    delete S.lib.filters.notInAlbum;
    sessionStorage.setItem('darkroom-filters', JSON.stringify(S.lib.filters));
    updateFilterUi();
  }
  if (!$('#filter-panel').classList.contains('hidden')) renderFilterPanel();
  renderAlbumChip();
  S.lib.fav = !!opts.fav;
  S.lib.drafts = !!opts.drafts;
  loadGrid(true);
}
$$('#collections li').forEach((li) => li.addEventListener('click', () => {
  if (li.id === 'coll-album') return;
  // on the computer "Favoriten" and "Entwürfe" are switches: once more = all photos
  if (!S.mobile && li.classList.contains('active')) li = $('#collections li[data-coll="all"]');
  if (S.lib.albumId && /^#\/album\//.test(location.hash)) { // no hashchange: just leave the album route
    history.replaceState({ ...(history.state || {}), depth: nav.depth }, '', '#/');
    setList({ depth: nav.depth, hash: '#/' });
  }
  selectCollection({ fav: li.dataset.coll === 'fav', drafts: li.dataset.coll === 'drafts' }, li);
  $$('.mode-btn, .m-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'library')); // out of the album: no longer the Alben tab
}));
$('#search').addEventListener('input', debounce((e) => { S.lib.query = e.target.value; loadGrid(true); }, 400));

async function loadGrid(reset) {
  const L = S.lib;
  if (L.loading) { if (reset) L.pendingReset = true; return; }
  if (reset) {
    // a jump with the timeline scrubber holds while the photos stay the same (not after a new search, filter, album, view)
    if (L.anchor && L.anchorCtx !== libCtx()) L.anchor = null;
    if (!scrubOn()) L.anchor = null;
    L.items = []; L.page = 1; L.next = null; L.order = listOn() && L.sort.key === 'date' && L.sort.dir === 'asc' ? 'asc' : 'desc';
    // one page size per load (Immich's page numbers depend on it): big pages when the list loads everything to sort
    L.size = listOn() ? (L.sort.key !== 'date' ? 1000 : 250) : 120;
    clearGrid(); refreshDraftCount(); renderMemories();
  }
  else if (!L.next) return;
  else if (L.takenOut) { // photos left the result meanwhile: the later ones moved up, read that many again
    L.page = Math.max(1, L.page - Math.ceil(L.takenOut / (L.size || 120)));
  }
  L.takenOut = 0;
  L.loading = true;
  let more = false;
  $('#grid-more').innerHTML = '<span class="spinner"></span>';
  try {
    const list = listOn();
    const res = await api('/api/search', { method: 'POST', json: { page: L.page, size: L.size || 120, query: L.query, albumId: L.albumId, favorites: L.fav, drafts: L.drafts, filters: L.filters,
      order: L.order, detail: list || undefined, before: L.anchor || undefined } });
    const start = L.items.length;
    // a stack found through another of its photos may come again on a later page: once
    const have = new Set(L.items.map((x) => x.id));
    res.items = res.items.filter((x) => !have.has(x.id) && have.add(x.id));
    L.items.push(...res.items);
    L.next = res.nextPage;
    // the server may read several Immich pages for one answer (filters it checks itself):
    // carry on where it stopped, not at page + 1 (that loaded the same photos again)
    L.page = res.nextPage || L.page + 1;
    appendItems(res.items);
    more = !!L.next;
    $('#grid-more').textContent = L.items.length ? (L.next ? '' : `${L.items.length} ${L.items.length === 1 ? 'Foto' : 'Fotos'}`) : L.drafts ? 'Keine ungespeicherten Entwürfe' : activeFilters() ? 'Keine Fotos für diese Filter' : 'Keine Fotos gefunden';
    if (listWaiting()) {
      const stop = h('a', { href: '#', id: 'list-stop', title: 'Nicht alle Fotos laden: wieder nach Datum sortieren' }, 'Abbrechen (nach Datum sortieren)');
      stop.addEventListener('click', (e) => { e.preventDefault(); L.sort = { key: 'date', dir: 'desc' }; localStorage.setItem('darkroom-list-sort', JSON.stringify(L.sort)); loadGrid(true); });
      $('#grid-more').replaceChildren(h('span', { class: 'spinner' }), ` Lade alle Fotos zum Sortieren … ${L.items.length} · `, stop);
    }
    else if (listOn() && L.next && L.items.length >= LIST_CAP && listClientSort()) $('#grid-more').textContent = `Sortiert sind die ersten ${L.items.length} Fotos – für mehr bitte filtern.`;
    updateSelBar();
  } catch (e) {
    $('#grid-more').textContent = 'Fehler: ' + e.message;
  } finally {
    L.loading = false;
    scrubSync();
    if (L.pendingReset) { L.pendingReset = false; loadGrid(true); }
    // few matches (e.g. RAWs among many photos): the end of the list is still in view, so the
    // scroll watcher will not fire again; carry on searching by itself
    else if (more && (listWaiting() || (moreInView() && !rowsPending()))) requestAnimationFrame(() => loadGrid(false));
  }
}
/** photos that no longer match (put into an album): out of the overview without loading it anew.
 *  Returns how to bring them back. */
function takeOutOfGrid(ids) {
  const L = S.lib, set = new Set(ids), before = L.items, ctx = libCtx();
  const rows = before.slice(0, L.rowsShown || 0).filter((a) => set.has(a.id)).length;
  L.items = before.filter((a) => !set.has(a.id));
  const n = before.length - L.items.length;
  L.takenOut = (L.takenOut || 0) + n;
  if (L.rowsShown) L.rowsShown -= rows;
  $$('#grid .cell').forEach((c) => { if (set.has(c.dataset.id)) c.remove(); });
  $$('#grid .day').forEach((d) => { if (!d.querySelector('.cell')) d.remove(); });
  $$('#grid .month-head').forEach((m) => { if (!m.nextElementSibling?.classList.contains('day')) m.remove(); });
  if (!L.next) $('#grid-more').textContent = L.items.length ? `${L.items.length} ${L.items.length === 1 ? 'Foto' : 'Fotos'}` : 'Keine Fotos für diese Filter';
  else if (moreInView()) loadGrid(false);
  updateSelBar();
  return () => {
    if (libCtx() !== ctx || S.view !== 'library') { L.stale = true; return; }
    const now = new Set(L.items.map((a) => a.id)), old = new Set(before.map((a) => a.id));
    L.items = [...before.filter((a) => now.has(a.id) || set.has(a.id)), ...L.items.filter((a) => !old.has(a.id))];
    L.takenOut = Math.max(0, (L.takenOut || 0) - n);
    const top = $('#grid-wrap').scrollTop;
    relayGrid();
    $('#grid-wrap').scrollTop = top;
  };
}
function moreInView() {
  if (S.view !== 'library') return false;
  const w = $('#grid-wrap').getBoundingClientRect(), m = $('#grid-more').getBoundingClientRect();
  return w.height > 0 && m.top < w.bottom + 600;
}

// ---------------------------------------------------------------- library: grid or timeline (by day, like Immich)
// views: timeline (by day) or grid; either one in the photos' aspect ratio (rows) or square
const timelineOn = () => settings.libView === 'timeline' && !S.lib.query;
/** list view (computer only): one row per photo with its data, sortable by every column */
const listOn = () => settings.libView === 'list' && !document.body.classList.contains('mobile');
function clearGrid() {
  const g = $('#grid');
  g.innerHTML = '';
  const ar = settings.libAspect !== false, list = listOn();
  g.classList.toggle('list', list);
  g.classList.toggle('timeline', !list && timelineOn());
  // search results are sorted by relevance: never grouped by day
  g.classList.toggle('justified', !list && ar && !timelineOn());
  g.classList.toggle('square', !list && !ar);
  document.body.classList.toggle('lib-list', list);
  S.lib.rowsShown = 0;
  for (const id of [...savingLook.keys()]) if (!lookSaving(id)) dropLook(id);
  loadMonths();
  $$('#view-switch button').forEach((b) => b.classList.toggle('active', b.dataset.view === (list ? 'list' : settings.libView === 'timeline' ? 'timeline' : 'grid')));
  const at = $('#aspect-toggle');
  at.setAttribute('aria-pressed', String(ar));
  at.classList.toggle('square', !ar);
  at.title = ar ? 'Fotos im Originalformat – klicken für quadratische Kacheln' : 'Quadratische Kacheln – klicken für das Originalformat der Fotos';
  if (list) g.append(listHead());
}
/** re-lay the loaded photos (after switching the view in the settings) */
function relayGrid() {
  clearGrid();
  appendItems(S.lib.items);
  syncPicked();
}
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayDate = (key) => new Date(`${key}T12:00:00Z`);
function dayLabel(key) {
  if (key === 'unknown') return 'Ohne Datum';
  const today = localDay();
  if (key === today) return 'Heute';
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (key === localDay(y)) return 'Gestern';
  const opts = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (key.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
  return dayDate(key).toLocaleDateString('de-DE', opts);
}
const monthLabel = (key) => (key === 'unknown' ? 'Ohne Datum' : dayDate(key).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
function appendItems(items) {
  if (S.revealId) requestAnimationFrame(() => revealNow());
  const g = $('#grid');
  if (g.classList.contains('list')) { appendRows(items); return; }
  if (g.classList.contains('justified')) { items.forEach((a) => g.append(tlCell(a))); return; }
  if (!g.classList.contains('timeline')) { items.forEach((a) => g.append(cell(a))); return; }
  for (const a of items) {
    const key = /^\d{4}-\d{2}-\d{2}/.test(a.date || '') ? a.date.slice(0, 10) : 'unknown';
    let day = g.lastElementChild?.dataset.day === key ? g.lastElementChild : g.querySelector(`.day[data-day="${key}"]`);
    if (!day) {
      const mon = key.slice(0, 7);
      if (!g.querySelector(`.month-head[data-month="${mon}"]`)) g.append(h('h2', { class: 'month-head', 'data-month': mon }, monthLabel(key)));
      day = dayGroup(key);
      g.append(day);
    }
    day.querySelector('.day-cells').append(tlCell(a));
  }
}
function dayGroup(key) {
  const pick = h('button', { class: 'day-pick', title: 'Alle Fotos dieses Tages auswählen', 'aria-label': 'Tag auswählen' });
  const sec = h('section', { class: 'day', 'data-day': key },
    h('div', { class: 'day-head' }, pick, h('span', {}, dayLabel(key))),
    h('div', { class: 'day-cells' }));
  pick.addEventListener('click', () => {
    const ids = [...sec.querySelectorAll('.cell')].map((c) => c.dataset.id);
    const all = ids.every((id) => S.sel.has(id));
    ids.forEach((id) => (all ? S.sel.delete(id) : S.sel.add(id)));
    S.lastPick = ids[ids.length - 1];
    S.selecting = true;
    syncPicked();
  });
  return sec;
}
function tlCell(a) {
  const c = cell(a);
  const ar = (x) => Math.min(3, Math.max(0.5, x));
  c.style.setProperty('--ar', a.w && a.h ? ar(a.w / a.h).toFixed(3) : '1');
  const img = c.querySelector('img');
  // the stored size can ignore the EXIF orientation: the thumbnail knows better
  img.addEventListener('load', () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const r = ar(img.naturalWidth / img.naturalHeight);
    if (Math.abs(r / parseFloat(c.style.getPropertyValue('--ar')) - 1) > 0.03) c.style.setProperty('--ar', r.toFixed(3));
  }, { once: true });
  return c;
}

// ---------------------------------------------------------------- library: list view
const LIST_CAP = 20000; // sorting by a column other than the date needs every photo: at most this many
const extOf = (n) => (/\.([^.]+)$/.exec(n || '') || [])[1]?.toUpperCase() || '';
const LIST_COLS = [
  { key: 'name', label: 'Dateiname', cls: 'c-name' },
  { key: 'date', label: 'Aufgenommen', cls: 'c-date' },
  { key: 'type', label: 'Typ', cls: 'c-type' },
  { key: 'size', label: 'Größe', cls: 'c-size num' },
  { key: 'dims', label: 'Pixel', cls: 'c-dims num' },
  { key: 'mp', label: 'MP', cls: 'c-mp num', title: 'Megapixel' },
  { key: 'camera', label: 'Kamera', cls: 'c-cam' },
  { key: 'lens', label: 'Objektiv', cls: 'c-lens' },
  { key: 'exp', label: 'Aufnahme', cls: 'c-exp' },
  { key: 'rating', label: 'Bewertung', cls: 'c-rate' },
  { key: 'place', label: 'Ort', cls: 'c-place' },
];
const place = (a) => [a.city, a.country].filter(Boolean).join(', ');
const camera = (a) => { const mk = a.make || '', md = a.model || ''; return md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`.trim(); };
const SORT_VAL = {
  name: (a) => a.name || '', date: (a) => a.date || '', type: (a) => extOf(a.name), size: (a) => a.size ?? null,
  dims: (a) => (a.w && a.h ? a.w * a.h : null), mp: (a) => (a.w && a.h ? a.w * a.h : null), camera: (a) => camera(a), lens: (a) => a.lens || '',
  exp: (a) => a.iso ?? null, rating: (a) => (a.favorite ? 0.5 : 0) + (a.rating ?? 0), place: (a) => place(a),
};
const listClientSort = () => S.lib.sort.key !== 'date' || S.lib.sort.dir !== S.lib.order;
/** sorting needs photos not loaded yet: load on before showing rows */
const listWaiting = () => listOn() && listClientSort() && !!S.lib.next && S.lib.items.length < LIST_CAP;
const coll = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
function sortItems() {
  const { key, dir } = S.lib.sort, f = SORT_VAL[key] || SORT_VAL.date, k = dir === 'asc' ? 1 : -1;
  const empty = (v) => v == null || v === '';
  S.lib.items.sort((a, b) => {
    const x = f(a), y = f(b);
    if (empty(x) || empty(y)) return empty(x) - empty(y); // without a value: always last
    const c = typeof x === 'number' ? x - y : coll.compare(x, y);
    return c * k || coll.compare(a.date || '', b.date || '') * -1;
  });
}
function listHead() {
  const { key, dir } = S.lib.sort;
  return h('div', { class: 'list-head' }, h('span', { class: 'c-pick' }), h('span', { class: 'c-thumb' }),
    ...LIST_COLS.map((c) => {
      const b = h('button', { class: c.cls + (c.key === key ? ' on' : ''), 'data-sort': c.key, title: `Nach „${c.title || c.label}“ sortieren` },
        c.label, c.key === key ? h('span', { class: 'arr' }, dir === 'asc' ? ' ▲' : ' ▼') : null);
      b.addEventListener('click', () => setSort(c.key));
      return b;
    }));
}
function setSort(key) {
  const L = S.lib, s = L.sort;
  const down = ['date', 'size', 'dims', 'mp', 'rating', 'exp'].includes(key); // the most / newest first
  L.sort = { key, dir: s.key === key ? (s.dir === 'asc' ? 'desc' : 'asc') : down ? 'desc' : 'asc' };
  localStorage.setItem('darkroom-list-sort', JSON.stringify(L.sort));
  $('#grid-wrap').scrollTop = 0; // a new order starts at the top
  if (!L.next || L.items.length >= LIST_CAP) { relayGrid(); return; } // everything is here: sort it here
  loadGrid(true); // by date: Immich's order; else every photo (in big pages), then sorted here
}
const fmtSize = (b) => (b == null ? '' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);
function fmtExp(a) {
  const t = a.exposure;
  const sh = t == null ? '' : typeof t === 'string' ? `${t} s` : t >= 1 ? `${+t.toFixed(1)} s` : `1/${Math.round(1 / t)} s`;
  return [a.fNumber ? `f/${+(+a.fNumber).toFixed(1)}` : '', sh, a.iso ? `ISO ${a.iso}` : '', a.focal ? `${Math.round(a.focal)} mm` : ''].filter(Boolean).join(' · ');
}
/** the file-type tag of a tile: RAW, DNG, or what Darkroom made (KI-entrauscht, HDR, Panorama) */
function rawTag(a, long = true) {
  const n = a.name || '';
  if (/-Enhanced-NR\.dng$/i.test(n)) return h('span', { class: 'tag raw nr', title: 'KI-entrauscht (DNG, wird wie ein RAW entwickelt)' }, long ? '✦ Entrauscht' : '✦ NR');
  if (/-HDR\.dng$/i.test(n)) return h('span', { class: 'tag raw', title: 'HDR aus mehreren Fotos (DNG)' }, 'HDR');
  if (/-Pano\.dng$/i.test(n)) return h('span', { class: 'tag raw', title: 'Panorama (DNG)' }, 'Pano');
  if (/\.dng$/i.test(n)) return h('span', { class: 'tag raw', title: 'DNG (RAW)' }, 'DNG');
  return a.raw ? h('span', { class: 'tag raw' }, 'RAW') : null;
}
/** the stack holds a KI-entrauschte DNG, but another photo is on top (a saved version, the original) */
function nrTag(a, long = true) {
  if (!a.nr || /-Enhanced-NR\.dng$/i.test(a.name || '')) return null;
  return h('span', { class: 'tag nr', title: 'Im Stapel liegt eine KI-entrauschte Fassung (DNG)' }, long ? '✦ Entrauscht' : '✦ NR');
}
function listRow(a) {
  const d = a.date ? new Date(a.date) : null;
  const dt = d && !isNaN(d) ? d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : '';
  const mp = a.w && a.h ? a.w * a.h / 1e6 : 0;
  const badges = [rawTag(a, false), nrTag(a, false), a.video ? h('span', { class: 'tag' }, '▶ ' + fmtDur(a.duration)) : a.live ? h('span', { class: 'tag' }, 'LIVE') : null,
    a.stack ? h('span', { class: 'tag', title: 'Stapel' }, `▤ ${a.stack}`) : null, a.draft ? h('span', { class: 'tag draft', title: 'Ungespeicherte Änderungen (Entwurf)' }, '✎') : null,
    a.preset ? h('span', { class: 'tag preset' }, a.preset === true ? 'XMP' : a.preset) : null].filter(Boolean);
  const c = h('div', { class: 'cell row' + (a.id === (S.vid || S.id) ? ' selected' : '') + (S.sel.has(a.id) ? ' picked' : '') + (lookSaving(a.id) ? ' saving' : ''), 'data-id': a.id, 'data-v': a.thumbhash || null, title: a.name || '' },
    h('span', { class: 'c-pick' }, h('span', { class: 'pick', 'aria-hidden': 'true' })),
    h('span', { class: 'c-thumb' }, h('img', { src: thumbSrc(a.id, 'thumb', a.thumbhash), loading: 'lazy', alt: '', class: 'imp-zoom',
      'data-big': lookUrl(a.id) || thumbSrc(a.id, 'big', a.thumbhash), 'data-cap': [a.name, dt].filter(Boolean).join(' · ') })),
    h('span', { class: 'c-name' }, h('span', { class: 'nm' }, a.name || ''), ...badges),
    h('span', { class: 'c-date' }, dt),
    h('span', { class: 'c-type' }, extOf(a.name)),
    h('span', { class: 'c-size num' }, fmtSize(a.size)),
    h('span', { class: 'c-dims num' }, a.w && a.h ? `${a.w} × ${a.h}` : ''),
    h('span', { class: 'c-mp num', title: mp ? `${mp.toFixed(2).replace('.', ',')} Megapixel` : '' }, mp ? (mp < 1 ? mp.toFixed(2) : mp.toFixed(1)).replace('.', ',') : ''),
    h('span', { class: 'c-cam' }, camera(a)),
    h('span', { class: 'c-lens' }, a.lens || ''),
    h('span', { class: 'c-exp' }, fmtExp(a)),
    h('span', { class: 'c-rate' }, a.rating === -1 ? h('span', { class: 'rej' }, '✕') : a.rating > 0 ? h('span', { class: 'st' }, '★'.repeat(a.rating)) : null,
      a.favorite ? h('span', { class: 'fv' }, ' ♥') : null),
    h('span', { class: 'c-place' }, place(a) || (a.gps ? '📍' : '')));
  return bindCell(c, a);
}
// rows are made in chunks while scrolling: thousands at once took seconds
const ROW_CHUNK = 300;
const rowsPending = () => listOn() && (S.lib.rowsShown || 0) < S.lib.items.length;
function renderRowsUpTo(n) {
  const L = S.lib, end = Math.min(n, L.items.length);
  if ((L.rowsShown || 0) >= end) return;
  const frag = document.createDocumentFragment();
  for (let i = L.rowsShown || 0; i < end; i++) frag.append(listRow(L.items[i]));
  $('#grid').append(frag);
  L.rowsShown = end;
}
/** the next rows (end of the list in view); then the next page from Immich */
function moreRows() {
  if (rowsPending()) {
    renderRowsUpTo(S.lib.rowsShown + ROW_CHUNK);
    if (moreInView()) requestAnimationFrame(moreRows);
  } else loadGrid(false);
}
function appendRows(items) {
  const g = $('#grid');
  if (listWaiting()) return; // shown once every photo is here
  if (listClientSort()) { // sorted here: the rows anew
    sortItems();
    g.querySelectorAll('.row').forEach((r) => r.replaceWith());
    S.lib.rowsShown = 0;
    renderRowsUpTo(ROW_CHUNK);
    return;
  }
  // Immich's order: rows for the new photos, at most a chunk ahead of what was shown
  renderRowsUpTo((S.lib.rowsShown || 0) + Math.min(items.length, ROW_CHUNK));
}
/** after the view changed (buttons or settings): the list needs other data from the server */
function viewChanged(prev) {
  const wasList = prev === 'list', isList = listOn();
  if (wasList || isList) loadGrid(true);
  else relayGrid();
}
$$('#view-switch button').forEach((b) => b.addEventListener('click', () => {
  const prev = settings.libView;
  if (prev === b.dataset.view) return;
  settings.libView = b.dataset.view;
  storeSettings();
  viewChanged(prev);
}));
attachZoom($('#grid')); // list rows: the big picture on hover
// the list's column heads stick right below the (sticky) bar above the photos
// the scrubber spans the photos (on the phone the search and collections sit above them)
function placeScrubber() {
  const w = $('#grid-wrap'), t = $('#lib-top').offsetHeight;
  $('#library').style.setProperty('--libtop', `${t}px`);
  const sc = $('#scrubber');
  sc.style.top = `${w.offsetTop + t + 6}px`;
  sc.style.height = `${Math.max(0, w.clientHeight - t - 14)}px`;
}
{ const ro = new ResizeObserver(placeScrubber); ro.observe($('#lib-top')); ro.observe($('#grid-wrap')); }

// ---------------------------------------------------------------- library: timeline scrubber (years and months at the right)
const scrubOn = () => timelineOn() && !listOn() && !S.lib.drafts;
const libCtx = () => JSON.stringify([S.lib.query, S.lib.albumId, S.lib.fav, S.lib.drafts, S.lib.filters, settings.libView]);
const scrubber = initScrubber($('#scrubber'), scrubPick);
let monthsKey = null, monthsReq = 0;
/** photos per month for the scrubber (again when the album, favourites or filters change) */
async function loadMonths() {
  const L = S.lib;
  if (!scrubOn()) { showScrubber(false); return; }
  const key = JSON.stringify([L.albumId, L.fav, L.filters]);
  if (key === monthsKey && scrubber.months.length) { showScrubber(scrubber.months.length > 1); return; }
  monthsKey = key;
  const n = ++monthsReq;
  let res;
  try { res = await api('/api/timeline/months', { method: 'POST', json: { albumId: L.albumId, favorites: L.fav, filters: L.filters } }); }
  catch { res = { months: [] }; }
  if (n !== monthsReq) return;
  scrubber.set(res.months);
  $('#scrubber').classList.toggle('approx', !!res.approx);
  $('#scrubber').title = res.approx ? 'Zeitstrahl (Monate ohne die Filter gezählt – ungefähr)' : '';
  showScrubber(scrubOn() && res.months.length > 1);
}
function showScrubber(on) {
  $('#scrubber').classList.toggle('hidden', !on);
  document.body.classList.toggle('has-scrub', on);
  if (on) { placeScrubber(); scrubber.layout(); scrubSync(); }
}
/** the top of a loaded month: right under the bar that stays at the top */
function monthHead(m) { return $(`#grid .month-head[data-month="${m}"]`); }
function scrollToHead(head) {
  const w = $('#grid-wrap');
  // twice: the bar only sticks once the photos have scrolled under it
  for (let i = 0; i < 2; i++) w.scrollTop += head.getBoundingClientRect().top - $('#lib-top').getBoundingClientRect().bottom - 4;
}
/** a month picked on the scrubber: scroll there when it is loaded, else load from there on */
function scrubPick(m, final) {
  const L = S.lib, head = monthHead(m);
  scrubber.current(m);
  if (head) { scrollToHead(head); return; }
  if (!final) return; // not loaded: only when released (a drag would load every month on the way)
  const newest = scrubber.months[0]?.month;
  if (m === newest) { // the newest month: the normal timeline
    L.anchor = null;
  } else {
    L.anchor = m;
    L.anchorCtx = libCtx();
  }
  $('#grid-wrap').scrollTop = 0;
  loadGrid(true);
}
/** the month at the top of the photos, marked on the scrubber */
let scrubRaf = 0;
function scrubSync() {
  if (scrubRaf || $('#scrubber').classList.contains('hidden')) return;
  scrubRaf = requestAnimationFrame(() => {
    scrubRaf = 0;
    const w = $('#grid-wrap');
    const line = w.getBoundingClientRect().top + $('#lib-top').offsetHeight + 8;
    let m = null;
    for (const hd of $$('#grid .month-head')) {
      if (hd.getBoundingClientRect().top <= line) m = hd.dataset.month; else break;
    }
    if (!m) m = $('#grid .month-head')?.dataset.month || null;
    scrubber.current(m);
  });
}
$('#grid-wrap').addEventListener('scroll', scrubSync, { passive: true });
$('#aspect-toggle').addEventListener('click', () => {
  settings.libAspect = settings.libAspect === false;
  storeSettings();
  relayGrid();
});

// ---------------------------------------------------------------- library: "Vor … Jahren" (memories)
let memCache = null;
async function renderMemories() {
  const box = $('#memories');
  const L = S.lib;
  if (L.anchor) { // jumped to a month with the timeline scrubber: newer photos are not loaded
    const up = h('button', { class: 'small', id: 'scrub-newest', title: 'Wieder ab den neuesten Fotos zeigen' }, '↑ Neueste Fotos');
    up.addEventListener('click', () => { L.anchor = null; $('#grid-wrap').scrollTop = 0; loadGrid(true); });
    box.innerHTML = '';
    box.classList.remove('hidden', 'collapsed');
    box.append(h('div', { class: 'mem-back' }, up, h('span', {}, `Fotos ab ${monthName(L.anchor)}`), h('span', { class: 'muted' }, 'neuere über den Zeitstrahl oder den Knopf')));
    return;
  }
  if (L.filters.day && !L.query) { // one day picked (from a memory): a way back
    const d = L.filters.day, n = +localDay().slice(0, 4) - +d.slice(0, 4);
    const back = h('button', { class: 'small' }, '← Zurück');
    back.addEventListener('click', () => {
      if (S.dayPushed && /^#\/day\//.test(location.hash)) history.back(); // same as the back gesture
      else location.hash = '#/';
    });
    box.innerHTML = '';
    box.classList.remove('hidden', 'collapsed');
    box.append(h('div', { class: 'mem-back' }, back, h('span', {}, `Fotos vom ${dayDate(d).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`),
      n > 0 ? h('span', { class: 'muted' }, n === 1 ? 'vor 1 Jahr' : `vor ${n} Jahren`) : null));
    return;
  }
  const show = settings.memories !== false && !L.query && !L.albumId && !L.fav && !L.drafts && !activeFilters();
  if (!show) { box.classList.add('hidden'); return; }
  const today = localDay();
  if (!memCache || memCache.date !== today) memCache = { date: today, p: api(`/api/memories?date=${today}`).catch(() => []) };
  const list = await memCache.p;
  const still = settings.memories !== false && !S.lib.query && !S.lib.albumId && !S.lib.fav && !S.lib.drafts && !activeFilters();
  if (!list.length || !still) { box.classList.add('hidden'); return; }
  box.innerHTML = '';
  box.classList.remove('hidden');
  const collapsed = localStorage.getItem('darkroom-mem-collapsed') === '1';
  box.classList.toggle('collapsed', collapsed);
  const head = h('button', { class: 'mem-head', 'aria-expanded': String(!collapsed), title: 'Ein-/ausklappen' },
    h('span', { class: 'chev' }, '▾'), 'Rückblick',
    h('span', { class: 'muted' }, `${dayDate(today).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', timeZone: 'UTC' })} · ${list.length} ${list.length === 1 ? 'Jahr' : 'Jahre'}`));
  head.addEventListener('click', () => {
    const c = !box.classList.contains('collapsed');
    box.classList.toggle('collapsed', c);
    head.setAttribute('aria-expanded', String(!c));
    localStorage.setItem('darkroom-mem-collapsed', c ? '1' : '0');
  });
  const row = h('div', { class: 'mem-row' }, ...list.map((m) => {
    const card = h('button', { class: 'mem-card', title: `Fotos vom ${dayDate(m.day).toLocaleDateString('de-DE', { timeZone: 'UTC' })} zeigen` },
      h('img', { src: `/api/thumb/${m.cover}`, alt: '', loading: 'lazy' }),
      h('span', { class: 'mem-label' }, h('b', {}, m.years === 1 ? 'Vor 1 Jahr' : `Vor ${m.years} Jahren`),
        h('span', {}, `${m.day.slice(0, 4)} · ${m.count} ${m.count === 1 ? 'Foto' : 'Fotos'}`)));
    card.addEventListener('click', () => { S.dayPushed = true; location.hash = `#/day/${m.day}`; });
    return card;
  }));
  box.append(head, row);
}

/** 75.4 -> "1:15" */
function fmtDur(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}
const isVideoId = (id) => !!S.lib.items.find((a) => a.id === id)?.video;
/** photo-only actions (HDR, sync, export …): leave the videos out */
function photoIds(ids, what) {
  const out = ids.filter((id) => !isVideoId(id));
  if (out.length < ids.length) toast(`${ids.length - out.length} ${ids.length - out.length === 1 ? 'Video' : 'Videos'} übersprungen – ${what} geht nur mit Fotos.`, { ms: 3500 });
  return out;
}
function cell(a) {
  const c = h('div', { class: 'cell' + (a.id === (S.vid || S.id) ? ' selected' : '') + (S.sel.has(a.id) ? ' picked' : '') + (lookSaving(a.id) ? ' saving' : '') + (!lookSaving(a.id) && S.taskOn?.get(a.id) ? ' tasking' : ''), title: a.name, 'data-id': a.id, 'data-v': a.thumbhash || null },
    h('span', { class: 'pick', 'aria-hidden': 'true' }),
    h('img', { src: thumbSrc(a.id, 'thumb', a.thumbhash), loading: 'lazy', alt: '' }),
    savingLook.has(a.id) ? lookBadge() : null,
    !lookSaving(a.id) && S.taskOn?.get(a.id) ? taskBadge(S.taskOn.get(a.id)) : null,
    a.video ? h('span', { class: 'media-badge', title: 'Video' }, h('span', { class: 'play-ico' }), fmtDur(a.duration)) : a.live ? h('span', { class: 'media-badge live', title: 'Live-Foto' }, 'LIVE') : null,
    h('div', { class: 'tags' }, rawTag(a), nrTag(a), a.stack ? h('span', { class: 'tag' }, `▤ ${a.stack}`) : null,
      a.draft ? h('span', { class: 'tag draft', title: 'Ungespeicherte Änderungen (Entwurf)' }, '✎ Entwurf') : null,
      a.preset ? h('span', { class: 'tag preset', title: `Voreinstellungen aus ${a.preset === 'AAE' ? 'Apple Fotos (AAE-Datei)' : a.preset === 'XMP+AAE' ? 'XMP- und AAE-Datei' : 'einer XMP-Datei'} liegen vor (Original im Stapel) – sie gelten beim Öffnen im Editor` }, a.preset === true ? 'XMP' : a.preset) : null,
      gpsTag(a.gps)),
    a.favorite ? h('span', { class: 'fav', title: 'Favorit' }, '♥') : null,
    ratingTag(a.rating));
  return bindCell(c, a);
}
/** open / pick / long press on a library tile or list row */
function bindCell(c, a) {
  if (a.rating === -1) c.classList.add('rejected');
  c.addEventListener('mouseenter', () => { S.hoverId = a.id; });
  c.addEventListener('mouseleave', () => { if (S.hoverId === a.id) S.hoverId = null; });
  c.addEventListener('click', (e) => {
    if (gridTouch.longPressed) { gridTouch.longPressed = false; e.preventDefault(); return; } // the long press already picked it
    if (S.selecting || e.ctrlKey || e.metaKey || e.shiftKey) { pickCell(a.id, e.shiftKey); return; }
    if (settings.openIn === 'editor' && a.video) location.hash = `#/video/${a.id}`;
    else if (settings.openIn === 'editor') { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${a.id}`; }
    else { S.vFromLib = true; location.hash = `#/view/${a.id}`; }
  });
  // long press (touch) starts selecting, right click (mouse) opens the menu. Touch uses our own timer:
  // some browsers (older iPad Safari) send contextmenu for a plain tap, others never send it on touch.
  c.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (e.pointerType === 'touch' || gridTouch.recent()) return;
    openPhotoMenu(a, e.clientX, e.clientY, c);
  });
  c.addEventListener('pointerdown', (e) => gridTouch.down(e, a.id));
  return c;
}
/** touch long press on library cells (500 ms without moving) */
const gridTouch = {
  t: null, x: 0, y: 0, at: -1e9, longPressed: false,
  recent() { return performance.now() - this.at < 1500; },
  down(e, id) {
    if (e.pointerType !== 'touch') return;
    this.cancel();
    this.at = performance.now();
    this.longPressed = false;
    this.x = e.clientX; this.y = e.clientY;
    this.t = setTimeout(() => {
      this.t = null;
      this.longPressed = true;
      setTimeout(() => { this.longPressed = false; }, 800); // no click follows on some devices
      if (!S.sel.has(id)) pickCell(id, false);
      navigator.vibrate?.(15);
    }, 500);
  },
  cancel() { if (this.t) { clearTimeout(this.t); this.t = null; } },
};
addEventListener('pointermove', (e) => {
  if (gridTouch.t && e.pointerType === 'touch' && Math.hypot(e.clientX - gridTouch.x, e.clientY - gridTouch.y) > 10) gridTouch.cancel();
  if (e.pointerType === 'touch') gridTouch.at = performance.now();
}, { passive: true });
['pointerup', 'pointercancel'].forEach((t) => addEventListener(t, (e) => {
  if (e.pointerType === 'touch') { gridTouch.cancel(); gridTouch.at = performance.now(); }
}, { passive: true }));
$('#grid-wrap').addEventListener('scroll', () => gridTouch.cancel(), { passive: true });

// ---------------------------------------------------------------- stars / pick / reject (stored in Immich)
function ratingTag(r) {
  if (r === -1) return h('span', { class: 'stars rej', title: 'Abgelehnt' }, '✕');
  if (r > 0) return h('span', { class: 'stars', title: `${r} ${r === 1 ? 'Stern' : 'Sterne'}` }, '★'.repeat(r));
  return null;
}
function refreshCell(a) {
  const c = $(`#grid .cell[data-id="${a.id}"]`);
  if (!c) return;
  if (c.classList.contains('row')) { c.replaceWith(listRow(a)); return; }
  c.querySelector('.stars')?.remove(); c.querySelector('.fav')?.remove();
  const t = ratingTag(a.rating); if (t) c.append(t);
  if (a.favorite) c.append(h('span', { class: 'fav', title: 'Favorit' }, '♥'));
  c.classList.toggle('rejected', a.rating === -1);
}
const flagLabel = (p) => p.favorite !== undefined ? (p.favorite ? '♥ Favorit' : 'kein Favorit')
  : p.rating === -1 ? '✕ Abgelehnt' : p.rating ? '★'.repeat(p.rating) : 'ohne Bewertung';
/** patch = { rating } (1-5, -1 rejected, null) or { favorite } */
async function setFlags(ids, patch) {
  if (!ids.length) return;
  try {
    await api('/api/flags', { method: 'POST', json: { ids, ...patch } });
  } catch (e) { toast('Bewertung fehlgeschlagen: ' + e.message, { error: true }); return; }
  const set = new Set(ids);
  for (const a of S.lib.items) if (set.has(a.id)) { Object.assign(a, patch); refreshCell(a); }
  if (S.info && set.has(S.id)) { Object.assign(S.info.asset, patch); renderRating(); }
  if (S.vAsset && set.has(S.vid)) { Object.assign(S.vAsset, patch); renderViewerBar(); }
  toast(ids.length > 1 ? `${flagLabel(patch)} · ${ids.length} Fotos` : flagLabel(patch), { ms: 1200 });
}
/** keys shared by library and develop: 0-5 stars, P favourite, X reject, U clear */
function flagKey(e, ids, cur) {
  const k = e.key.toLowerCase();
  if (/^[0-5]$/.test(k)) setFlags(ids, { rating: +k || null });
  else if (k === 'p') setFlags(ids, { favorite: !cur?.favorite });
  else if (k === 'x') setFlags(ids, { rating: cur?.rating === -1 ? null : -1 });
  else if (k === 'u') { setFlags(ids, { rating: null }); if (cur?.favorite) setFlags(ids, { favorite: false }); }
  else return false;
  return true;
}
function renderRating() {
  const el = $('#rating');
  const a = S.info?.asset;
  el.innerHTML = '';
  if (!a) return;
  $('#m-rate').classList.toggle('active', a.rating > 0 || !!a.favorite);
  $('#m-rate').title = a.rating === -1 ? 'Abgelehnt' : a.rating > 0 ? `${a.rating} Sterne` : 'Bewerten';
  for (let i = 1; i <= 5; i++) {
    el.append(h('button', { class: 'star' + (a.rating >= i ? ' on' : ''), title: `${i} ${i === 1 ? 'Stern' : 'Sterne'} (${i})`,
      onclick: () => setFlags([S.id], { rating: a.rating === i ? null : i }) }, '★'));
  }
  el.append(
    h('button', { class: 'flag fav' + (a.favorite ? ' on' : ''), title: 'Favorit (P)', onclick: () => setFlags([S.id], { favorite: !a.favorite }) }, '♥'),
    h('button', { class: 'flag rej' + (a.rating === -1 ? ' on' : ''), title: 'Ablehnen (X)', onclick: () => setFlags([S.id], { rating: a.rating === -1 ? null : -1 }) }, '✕'));
}
function rateMenu(ids) {
  const box = h('div', { class: 'rate-menu' },
    h('h3', {}, `${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} bewerten`),
    h('div', { class: 'row gap wrap' }, ...[1, 2, 3, 4, 5].map((n) => h('button', { onclick: () => { modal(null); setFlags(ids, { rating: n }); } }, '★'.repeat(n)))),
    h('div', { class: 'row gap wrap' },
      h('button', { onclick: () => { modal(null); setFlags(ids, { favorite: true }); } }, '♥ Favorit'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { favorite: false }); } }, 'Kein Favorit'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { rating: -1 }); } }, '✕ Ablehnen'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { rating: null }); } }, 'Bewertung entfernen')),
    h('div', { class: 'hint' }, 'Tastatur: 1–5 Sterne · 0 keine · P Favorit · X ablehnen · U zurücksetzen'),
    h('div', { class: 'btnrow' }, h('span', { style: 'flex:1' }), h('button', { onclick: () => modal(null) }, 'Schließen')));
  modal([box]);
}

// ---------------------------------------------------------------- right click on a photo (mouse)
function closePhotoMenu() {
  $('#photo-menu')?.remove();
  $$('#grid .cell.ctx').forEach((c) => c.classList.remove('ctx'));
}
/** The menu of a photo: for the whole selection when it was opened on a selected photo, else for this
 *  one only - the selection itself stays as it is. In the viewer (c = null): the photo shown. */
function openPhotoMenu(a, x, y, c = null) {
  closePhotoMenu();
  const viewer = S.view === 'viewer';
  const ids = !viewer && S.sel.has(a.id) ? [...S.sel] : [a.id], n = ids.length, one = n === 1;
  const items = ids.map((i) => (i === a.id ? a : S.lib.items.find((q) => q.id === i))).filter(Boolean);
  const photos = items.filter((q) => !q.video).length;
  const drafts = viewer ? [] : items.filter((q) => q.draft).map((q) => q.id);
  (c ? (one ? [c] : $$('#grid .cell.picked')) : []).forEach((q) => q.classList.add('ctx'));
  const menu = h('div', { id: 'photo-menu', class: 'menu photo-menu', role: 'menu', oncontextmenu: (e) => e.preventDefault() });
  const add = (key, label, fn, { on = true, cls = '', hint = '' } = {}) => on && menu.append(
    h('button', { role: 'menuitem', 'data-do': key, class: cls, onclick: () => { closePhotoMenu(); fn(); } }, label, hint ? h('kbd', {}, hint) : null));
  const line = () => { if (menu.lastElementChild && menu.lastElementChild.tagName !== 'HR') menu.append(h('hr')); };
  /** the photos without the videos */
  const ph = (what, fn, min = 1) => () => { const p = photoIds(ids, what); if (p.length >= min) fn(p); };
  const set = (patch) => { closePhotoMenu(); setFlags(ids, patch); };
  menu.append(h('div', { class: 'menu-title' }, one ? a.name || 'Foto' : `${n} ausgewählte Fotos`));
  const stars = Math.max(0, one ? a.rating || 0 : 0);
  menu.append(h('div', { class: 'pm-rate' },
    ...[1, 2, 3, 4, 5].map((k) => h('button', { class: 'star' + (stars >= k ? ' on' : ''), 'data-do': `star${k}`, title: `${k} ${k === 1 ? 'Stern' : 'Sterne'}`, onclick: () => set({ rating: one && a.rating === k ? null : k }) }, '★')),
    h('button', { class: 'flag fav' + (one && a.favorite ? ' on' : ''), 'data-do': 'fav', title: 'Favorit', onclick: () => set({ favorite: !(one ? a.favorite : items.every((q) => q.favorite)) }) }, '♥'),
    h('button', { class: 'flag rej' + (one && a.rating === -1 ? ' on' : ''), 'data-do': 'reject', title: 'Ablehnen', onclick: () => set({ rating: one && a.rating === -1 ? null : -1 }) }, '✕')));
  line();
  add('view', 'Ansehen', () => { S.vFromLib = true; location.hash = `#/view/${a.id}`; }, { on: one && !viewer });
  add('edit', 'Bearbeiten', () => {
    if (viewer) editFromViewer();
    else if (a.video) location.hash = `#/video/${a.id}`;
    else { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${a.id}`; }
  }, { on: one });
  add('auto', 'Auto verbessern…', ph('Auto verbessern', batchAutoDialog), { on: photos > 0 && !viewer });
  add('denoise', 'Entrauschen…', ph('Entrauschen', denoiseDialog), { on: photos > 0 });
  add('sync', 'Einstellungen übertragen…', ph('Übertragen', openSync), { on: photos > 0 && !viewer });
  add('save', drafts.length === 1 ? 'Entwurf speichern' : `${drafts.length} Entwürfe speichern`, () => jobs.add(drafts), { on: drafts.length > 0 });
  line();
  add('compare', 'Vergleichen', ph('Vergleichen', compareView, 2), { on: photos > 1 && photos <= 4 });
  add('merge', 'Zusammenfügen (HDR, Panorama)…', ph('Zusammenfügen', mergeDialog, 2), { on: photos > 1 });
  add('versions', 'Versionen…', ph('Versionen', versionsDialog), { on: photos > 0 });
  add('album', 'Zu Album hinzufügen…', () => albumPicker(ids, { onDone: () => { if (ids.some((i) => S.sel.has(i))) setSelecting(false); } }));
  add('unalbum', 'Aus Album entfernen…', () => takeOutOfAlbum(ids), { on: !!S.lib.albumId && !viewer });
  add('kw', 'Stichwörter…', () => keywordsDialog(ids));
  line();
  add('download', 'Herunterladen', () => h('a', { href: `/api/file/${a.id}`, download: '' }).click(), { on: one });
  add('export', 'Exportieren…', ph('Exportieren', exportDialog), { on: photos > 0 });
  add('print', 'Drucken…', ph('Drucken', (p) => printDialog(p)), { on: photos > 0 });
  add('exif', 'Aufnahmedaten (EXIF)', () => showExif(a.id), { on: one });
  add('immich', 'In Immich öffnen ↗', () => window.open(`${S.status.publicUrl}/photos/${a.id}`, '_blank', 'noopener'), { on: one && !!S.status?.publicUrl });
  if (!viewer) {
    line();
    add('select', 'Auswählen', () => pickCell(a.id, false), { on: !S.sel.has(a.id), hint: 'Strg + Klick' });
    add('unselect', 'Auswahl aufheben', () => setSelecting(false), { on: S.sel.size > 0 });
    add('delete', 'Löschen…', () => deletePhotosDialog(ids), { cls: 'warn-item' });
  }
  if (menu.lastElementChild.tagName === 'HR') menu.lastElementChild.remove();
  document.body.append(menu);
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  menu.tabIndex = -1; menu.focus({ preventScroll: true });
  menu.addEventListener('keydown', (e) => { // (not the shortcuts of the library behind it)
    e.stopPropagation();
    const bs = [...menu.querySelectorAll('button[role=menuitem]')], i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') bs[(i + 1) % bs.length].focus();
    else if (e.key === 'ArrowUp') bs[(i <= 0 ? bs.length : i) - 1].focus();
    else if (e.key === 'Escape') closePhotoMenu();
    else return;
    e.preventDefault();
  });
}
// a click beside the menu only closes it: it does not open the photo under it
let menuShut = false;
document.addEventListener('pointerdown', (e) => {
  menuShut = false;
  if (!$('#photo-menu') || e.target.closest('#photo-menu')) return;
  closePhotoMenu();
  menuShut = e.button === 0 && !!e.target.closest('#grid .cell');
}, true);
document.addEventListener('click', (e) => { if (menuShut) { menuShut = false; e.stopPropagation(); e.preventDefault(); } }, true);
addEventListener('hashchange', closePhotoMenu);
addEventListener('resize', closePhotoMenu);
addEventListener('blur', closePhotoMenu);
addEventListener('wheel', (e) => { if (!e.target.closest?.('#photo-menu')) closePhotoMenu(); }, { passive: true });

const PIN = '<svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';
const PIN_OFF = '<svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><path d="M3 3l18 18"/></svg>';
function gpsTag(gps) {
  if (gps == null) return null;
  const t = h('span', { class: 'tag ' + (gps ? 'gps' : 'nogps'), title: gps ? 'Standort vorhanden' : 'Kein Standort' });
  t.innerHTML = gps ? PIN : PIN_OFF;
  return t;
}
function markGps(ids, on) {
  const set = new Set(ids);
  for (const a of S.lib.items) {
    if (!set.has(a.id)) continue;
    a.gps = on;
    const c = $(`#grid .cell[data-id="${a.id}"] .tags`);
    if (!c) continue;
    c.querySelector('.gps, .nogps')?.remove();
    const t = gpsTag(on); if (t) c.append(t);
  }
}

// ---------------------------------------------------------------- develop: location (Dawarich geotagging)
const osm = (lat, lon) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`;
/** small OSM map tile with a marker at lat/lon */
function mapTile(lat, lon) {
  const z = 14, n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const tx = Math.floor(x), ty = Math.floor(y);
  const wrap = h('a', { class: 'loc-map', href: osm(lat, lon), target: '_blank', rel: 'noopener', title: 'Auf der Karte öffnen' });
  const fx = (x - tx) * 256, fy = (y - ty) * 256;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const img = h('img', { src: `https://tile.openstreetmap.org/${z}/${(tx + dx + n) % n}/${ty + dy}.png`, alt: '', loading: 'lazy',
        style: `left:calc(50% - ${(fx - dx * 256).toFixed(1)}px);top:calc(50% - ${(fy - dy * 256).toFixed(1)}px)` });
      if (dx === 0 && dy === 0) img.addEventListener('error', () => wrap.classList.add('hidden'));
      wrap.append(img);
    }
  }
  const pin = h('span', { class: 'loc-pin' }); pin.innerHTML = PIN;
  wrap.append(pin, h('span', { class: 'loc-attr' }, '© OpenStreetMap'));
  return wrap;
}
function renderLocation(sugg) {
  const body = $('#loc-body');
  if (!body || !S.info) return;
  const ex = S.info.exif || {};
  body.innerHTML = '';
  const has = ex.latitude != null && ex.longitude != null;
  if (has) {
    const place = [ex.city, ex.country].filter(Boolean).join(', ');
    body.append(mapTile(ex.latitude, ex.longitude),
      h('div', { class: 'loc-line' }, h('span', { class: 'gps-dot' }), place || 'Standort vorhanden'),
      h('a', { href: osm(ex.latitude, ex.longitude), target: '_blank', rel: 'noopener', class: 'muted small-text' }, `${(+ex.latitude).toFixed(5)}, ${(+ex.longitude).toFixed(5)}`));
  } else body.append(h('div', { class: 'loc-line muted' }, 'Kein Standort gespeichert.'));
  if (!S.info.geotag) {
    if (!has) body.append(h('div', { class: 'muted small-text' }, 'Zum Taggen Dawarich einrichten (Werkzeuge → Geotagging).'));
    return;
  }
  if (sugg === 'loading') { body.append(h('div', { class: 'muted small-text' }, h('span', { class: 'spinner' }), ' Frage Dawarich…')); return; }
  if (sugg) {
    const m = sugg.match || sugg.nearest;
    const when = new Date(sugg.taken).toLocaleString('de-DE');
    if (m) {
      const mins = Math.round(m.dt / 60);
      const take = h('button', { class: 'small primary' }, has ? 'Standort ersetzen' : 'Standort übernehmen');
      take.addEventListener('click', () => setLocation(m.lat, m.lon, take));
      body.append(h('div', { class: 'loc-sugg' + (sugg.match ? '' : ' far') },
        h('div', { class: 'small-text' }, h('b', {}, 'Dawarich: '), `${m.method}, ${mins < 1 ? '< 1' : mins} min Abstand`),
        sugg.match ? null : h('div', { class: 'warn small-text' }, sugg.reason),
        mapTile(m.lat, m.lon),
        h('div', { class: 'muted small-text' }, `Aufnahme ${when} (${sugg.zone})`),
        take));
    } else body.append(h('div', { class: 'warn small-text' }, sugg.reason || 'Kein passender Punkt.'), h('div', { class: 'muted small-text' }, `Aufnahme ${when} (${sugg.zone})`));
    return;
  }
  const btn = h('button', { class: 'small' + (has ? '' : ' primary') }, has ? 'Mit Dawarich vergleichen' : 'Mit Dawarich taggen');
  btn.addEventListener('click', () => suggestLocation());
  body.append(h('div', { class: 'row gap' }, btn));
}
async function suggestLocation() {
  const id = S.id;
  renderLocation('loading');
  try {
    const res = await api(`/api/geotag/suggest/${id}`);
    if (S.id === id) renderLocation(res);
  } catch (e) {
    if (S.id === id) { renderLocation(); toast('Dawarich: ' + e.message, { error: true }); }
  }
}
async function setLocation(lat, lon, btn) {
  const id = S.id;
  if (btn) { btn.disabled = true; btn.textContent = 'Speichert…'; }
  try {
    const res = await api(`/api/geotag/asset/${id}`, { method: 'PUT', json: { lat, lon } });
    if (S.id === id) { Object.assign(S.info.exif, { latitude: lat, longitude: lon, city: null, country: null }); renderLocation(); }
    markGps([id, ...res.tagged, S.openedVia].filter(Boolean), true);
    pre.delete(id);
    toast(`Standort gespeichert${res.tagged.length > 1 ? ` (Original + ${res.tagged.length - 1} ${res.tagged.length === 2 ? 'Version' : 'Versionen'})` : ''}.`);
  } catch (e) {
    toast('Standort speichern fehlgeschlagen: ' + e.message, { error: true });
    if (btn) { btn.disabled = false; btn.textContent = 'Standort übernehmen'; }
  }
}

// ---------------------------------------------------------------- library: filters
const FILTER_LABELS = {
  gps: { yes: 'mit Standort', no: 'ohne Standort' }, kind: { raw: 'RAW', other: 'kein RAW' }, media: { photo: 'nur Fotos', video: 'nur Videos' },
  edited: { yes: 'bearbeitet', no: 'unbearbeitet' },
  flag: { pick: '♥ Favoriten', rejected: '✕ abgelehnt', notrejected: 'ohne abgelehnte' },
};
function activeFilters() { return Object.values(S.lib.filters).filter((v) => v !== '' && v != null && v !== false).length; }
function filterSummary() {
  const f = S.lib.filters, out = [];
  for (const k of ['media', 'gps', 'kind', 'edited', 'flag']) if (f[k]) out.push(FILTER_LABELS[k][f[k]]);
  if (f.rating) out.push(f.rating === '5' ? '★★★★★' : `ab ${'★'.repeat(+f.rating)}`);
  if (f.unrated) out.push('unbewertet');
  for (const k of ['make', 'model', 'lensModel', 'country']) if (f[k]) out.push(f[k]);
  if (f.from || f.to) out.push(`${f.from ? new Date(f.from).toLocaleDateString('de-DE') : '…'} – ${f.to ? new Date(f.to).toLocaleDateString('de-DE') : '…'}`);
  if (f.day) out.push(`am ${dayDate(f.day).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  if (f.sizeMin || f.sizeMax) out.push(f.sizeMin && f.sizeMax ? `${f.sizeMin}–${f.sizeMax} MB` : f.sizeMin ? `ab ${f.sizeMin} MB` : `bis ${f.sizeMax} MB`);
  if (f.isoMin || f.isoMax) out.push(f.isoMin && f.isoMax ? `ISO ${f.isoMin}–${f.isoMax}` : f.isoMin ? `ab ISO ${f.isoMin}` : `bis ISO ${f.isoMax}`);
  if (f.notInAlbum) out.push('in keinem Album');
  if (f.tag) out.push('# ' + (tagName(f.tag) || 'Stichwort'));
  return out;
}
function updateFilterUi() {
  const n = activeFilters();
  $('#filter-count').textContent = String(n);
  $('#filter-count').classList.toggle('hidden', !n);
  $('#btn-filter').classList.toggle('active', !!n);
  if ($('#filter-reset')) $('#filter-reset').disabled = !n;
  albumPane.sync();
  const sum = $('#filter-sum');
  sum.innerHTML = '';
  if (n) {
    const clear = h('a', { href: '#', class: 'clear' }, 'zurücksetzen');
    clear.addEventListener('click', (e) => { e.preventDefault(); setFilters({}); renderFilterPanel(); });
    sum.append(filterSummary().join(' · '), ' · ', clear);
  }
}
function setFilters(f) {
  S.lib.filters = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v != null && v !== false));
  sessionStorage.setItem('darkroom-filters', JSON.stringify(S.lib.filters));
  updateFilterUi();
  loadGrid(true);
}
const suggestCache = new Map();
async function suggest(type, params = {}) {
  const key = type + JSON.stringify(params);
  if (!suggestCache.has(key)) suggestCache.set(key, api(`/api/suggestions?${new URLSearchParams({ type, ...params })}`).catch(() => []));
  return suggestCache.get(key);
}
function renderFilterPanel() {
  const panel = $('#filter-panel');
  const f = { ...S.lib.filters };
  panel.innerHTML = '';
  const sel = (key, label, opts) => {
    const s = h('select', {}, ...opts.map(([v, t]) => h('option', { value: v }, t)));
    s.value = f[key] || '';
    s.addEventListener('change', () => { f[key] = s.value; if (key === 'make') delete f.model; setFilters(f); renderFilterPanel(); });
    return h('label', {}, h('span', {}, label), s);
  };
  const dyn = (key, label, type, params) => {
    const s = h('select', {}, h('option', { value: '' }, 'Alle'));
    if (f[key]) s.append(h('option', { value: f[key] }, f[key]));
    s.value = f[key] || '';
    suggest(type, params).then((list) => {
      for (const v of list) if (v !== f[key]) s.append(h('option', { value: v }, v));
    });
    s.addEventListener('change', () => { f[key] = s.value; if (key === 'make') delete f.model; setFilters(f); renderFilterPanel(); });
    return h('label', {}, h('span', {}, label), s);
  };
  const tagSel = () => {
    const s = h('select', {}, h('option', { value: '' }, 'Alle'));
    loadTags().then((list) => {
      for (const t of list) s.append(h('option', { value: t.id }, t.value));
      s.value = f.tag || '';
    });
    s.addEventListener('change', () => { f.tag = s.value; setFilters(f); });
    return h('label', {}, h('span', {}, 'Stichwort'), s);
  };
  const date = (key, label) => {
    const i = h('input', { type: 'date', value: f[key] || '' });
    i.addEventListener('change', () => { f[key] = i.value; setFilters(f); });
    return h('label', {}, h('span', {}, label), i);
  };
  const num = (key, label, unit) => {
    const i = h('input', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', placeholder: unit, value: f[key] ?? '', class: 'fp-mb', id: 'flt-' + key });
    i.addEventListener('change', () => { const v = parseFloat(i.value.replace(',', '.')); f[key] = v >= 0 ? String(v) : ''; setFilters(f); });
    return h('label', {}, h('span', {}, label), i);
  };
  const na = h('input', { type: 'checkbox', checked: !!f.notInAlbum });
  na.addEventListener('change', () => { f.notInAlbum = na.checked; setFilters(f); });
  const rating = h('select', {},
    ...[['', 'Alle'], ['1', 'ab ★'], ['2', 'ab ★★'], ['3', 'ab ★★★'], ['4', 'ab ★★★★'], ['5', '★★★★★'], ['u', 'Unbewertet']].map(([v, t]) => h('option', { value: v }, t)));
  rating.value = f.unrated ? 'u' : f.rating || '';
  rating.addEventListener('change', () => {
    if (rating.value === 'u') { f.unrated = true; delete f.rating; } else { f.rating = rating.value; delete f.unrated; }
    setFilters(f);
  });
  const reset = h('button', { class: 'small', id: 'filter-reset', disabled: !activeFilters() }, 'Alle Filter zurücksetzen');
  reset.addEventListener('click', () => { setFilters({}); renderFilterPanel(); });
  panel.append(
    sel('media', 'Medientyp', [['', 'Fotos und Videos'], ['photo', 'Nur Fotos'], ['video', 'Nur Videos']]),
    sel('gps', 'Standort', [['', 'Alle'], ['no', 'Ohne Standort'], ['yes', 'Mit Standort']]),
    sel('kind', 'Dateityp', [['', 'Alle'], ['raw', 'Nur RAW'], ['other', 'Kein RAW (JPEG, HEIC …)']]),
    sel('edited', 'Darkroom', [['', 'Alle'], ['yes', 'Mit Darkroom bearbeitet'], ['no', 'Noch nicht bearbeitet']]),
    h('label', {}, h('span', {}, 'Bewertung'), rating),
    sel('flag', 'Markierung', [['', 'Alle'], ['notrejected', 'Ohne abgelehnte'], ['pick', '♥ Nur Favoriten'], ['rejected', '✕ Nur abgelehnte']]),
    dyn('make', 'Kamera-Hersteller', 'camera-make', {}),
    dyn('model', 'Kamera-Modell', 'camera-model', f.make ? { make: f.make } : {}),
    dyn('lensModel', 'Objektiv', 'camera-lens-model', f.make ? { make: f.make } : {}),
    dyn('country', 'Land', 'country', {}),
    tagSel(),
    date('from', 'Aufgenommen ab'),
    date('to', 'Aufgenommen bis'),
    num('isoMin', 'ISO ab', 'z. B. 3200'),
    num('isoMax', 'ISO bis', 'z. B. 800'),
    num('sizeMin', 'Dateigröße ab (MB)', 'MB'),
    num('sizeMax', 'Dateigröße bis (MB)', 'MB'),
    S.lib.albumId ? '' : h('label', { class: 'check' }, na, h('span', {}, 'In keinem Album')),
    h('div', { class: 'fp-actions' }, reset));
}
$('#sel-rate').addEventListener('click', () => rateMenu([...S.sel]));
$('#m-rate').addEventListener('click', () => { if (S.id) rateMenu([S.id]); });
$('#btn-filter').addEventListener('click', () => {
  const p = $('#filter-panel');
  const open = p.classList.toggle('hidden') === false;
  if (open) renderFilterPanel();
});
updateFilterUi();

// ---------------------------------------------------------------- albums: add photos (library selection / develop)
async function albumPicker(ids, { withVersions = false, onDone } = {}) {
  let list = [];
  const search = h('input', { type: 'search', placeholder: 'Album suchen oder neuen Namen eingeben…' });
  const ul = h('ul', { class: 'album-pick' });
  const status = h('div', { class: 'hint' });
  const n = ids.length;
  const add = async (body, label) => {
    status.innerHTML = '<span class="spinner"></span> Wird hinzugefügt…';
    ul.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const res = await api('/api/albums/add', { method: 'POST', json: { ids, withVersions, ...body } });
      modal(null);
      toast(res.created ? `Album „${label}“ angelegt mit ${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'}.`
        : `${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'} zu „${label}“ hinzugefügt${res.already ? ` (${res.already} waren schon drin)` : ''}.`);
      loadAlbums();
      onDone?.();
    } catch (e) {
      status.textContent = 'Fehler: ' + e.message;
      ul.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };
  const render = () => {
    const q = search.value.trim().toLowerCase();
    ul.innerHTML = '';
    const exact = list.some((a) => (a.name || '').toLowerCase() === q);
    if (q && !exact) {
      const b = h('button', { class: 'new' }, `+ Neues Album „${search.value.trim()}“`);
      b.addEventListener('click', () => add({ albumName: search.value.trim() }, search.value.trim()));
      ul.append(h('li', {}, b));
    }
    for (const a of list.filter((x) => !q || (x.name || '').toLowerCase().includes(q))) {
      const b = h('button', {}, h('span', {}, a.name || '(ohne Name)'), h('span', { class: 'muted' }, String(a.count ?? '')));
      b.addEventListener('click', () => add({ albumId: a.id }, a.name));
      ul.append(h('li', {}, b));
    }
    if (!ul.children.length) ul.append(h('li', { class: 'muted' }, 'Noch keine Alben – Namen eingeben, um eines anzulegen.'));
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') ul.querySelector('button')?.click(); });
  modal([
    h('h3', {}, `Zu Album hinzufügen (${n} ${n === 1 ? 'Foto' : 'Fotos'}${withVersions ? ' + Versionen' : ''})`),
    search, ul, status,
    h('div', { class: 'actions' }, h('button', { onclick: () => modal(null) }, 'Abbrechen')),
  ]);
  setTimeout(() => search.focus(), 50);
  ul.append(h('li', { class: 'muted' }, h('span', { class: 'spinner' }), ' Lädt Alben…'));
  try { list = await api('/api/albums'); } catch { list = []; }
  render();
}
// the selection bar's height (and where it sits) -> the room left below the photos (phone)
new ResizeObserver(() => {
  const b = $('#sel-bar');
  if (!b || b.classList.contains('hidden')) return;
  document.body.style.setProperty('--sel-h', `${Math.ceil(innerHeight - b.getBoundingClientRect().top)}px`);
}).observe($('#sel-bar'));
$('#sel-album').addEventListener('click', () => albumPicker([...S.sel], { onDone: () => setSelecting(false) }));
// inside an album: take the selected photos out of it (with their stacks and versions); nothing is deleted
$('#sel-unalbum').addEventListener('click', () => takeOutOfAlbum([...S.sel]));
async function takeOutOfAlbum(ids) {
  const albumId = S.lib.albumId;
  if (!albumId || !ids.length) return;
  const name = (S.albums || []).find((a) => a.id === albumId)?.name || 'diesem Album';
  const n = ids.length;
  if (!confirm(`${n} ${n === 1 ? 'Foto' : 'Fotos'} aus „${name}“ entfernen?\n\nMit ${n === 1 ? 'seinem' : 'ihrem'} Stapel und ${n === 1 ? 'seinen' : 'ihren'} Versionen. Gelöscht wird nichts – ${n === 1 ? 'es bleibt' : 'sie bleiben'} in der Bibliothek.`)) return;
  try {
    await api('/api/albums/remove', { method: 'POST', json: { albumId, ids, withStack: true } });
    toast(`${n} ${n === 1 ? 'Foto' : 'Fotos'} aus „${name}“ entfernt.`, { ms: 3000 });
    setSelecting(false);
    S.lib.stale = true;
    if (S.lib.albumId === albumId) loadGrid(true);
  } catch (e) { toast('Entfernen: ' + e.message, { error: true }); }
}

async function renderAlbums() {
  const body = $('#album-body');
  if (!body || !S.id) return;
  const id = S.id;
  let al = [];
  try { al = await api(`/api/asset-albums/${id}`); } catch { /* ignore */ }
  if (S.id !== id) return;
  body.innerHTML = '';
  const chips = h('div', { class: 'album-chips' });
  for (const a of al) {
    const x = h('button', { class: 'x', title: 'Aus diesem Album entfernen' }, '×');
    x.addEventListener('click', async () => {
      if (!confirm(`Foto (mit seinen Versionen) aus „${a.name}“ entfernen?`)) return;
      try { await api('/api/albums/remove', { method: 'POST', json: { albumId: a.id, ids: [id], withVersions: true } }); loadAlbums(); renderAlbums(); }
      catch (e) { toast(e.message, { error: true }); }
    });
    chips.append(h('span', { class: 'album-chip' }, a.name || '(ohne Name)', x));
  }
  if (!al.length) chips.append(h('span', { class: 'muted small-text' }, 'In keinem Album.'));
  const add = h('button', { class: 'small' }, '+ Zu Album hinzufügen…');
  add.addEventListener('click', () => albumPicker([id], { withVersions: true, onDone: renderAlbums }));
  body.append(chips, h('div', { class: 'row gap' }, add));
}

// ---------------------------------------------------------------- library: selection, drafts, sync
function pickCell(id, range) {
  const ids = S.lib.items.map((a) => a.id);
  if (range && S.lastPick && ids.includes(S.lastPick)) {
    const [i, j] = [ids.indexOf(S.lastPick), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(i, j + 1).forEach((x) => S.sel.add(x));
  } else if (S.sel.has(id)) S.sel.delete(id);
  else S.sel.add(id);
  S.lastPick = id;
  S.selecting = true;
  syncPicked();
}
function syncPicked() {
  $$('#grid .cell').forEach((c) => c.classList.toggle('picked', S.sel.has(c.dataset.id)));
  $$('#grid .day').forEach((d) => d.classList.toggle('all-picked', [...d.querySelectorAll('.cell')].every((c) => S.sel.has(c.dataset.id))));
  updateSelBar();
}
function setSelecting(on) {
  S.selecting = on;
  if (!on) { S.sel.clear(); S.lastPick = null; }
  syncPicked();
}
function updateSelBar() {
  const n = S.sel.size;
  document.body.classList.toggle('selecting', S.selecting);
  $('#sel-bar').classList.toggle('hidden', !S.selecting);
  $('#btn-select').textContent = S.selecting ? 'Fertig' : 'Auswählen';
  $('#sel-count').textContent = n ? `${n} ausgewählt` : 'Fotos antippen zum Auswählen';
  const drafts = S.lib.items.filter((a) => S.sel.has(a.id) && a.draft).length;
  $('#sel-save').disabled = !drafts;
  $('#sel-save').textContent = drafts ? `${drafts} speichern` : 'Speichern';
  $('#sel-save').title = drafts ? 'Ungespeicherte Änderungen der ausgewählten Fotos in Immich speichern' : 'Keines der ausgewählten Fotos hat ungespeicherte Änderungen';
  $('#sel-sync').disabled = !n;
  $('#sel-auto').disabled = !n;
  $('#sel-kw').disabled = !n;
  $('#sel-export').disabled = !n;
  $('#sel-print').disabled = !n;
  $('#sel-merge').disabled = n < 2;
  $('#sel-denoise').disabled = !n;
  $('#sel-delorig').disabled = !n;
  $('#sel-versions').disabled = !n;
  $('#sel-delete').disabled = !n;
  $('#sel-unalbum').classList.toggle('hidden', !S.lib.albumId);
  $('#sel-unalbum').disabled = !n;
  $('#sel-compare').disabled = n < 2 || n > 4;
  $('#sel-compare').title = n > 4 ? 'Bis zu 4 Fotos vergleichen' : 'Ausgewählte Fotos nebeneinander vergleichen (C)';
}
async function refreshDraftCount() {
  try {
    const d = await api('/api/drafts');
    S.draftCount = d.count;
    const b = $('#btn-drafts-save');
    b.classList.toggle('hidden', !d.count);
    b.textContent = `✎ ${d.count} ${d.count === 1 ? 'Entwurf' : 'Entwürfe'} speichern`;
    $('#coll-drafts-count').textContent = d.count ? String(d.count) : '';
    $('#collections li[data-coll="drafts"]').classList.toggle('none', !d.count);
  } catch { /* ignore */ }
}
/** Photos changed in the background (saved, denoised, Auto): their tiles, and the version picker of
 *  the photo being viewed, show it at once - without loading the library anew. A tile stands for its
 *  stack, so the server says which photo is on top now and which ids a tile of it may still have. */
const tileQueue = { ids: new Set(), timer: null, busy: false };
function refreshTiles(ids) {
  for (const i of ids) if (i) tileQueue.ids.add(i);
  if (tileQueue.ids.size && !tileQueue.timer) tileQueue.timer = setTimeout(flushTiles, 250);
}
async function flushTiles() {
  if (tileQueue.busy) { tileQueue.timer = setTimeout(flushTiles, 400); return; }
  tileQueue.timer = null;
  tileQueue.busy = true;
  const ids = [...tileQueue.ids];
  tileQueue.ids.clear();
  try {
    for (let k = 0; k < ids.length; k += 200) {
      const res = await api('/api/tiles', { method: 'POST', json: { ids: ids.slice(k, k + 200) } });
      for (const t of res.tiles) { applyTile(t); viewerFollows(t); }
    }
    syncSavingCells();
    updateSelBar();
  } catch { S.lib.stale = true; } finally { tileQueue.busy = false; }
}
function applyTile({ members, item }) {
  const L = S.lib, set = new Set(members), olds = L.items.filter((a) => set.has(a.id));
  if (!olds.length) return;
  if (!item) { takeOutOfGrid(olds.map((a) => a.id)); return; }
  const keep = olds.find((a) => a.id === item.id) || olds[0], was = keep.id;
  if (olds.length > 1) takeOutOfGrid(olds.filter((a) => a !== keep).map((a) => a.id));
  for (const k of Object.keys(keep)) delete keep[k];
  Object.assign(keep, item); // (the same object: its place in the list stays)
  if (was !== item.id) {
    if (S.sel.delete(was)) S.sel.add(item.id);
    if (S.lastPick === was) S.lastPick = item.id;
    if (S.vAnchor === was) S.vAnchor = item.id;
    const look = savingLook.get(was); // the edited picture stays until the save is through
    if (look && !savingLook.has(item.id) && lookSaving(was)) savingLook.set(item.id, { ...look });
  }
  if (!lookSaving(item.id)) dropLook(item.id);
  const c = $(`#grid .cell[data-id="${was}"]`);
  if (!c) return;
  const g = $('#grid').classList;
  c.replaceWith(c.classList.contains('row') ? listRow(keep) : g.contains('timeline') || g.contains('justified') ? tlCell(keep) : cell(keep));
}
/** the photo being viewed was changed: the picker shows the new version; left the editor with
 *  changes to it: on to that version, once it is saved */
function viewerFollows({ members, item }) {
  const vid = S.vid;
  if (S.view !== 'viewer' || !vid || !members.includes(vid) || lookSaving(vid)) return;
  if (savingLook.has(vid) || vImg.src.startsWith('blob:')) {
    dropLook(vid);
    if (item && item.id !== vid) { S.vAnchor = item.id; replaceHash(`#/view/${item.id}`); return; }
    vImg.src = peekSrc(vid);
  }
  api(`/api/exif/${vid}`).then((r) => {
    if (S.vid !== vid) return;
    S.vInfo = r; S.vAsset = { ...(S.vAsset || {}), ...r.asset };
    renderViewerBar(); renderViewerInfo();
  }).catch(() => {});
}
function markDrafts(ids, on) {
  const set = new Set(ids);
  for (const a of S.lib.items) {
    if (!set.has(a.id)) continue;
    a.draft = on;
    const c = $(`#grid .cell[data-id="${a.id}"] .tags`);
    if (!c) continue;
    c.querySelector('.draft')?.remove();
    if (on) c.append(h('span', { class: 'tag draft', title: 'Ungespeicherte Änderungen (Entwurf)' }, '✎ Entwurf'));
  }
  updateSelBar();
}
$('#btn-select').addEventListener('click', () => setSelecting(!S.selecting));
$('#sel-cancel').addEventListener('click', () => setSelecting(false));
$('#sel-all').addEventListener('click', () => { S.lib.items.forEach((a) => S.sel.add(a.id)); syncPicked(); });
$('#sel-save').addEventListener('click', () => {
  const ids = S.lib.items.filter((a) => S.sel.has(a.id) && a.draft).map((a) => a.id);
  if (ids.length) { jobs.add(ids); setSelecting(false); }
});
$('#btn-drafts-save').addEventListener('click', () => {
  const n = S.draftCount || 0;
  if (n > 1 && !confirm(`${n} Fotos mit ungespeicherten Änderungen jetzt in Immich speichern?`)) return;
  jobs.add('all');
});
$('#sel-auto').addEventListener('click', () => { const ids = photoIds(S.lib.items.filter((a) => S.sel.has(a.id)).map((a) => a.id), 'Auto verbessern'); if (ids.length) batchAutoDialog(ids); });
$('#sel-sync').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Übertragen'); if (ids.length) openSync(ids); });
$('#sel-compare').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Vergleichen'); if (ids.length >= 2) compareView(ids); });
$('#sel-kw').addEventListener('click', () => { if (S.sel.size) keywordsDialog([...S.sel]); });
$('#sel-print').addEventListener('click', () => printSelection());
/** the selection, the photo shown or the one in the editor (as it is now) */
function printSelection() { const ids = photoIds([...S.sel], 'Drucken'); if (ids.length) printDialog(ids); }
function printCurrent() {
  if (S.view === 'viewer' && S.vid) { const ids = photoIds([S.vid], 'Drucken'); if (ids.length) printDialog(ids); }
  else if (S.view === 'develop' && S.recipe && S.px) {
    let cv = null;
    try { cv = lookCanvas(); } catch { /* preview from Immich */ }
    printDialog([S.id], { current: true, snapshot: cv });
  } else if (S.sel?.size) printSelection();
  else return false;
  return true;
}
/** the photo or version shown, as it is stored in Immich - one file, no ZIP */
function downloadShown() { if (S.vid) h('a', { href: `/api/file/${S.vid}`, download: '' }).click(); }
$('#sel-export').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Exportieren'); if (ids.length) exportDialog(ids); });
$('#sel-merge').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Zusammenfügen'); if (ids.length >= 2) mergeDialog(ids); });
$('#sel-denoise').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Entrauschen'); if (ids.length) denoiseDialog(ids); });
$('#sel-delorig').addEventListener('click', () => { if (S.sel.size) deleteOriginalsDialog([...S.sel]); });
$('#sel-delete').addEventListener('click', () => { if (S.sel.size) deletePhotosDialog([...S.sel]); });
addEventListener('keydown', (e) => {
  if (e.key !== 'Delete' || S.view !== 'library' || !S.selecting || !S.sel.size) return;
  if (!$('#modal').classList.contains('hidden') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
  e.preventDefault();
  deletePhotosDialog([...S.sel]);
});

// "Löschen": the selected photos into Immich's trash - a tile with its whole stack and its versions
async function deletePhotosDialog(ids) {
  modal([h('h3', {}, 'Fotos löschen'), h('p', { class: 'hint' }, h('span', { class: 'spinner' }), ' Prüfe Stapel und Versionen…')]);
  let res;
  try { res = await api('/api/delete/check', { method: 'POST', json: { ids } }); } catch (e) { modal(null); toast('Prüfung fehlgeschlagen: ' + e.message, { error: true }); return; }
  const cancel = h('button', { onclick: () => modal(null) }, res.photos ? 'Abbrechen' : 'Schließen');
  const ext = res.externalCount ? h('p', { class: 'hint' }, `${res.externalCount} ${res.externalCount === 1 ? 'Foto liegt' : 'Fotos liegen'} in einer externen Bibliothek und ${res.externalCount === 1 ? 'bleibt' : 'bleiben'} (Löschen gibt dort keinen Platz frei): ${res.external.slice(0, 5).join(', ')}${res.externalCount > 5 ? ' …' : ''}`) : null;
  if (!res.photos) { modal([h('h3', {}, 'Nichts zu löschen'), ext, h('div', { class: 'actions' }, cancel)]); return; }
  const P = (n) => `${n} ${n === 1 ? 'Foto' : 'Fotos'}`, F = (n) => `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;
  const extra = res.files - res.photos;
  const go = h('button', { class: 'danger', id: 'del-go' }, `${F(res.files)} in den Papierkorb`);
  const status = h('div', { class: 'hint' });
  go.addEventListener('click', async () => {
    go.disabled = true; cancel.disabled = true;
    status.replaceChildren(h('span', { class: 'spinner' }), ' Wird verschoben…');
    try {
      const r = await api('/api/delete', { method: 'POST', json: { ids } });
      modal(null);
      setSelecting(false);
      toast(`${P(r.photos)} gelöscht (${F(r.trashed)}) – im Papierkorb von Immich wiederherstellbar.${r.warnings?.length ? ' Hinweise: ' + r.warnings.join('; ') : ''}`, { ms: 8000 });
      loadGrid(true);
    } catch (e) {
      status.textContent = 'Fehler: ' + e.message;
      go.disabled = false; cancel.disabled = false;
    }
  });
  modal([
    h('h3', {}, `${P(res.photos)} löschen?`),
    h('p', {}, extra > 0
      ? `Mit ihren Stapeln und gespeicherten Versionen sind das ${F(res.files)}${res.raws ? `, davon ${res.raws} RAW` : ''}${res.versions ? ` und ${res.versions} ${res.versions === 1 ? 'Version' : 'Versionen'}` : ''} – zusammen ${fmtMB(res.bytes)}.`
      : `${F(res.files)}${res.raws ? `, davon ${res.raws} RAW` : ''} – zusammen ${fmtMB(res.bytes)}.`),
    h('ul', { class: 'hint' },
      h('li', {}, 'Alles kommt in den Papierkorb von Immich und lässt sich dort wiederherstellen, bis er geleert wird.'),
      extra > 0 ? h('li', {}, 'Nur einzelne Dateien eines Stapels löschen: „Versionen…“ in der Auswahl.') : null),
    ext, status,
    h('div', { class: 'actions' }, cancel, go),
  ]);
  setTimeout(() => go.focus(), 30);
}
$('#sel-versions').addEventListener('click', () => { const ids = photoIds([...S.sel], 'Versionen'); if (ids.length) versionsDialog(ids); });

// "Originale löschen": the originals of the selected photos go to the Immich
// trash - only those with a saved Darkroom version (checked by the server, twice)
async function deleteOriginalsDialog(ids) {
  modal([h('h3', {}, 'Originale löschen'), h('p', { class: 'hint' }, h('span', { class: 'spinner' }), ' Prüfe, ob gespeicherte Versionen existieren…')]);
  let res;
  try { res = await api('/api/originals/check', { method: 'POST', json: { ids } }); } catch (e) { modal(null); toast('Prüfung fehlgeschlagen: ' + e.message, { error: true }); return; }
  const bytes = res.ok.reduce((s, i) => s + (i.size || 0), 0);
  const skipList = res.skipped.length ? h('details', { class: 'hint delorig-skip' },
    h('summary', {}, `${res.skipped.length} ${res.skipped.length === 1 ? 'Foto wird' : 'Fotos werden'} übersprungen`),
    h('ul', {}, ...res.skipped.slice(0, 50).map((i) => h('li', {}, `${i.name || S.lib.items.find((a) => a.id === i.sel)?.name || i.sel}: ${i.reason}`)),
      res.skipped.length > 50 ? h('li', {}, `… und ${res.skipped.length - 50} weitere`) : null)) : null;
  const cancel = h('button', { onclick: () => modal(null) }, res.ok.length ? 'Abbrechen' : 'Schließen');
  if (!res.ok.length) {
    modal([h('h3', {}, 'Keine Originale zum Löschen'),
      h('p', {}, 'Bei keinem der ausgewählten Fotos gibt es eine gespeicherte Version. Originale werden nur gelöscht, wenn eine Bearbeitung in Immich existiert.'),
      skipList, h('div', { class: 'actions' }, cancel)]);
    if (skipList) skipList.open = true;
    return;
  }
  const go = h('button', { class: 'danger' }, `${res.ok.length} ${res.ok.length === 1 ? 'Original' : 'Originale'} in den Papierkorb`);
  const status = h('div', { class: 'hint' });
  go.addEventListener('click', async () => {
    go.disabled = true; cancel.disabled = true;
    status.innerHTML = '<span class="spinner"></span> Wird erneut geprüft und verschoben…';
    try {
      const r = await api('/api/originals/trash', { method: 'POST', json: { ids } });
      modal(null);
      setSelecting(false);
      toast(`${r.trashed.length} ${r.trashed.length === 1 ? 'Original' : 'Originale'} (${fmtMB(r.bytes)}) in den Immich-Papierkorb verschoben.` +
        (r.skipped.length ? ` ${r.skipped.length} übersprungen.` : ''), { ms: 8000 });
      loadGrid(true);
    } catch (e) {
      status.textContent = 'Fehler: ' + e.message;
      go.disabled = false; cancel.disabled = false;
    }
  });
  const raws = res.ok.filter((i) => i.raw).length;
  modal([
    h('h3', {}, `${res.ok.length} ${res.ok.length === 1 ? 'Original' : 'Originale'} löschen?`),
    h('p', {}, `${res.ok.length} ${res.ok.length === 1 ? 'Original' : 'Originale'}${raws ? ` (davon ${raws} RAW)` : ''}, zusammen ${fmtMB(bytes)} – jedes hat mindestens eine gespeicherte Version in Immich.`),
    h('ul', { class: 'hint' },
      h('li', {}, 'Die gespeicherten Versionen bleiben erhalten.'),
      h('li', {}, 'Die Darkroom-Einstellungen hängen am Original – danach ist kein Nachbearbeiten mit den alten Reglern mehr möglich.'),
      h('li', {}, 'Bis der Immich-Papierkorb geleert wird, lassen sich die Originale in Immich wiederherstellen.')),
    skipList, status,
    h('div', { class: 'actions' }, cancel, go),
  ]);
}
initPrint({ api, h, modal, toast, saveDraft: () => saveDraftNow(), thumb: (id) => thumbSrc(id, 'big') });
initManage({
  api, h, $, modal, toast, setFlags, items: () => S.lib.items, saveDraft: () => saveDraftNow(), reload: () => loadGrid(true),
  changed: () => { S.lib.stale = true; loadGrid(true); },
  openEdit: (id) => { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${id}`; },
});
if (S.lib.filters?.tag) loadTags().then(updateFilterUi);

// "Einstellungen übertragen": copy chosen setting groups to many photos
const SYNC_GROUPS = [
  ['wb', 'Weißabgleich', ['temp', 'tint']],
  ['tone', 'Tonwert (Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz)', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']],
  ['presence', 'Präsenz (Struktur, Klarheit, Dunst, Dynamik, Sättigung)', ['texture', 'clarity', 'dehaze', 'vibrance', 'saturation']],
  ['curve', 'Gradationskurve', ['curve']],
  ['hsl', 'HSL / Farbe', ['hsl']],
  ['grading', 'Color Grading', ['grading']],
  ['detail', 'Details (Schärfen, Rauschreduzierung)', ['sharpen', 'nr']],
  ['effects', 'Effekte (Vignette, Körnung)', ['vignette', 'grain']],
  ['lens', 'Objektivkorrekturen', ['lens']],
  ['lensBlur', 'Objektivunschärfe', ['lensBlur']],
  ['masks', 'Masken', ['masks']],
  ['spots', 'Reparieren (Bereichsreparatur)', ['spots']],
];
async function sourceRecipe(id) {
  let info = await api(`/api/asset/${id}`);
  if (info.redirect) info = await api(`/api/asset/${info.redirect}`);
  const r = info.draft || info.saved || info.preset;
  return r ? { recipe: mergeRecipe(r, E_mode(info)), name: info.asset.name } : { recipe: null, name: info.asset.name };
}
const FAKE_LABEL = { jpeg: 'JPEG', png: 'PNG', heic: 'HEIC', avif: 'AVIF', webp: 'WebP' };
function E_mode(info) { return info.asset.raw ? 'raw' : 'display'; }
async function openSync(ids) {
  if (!ids.length) return;
  const clip = S.clipboard || JSON.parse(localStorage.getItem('darkroom-clipboard') || 'null');
  const first = S.lib.items.find((a) => a.id === ids[0]);
  const srcs = [];
  if (clip) srcs.push({ key: 'clip', label: 'Kopierte Einstellungen', sub: 'aus „Einstellungen kopieren“ (Strg+Umschalt+C)', get: async () => clip });
  if (first && ids.length > 1) srcs.push({ key: 'first', label: `Erstes ausgewähltes Foto`, sub: first.name, get: async () => (await sourceRecipe(first.id)).recipe });
  if (S.recipe && S.info) srcs.push({ key: 'last', label: 'Zuletzt bearbeitetes Foto', sub: S.info.asset.name, get: async () => clone(S.recipe) });
  if (!srcs.length) { toast('Kopiere zuerst Einstellungen (Entwickeln → Kopieren) oder wähle mehrere Fotos – das erste dient dann als Vorlage.', { ms: 7000 }); return; }
  const radios = srcs.map((x, i) => h('input', { type: 'radio', name: 'sync-src', checked: i === 0 }));
  const checks = SYNC_GROUPS.map(([k]) => h('input', { type: 'checkbox', checked: k === 'masks' || k === 'spots' ? false : k !== 'wb' || ids.length > 0 }));
  const go = h('button', { class: 'primary' }, 'Übertragen');
  go.addEventListener('click', async () => {
    const src = srcs[radios.findIndex((r) => r.checked)];
    const keys = SYNC_GROUPS.filter((_, i) => checks[i].checked).flatMap((g) => g[2]);
    if (!keys.length) { toast('Keine Einstellungen gewählt.'); return; }
    go.disabled = true; go.textContent = 'Überträgt…';
    try {
      const rec = await src.get();
      if (!rec) throw new Error('Das Vorlagenfoto hat noch keine Bearbeitung.');
      const part = Object.fromEntries(keys.map((k) => [k, rec[k]]));
      const targets = src.key === 'first' ? ids.slice(1) : ids;
      const res = await api('/api/sync', { method: 'POST', json: { ids: targets, recipe: part, replace: false } });
      modal(null);
      markDrafts(targets, true);
      refreshDraftCount();
      if (targets.includes(S.id) || res.ids.includes(S.id)) S.reload = S.id;
      [...res.ids, ...targets].forEach((i) => pre.delete(i));
      toast(`Einstellungen auf ${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'} übertragen (als Entwurf). Mit „Speichern“ landen sie in Immich.`, { ms: 7000 });
    } catch (e) {
      toast('Übertragen fehlgeschlagen: ' + e.message, { error: true, ms: 8000 });
      go.disabled = false; go.textContent = 'Übertragen';
    }
  });
  modal([
    h('h3', {}, `Einstellungen übertragen (${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'})`),
    h('div', { class: 'settings' },
      h('h4', {}, 'Vorlage'),
      h('div', { class: 'save-mode' }, ...srcs.map((x, i) => h('label', { class: 'check' }, radios[i], h('span', {}, h('b', {}, x.label), h('br'), h('span', { class: 'muted' }, x.sub))))),
      h('h4', {}, 'Was übertragen?'),
      h('div', { class: 'sync-groups' }, ...SYNC_GROUPS.map(([, label], i) => h('label', { class: 'check' }, checks[i], h('span', {}, label)))),
      h('div', { class: 'hint' }, 'Zuschnitt und Drehung bleiben bei jedem Foto erhalten. Die Fotos bekommen die Einstellungen als Entwurf – gespeichert wird erst mit „Speichern“.')),
    h('div', { class: 'actions' }, h('button', { onclick: () => modal(null) }, 'Abbrechen'), go),
  ]);
}

// ---------------------------------------------------------------- auto for many photos
/** Runs the automatic (with an auto profile, AI masks included) on each photo in
 *  turn, on the server (see runBatchAuto). */
function batchAutoDialog(ids) {
  const want = allAutoProfiles().find((p) => p.id === settings.autoBatch) || activeAutoProfile(); // (settings: "Auto-Profil für mehrere Fotos")
  const profs = shownAutoProfiles(want.id);
  const sel = h('select', { id: 'bauto-profile' }, ...profs.map((p) => h('option', { value: p.id }, p.name || 'Standard')));
  sel.value = want.id;
  const nrHint = () => { const p = profs.find((x) => x.id === sel.value); const el = $('#bauto-nr-hint'); if (el) el.hidden = !p || !['detect', 'iso'].includes(p.nr); };
  sel.addEventListener('change', nrHint);
  setTimeout(nrHint);
  const save = h('input', { type: 'radio', name: 'bauto-out', id: 'bauto-save', checked: !!settings.autosave });
  const draft = h('input', { type: 'radio', name: 'bauto-out', id: 'bauto-draft', checked: !settings.autosave });
  const go = h('button', { class: 'primary', id: 'bauto-go', onclick: () => {
    modal(null);
    setSelecting(false);
    runBatchAuto(ids, profs.find((p) => p.id === sel.value) || want, save.checked);
  } }, 'Starten');
  modal([
    h('h3', {}, `Auto verbessern (${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'})`),
    h('div', { class: 'settings' },
      h('div', { class: 'field' }, h('span', {}, 'Auto-Profil'), sel),
      h('div', { class: 'save-mode' },
        h('label', { class: 'check' }, save, h('span', {}, h('b', {}, 'Gleich in Immich speichern'), h('br'), h('span', { class: 'muted' }, 'Im Hintergrund, ein Foto nach dem anderen.'))),
        h('label', { class: 'check' }, draft, h('span', {}, h('b', {}, 'Als Entwurf'), h('br'), h('span', { class: 'muted' }, 'Erst ansehen, dann gesammelt speichern („Entwürfe“).')))),
      h('div', { class: 'hint' }, 'Der Server stellt die Fotos nacheinander ein wie der Auto-Knopf – samt KI-Masken des Profils. Du kannst weiterarbeiten oder die App schließen; Fortschritt und Abbrechen gibt es in der Aufgabenliste oben. Bisherige Einstellungen eines Fotos werden dabei überschrieben (Zuschnitt, Masken von Hand und Reparaturen bleiben).'),
      h('div', { class: 'hint', id: 'bauto-nr-hint', hidden: true }, 'Dieses Profil KI-entrauscht verrauschte Fotos vorher: Es entsteht je ein neues DNG über dem Original, das die Automatik bekommt (das Original bleibt). Das dauert pro Foto länger, auf dem Prozessor einige Minuten.')),
    h('div', { class: 'actions' }, h('button', { onclick: () => modal(null) }, 'Abbrechen'), go),
  ]);
}
const until = async (fn, ms) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
  return true;
};
/** Auto for many photos runs on the server (app/auto.py: the same steps and numbers as the Auto
 *  button here); the app may be closed meanwhile. Progress, cancel and the photos it works on
 *  come with the task list (GET /api/tasks). */
async function runBatchAuto(ids, prof, save, quiet = false) {
  const names = Object.fromEntries(ids.map((id) => [id, S.lib.items.find((a) => a.id === id)?.name || '']));
  try {
    const job = await api('/api/auto/batch', { method: 'POST', json: { ids, names, profile: prof, save, size: previewSize(), format: settings.format, quality: settings.quality, stack: settings.stack } });
    if (!quiet) toast(`Auto verbessern: ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} – läuft auf dem Server, Fortschritt oben in den Aufgaben.`, { ms: 4000 });
    return job;
  } catch (e) { toast('Auto verbessern: ' + e.message, { error: true }); return null; }
}
/** a photo the server's automatic is working on right now */
const autoOn = (id) => tasks.server.some((t) => t.kind === 'auto' && t.state === 'running' && (t.assets || []).includes(id));

// ---------------------------------------------------------------- background saves
const jobs = {
  state: null, timer: null, seq: -1, announced: 0,
  sending: new Map(), // photo -> number of saves on their way to the server (not in state yet)
  pendingFor(id) { return this.sending.has(id) || (!!this.state && (this.state.running === id || this.state.queue.includes(id))); },
  /** mark at once, before the draft and the job reach the server: reopening the
   *  photo meanwhile must wait instead of loading the old draft */
  hold(ids) { ids.forEach((i) => this.sending.set(i, (this.sending.get(i) || 0) + 1)); },
  release(ids) { ids.forEach((i) => { const n = (this.sending.get(i) || 1) - 1; if (n > 0) this.sending.set(i, n); else this.sending.delete(i); }); },
  async add(ids, held = false) {
    try {
      this.state = await api('/api/batch', { method: 'POST', json: { ids, format: settings.format, quality: settings.quality, stack: settings.stack } });
      this.render(); this.poll();
    } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
    finally { if (held) this.release(ids); }
  },
  /** the queue as the server has it now (first time: older results are not announced) */
  async refresh() {
    try {
      const st = await api('/api/batch');
      const first = this.seq === -1 && !this.state;
      this.state = st;
      if (first) { this.seq = st.seq; this.announced = st.seq; }
      this.render();
      if (st.pending) this.poll();
    } catch { /* offline */ }
  },
  poll() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try { this.state = await api('/api/batch'); } catch { /* try again */ }
      this.render();
      if (this.state?.pending) this.poll();
    }, 1500);
  },
  async waitFor(id) {
    while (this.pendingFor(id)) {
      await new Promise((r) => setTimeout(r, 700));
      try { this.state = await api('/api/batch'); } catch { /* retry */ }
      this.render();
    }
  },
  render() {
    const st = this.state;
    if (!st) return;
    const total = st.pending + st.done + st.failed.length;
    renderTaskBadge();
    if (this.popOpen) this.renderPop();
    if (st.seq !== this.seq) {
      const n = this.seq < 0 ? 0 : st.seq > this.seq ? st.seq - this.seq : st.saved.length; // finished since last time (all: server restarted)
      this.seq = st.seq;
      markDrafts(st.saved, false);
      st.saved.forEach((i) => { pre.delete(i); if (i === S.id && S.view !== 'develop') S.reload = i; });
      S.lib.stale = true;
      if (n) refreshTiles(st.saved.slice(-n));
    }
    if (!st.pending && total && this.announced !== st.seq) {
      this.announced = st.seq;
      refreshDraftCount();
      if (S.lib.drafts && S.view === 'library') loadGrid(true);
      if (st.failed.length) toast(`${st.done} gespeichert, ${st.failed.length} fehlgeschlagen: ${st.failed.map((f) => `${f.name} (${f.error})`).join('; ')}`, { error: true, ms: 12000 });
      else toast(`${st.done} ${st.done === 1 ? 'Foto' : 'Fotos'} in Immich gespeichert.`);
    }
  },
};
/** small window under the queue indicator: what is being saved, what waits, what is done */
Object.assign(jobs, {
  popOpen: false,
  togglePop(on = !this.popOpen) {
    this.popOpen = on;
    $('#jobs-pop').classList.toggle('hidden', !on);
    if (on) {
      this.renderPop();
      const r = $('#jobs').getBoundingClientRect(), pop = $('#jobs-pop');
      pop.style.top = `${r.bottom + 6}px`;
      if (!S.mobile) pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth))}px`;
    }
  },
  renderPop() {
    const st = this.state || { queue: [], failed: [], saved: [], pending: 0, done: 0 }, pop = $('#jobs-pop');
    const nm = (id) => st.names?.[id] || S.lib.items.find((a) => a.id === id)?.name || 'Foto';
    const row = (id, cls, status, extra) => h('div', { class: `jp-row ${cls}`, 'data-id': id },
      h('img', { src: `/api/thumb/${id}`, alt: '', loading: 'lazy' }),
      h('span', { class: 'jp-txt' }, h('span', { class: 'jp-name' }, nm(id)), h('span', { class: 'jp-st' }, status)), extra || null);
    const rows = [];
    if (st.running) rows.push(row(st.running, 'run', 'Wird gespeichert …', h('span', { class: 'spinner' })));
    st.queue.forEach((id, i) => rows.push(row(id, 'wait', `Wartet (${i + 1}.)`,
      h('button', { class: 'icon-btn jp-x', title: 'Aus der Warteschlange nehmen (bleibt als Entwurf)', 'aria-label': 'Aus der Warteschlange nehmen', onclick: async (e) => {
        e.stopPropagation();
        try { this.state = await api(`/api/batch/${id}`, { method: 'DELETE' }); markDrafts([id], true); this.render(); } catch (err) { toast(err.message, { error: true }); }
      } }, '✕'))));
    st.failed.slice().reverse().forEach((f) => rows.push(row(f.id, 'fail', `Fehlgeschlagen: ${f.error}`)));
    st.saved.slice(-8).reverse().forEach((id) => rows.push(row(id, 'ok', 'Gespeichert ✓')));
    pop.innerHTML = '';
    const tl = tasks.list, run = tl.filter((t) => t.state === 'running').length, fin = tl.length - run;
    const head = run && st.pending ? `${run + 1} Aufgaben laufen` : run ? (run === 1 ? '1 Aufgabe läuft' : `${run} Aufgaben laufen`)
      : st.pending ? `Speichern: ${st.done + st.failed.length} von ${st.pending + st.done + st.failed.length} fertig` : 'Hintergrundaufgaben';
    pop.append(h('div', { class: 'jp-head' }, head,
      h('button', { class: 'icon-btn jp-close', 'aria-label': 'Schließen', onclick: () => this.togglePop(false) }, '✕')));
    const list = h('div', { class: 'jp-list' });
    if (tl.length) list.append(...tl.map(taskRow));
    if (rows.length) {
      if (tl.length) list.append(h('div', { class: 'jp-sec' }, 'Speichern in Immich'));
      if (st.pending && st.eta != null) list.append(h('div', { class: 'jp-saveeta' }, leftEl(st.eta)));
      list.append(...rows);
    }
    pop.append(tl.length || rows.length ? list : h('div', { class: 'hint jp-empty' }, 'Keine Hintergrundaufgaben.'));
    if (fin) pop.append(h('div', { class: 'jp-foot' }, h('button', { class: 'small', id: 'jp-clear', onclick: async () => {
      try { tasks.set((await api('/api/tasks/clear', { method: 'POST' })).tasks); } catch (e) { toast(e.message, { error: true }); }
    } }, 'Fertige ausblenden')));
  },
});
// ---------------------------------------------------------------- other background tasks (denoise, merge, export, scans, import …)
const TASK_ICON = { auto: 'A', denoise: '✦', hdr: '◐', pano: '▭', merge: '◐', export: '⇩', video: '▶', scan: '⌕', fix: '↻', import: '⇪' };
const tasks = {
  list: [], server: [], timer: null, seen: new Map(), // key -> state last time (for the "fertig" message)
  autoSeen: new Map(), // auto task -> drafts marked so far
  /** the server's tasks and the ones of this page (Auto for many photos) */
  render() {
    this.list = this.server;
    renderTaskBadge();
    if (jobs.popOpen) jobs.renderPop();
  },
  set(list) {
    for (const t of list) {
      const was = this.seen.get(t.key);
      if (was === 'running' && t.state !== 'running' && !$('#modal:not(.hidden)')) {
        notice(t.state === 'failed' ? `${t.label}: fehlgeschlagen – ${t.text}` : `${t.label}: fertig${t.text ? ' – ' + t.text : ''}`, { error: t.state === 'failed', ms: 6000 });
        if (t.open?.length) { S.lib.stale = true; refreshTiles(t.open); } // (e.g. denoised: on top of its stack now)
        albumsChanged();
      }
      this.seen.set(t.key, t.state);
      if (t.kind === 'auto') { // its drafts: marked in the library as they come; its saves: the queue
        const n = (t.drafts || []).length;
        if (n && n !== this.autoSeen.get(t.key)) { markDrafts(t.drafts, true); refreshDraftCount(); }
        this.autoSeen.set(t.key, n);
        const did = t.touched || [], k = `${t.key}:t`, had = this.autoSeen.get(k) ?? (was ? 0 : did.length);
        if (did.length > had) refreshTiles(did.slice(had));
        this.autoSeen.set(k, did.length);
        if (t.saving && (t.state === 'running' || was === 'running') && !jobs.state?.pending) jobs.refresh(); // its saves come into the queue
      }
    }
    this.server = list;
    this.render();
    nrDone(list);
    this.schedule();
  },
  async refresh() {
    try { this.set((await api('/api/tasks')).tasks); } catch { this.schedule(); }
  },
  /** quick while something runs, now and then otherwise (tasks started on another device) */
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), this.list.some((t) => t.state === 'running') ? 1500 : 20000);
  },
};
/** seconds left, roughly (it is an estimate) */
function leftText(s, step = false) {
  if (s == null) return '';
  const m = Math.round(s / 60), hr = Math.floor(m / 60), r = Math.round((m % 60) / 5) * 5;
  const t = s < 10 ? 'gleich fertig' : s < 50 ? 'noch unter 1 Min.' : m < 60 ? `noch ca. ${Math.max(1, m > 20 ? Math.round(m / 5) * 5 : m)} Min.`
    : `noch ca. ${r === 60 ? hr + 1 : hr} Std.${r && r < 60 ? ` ${r} Min.` : ''}`;
  return step ? `dieser Schritt: ${t}` : t;
}
const leftEl = (s, step) => (s == null ? null : h('span', { class: 'jp-eta', title: step ? 'Geschätzt, nur für diesen Schritt' : `Geschätzt: fertig gegen ${new Date(Date.now() + s * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` }, leftText(s, step)));
/** percent of a task; with many photos one decimal, so that it moves during a single photo too */
const taskPct = (t) => (t.progress == null ? null : t.photos >= 30 ? Math.floor(t.progress * 1000) / 10 : Math.round(t.progress * 100));
const pctText = (t) => `${taskPct(t).toLocaleString('de-DE', { minimumFractionDigits: t.photos >= 30 ? 1 : 0 })} %`;
function taskRow(t) {
  const pct = taskPct(t);
  const acts = [];
  if (t.state === 'done' && t.open?.length) acts.push(h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); jobs.togglePop(false); S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${t.open[0]}`; } }, t.open.length > 1 ? `Öffnen (${t.open.length})` : 'Öffnen'));
  if (t.state === 'done' && t.file) acts.push(h('a', { class: 'button small', href: t.file, download: t.name || '' }, 'Herunterladen'));
  if (t.cancel && t.state === 'running') acts.push(h('button', { class: 'small jp-cancel', onclick: async (e) => {
    e.stopPropagation(); e.currentTarget.disabled = true;
    try { await api(t.cancel, { method: 'POST' }); } catch (err) { toast(err.message, { error: true }); }
    tasks.refresh();
  } }, 'Abbrechen'));
  if (t.tool) acts.push(h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); jobs.togglePop(false); location.hash = `#/tools/${t.tool}`; } }, 'Anzeigen'));
  const status = t.state === 'running' ? (t.queued ? 'Wartet …' : t.text || 'Läuft …') : t.state === 'failed' ? `Fehlgeschlagen${t.text ? ': ' + t.text : ''}` : `Fertig${t.text ? ' · ' + t.text : ''}`;
  return h('div', { class: `jp-row jp-task ${t.state === 'running' ? 'run' : t.state === 'failed' ? 'fail' : 'ok'}`, 'data-key': t.key },
    t.state === 'done' && t.open?.length ? h('img', { src: `/api/thumb/${t.open[0]}`, alt: '', loading: 'lazy' })
      : h('span', { class: 'jp-ico', 'aria-hidden': 'true' }, TASK_ICON[t.kind] || '•'),
    h('span', { class: 'jp-txt' }, h('span', { class: 'jp-name' }, t.label + (t.state === 'running' && pct != null ? ` · ${pctText(t)}` : '')),
      h('span', { class: 'jp-st', title: status }, status),
      t.state === 'running' ? leftEl(t.eta, t.etaStep) : null,
      t.state === 'running' ? h('span', { class: 'jp-bar' + (pct == null ? ' indet' : '') }, h('i', { style: `width:${pct ?? 30}%` })) : null),
    acts.length ? h('span', { class: 'jp-acts' }, ...acts) : null,
    t.state === 'running' ? h('span', { class: 'spinner' }) : null);
}
/** the indicator in the top bar: saving and every other task; stays (quietly) while finished ones are listed */
function renderTaskBadge() {
  syncSavingCells();
  const el = $('#jobs'), st = jobs.state, tl = tasks.list;
  const saving = st?.pending || 0, run = tl.filter((t) => t.state === 'running'), failed = tl.some((t) => t.state === 'failed');
  const n = run.length + (saving ? 1 : 0);
  el.classList.toggle('hidden', !n && !tl.length);
  el.classList.toggle('idle', !n);
  el.classList.toggle('has-fail', !n && failed);
  let txt;
  if (!n) txt = failed ? '! Aufgaben' : '✓ Aufgaben';
  else if (n > 1) txt = `${n} Aufgaben`;
  else if (saving) txt = `${S.mobile ? '' : 'Speichert '}${st.done + st.failed.length + 1}/${st.pending + st.done + st.failed.length}`;
  else {
    const t = run[0], pct = t.progress != null ? ` ${pctText(t)}` : '';
    txt = S.mobile ? (pct.trim() || TASK_ICON[t.kind] || '…') : `${t.label}${pct}${t.eta != null && !t.etaStep ? ' · ' + leftText(t.eta) : ''}`;
  }
  el.replaceChildren(...(n ? [h('span', { class: 'spinner' })] : []), h('span', { class: 'jobs-txt' }, txt));
  const eta = n === 1 ? leftText(saving ? st.eta : run[0].eta, !saving && run[0].etaStep) : '';
  el.title = n ? `Läuft im Hintergrund${eta ? ` (${eta})` : ''} – antippen für die Aufgabenliste` : 'Hintergrundaufgaben: fertig – antippen für die Liste';
  el.setAttribute('aria-label', el.title);
}
window.__darkroomTasks = tasks; // (tests)

// ---------------------------------------------------------------- the edited look while saving (see savingLook)
function lookSaving(id) {
  const e = savingLook.get(id);
  return !!e && (savingNow.has(e.orig) || jobs.pendingFor(e.orig));
}
const lookBadge = () => h('span', { class: 'saving-badge', title: 'Wird in Immich gespeichert – gezeigt wird schon die bearbeitete Fassung' }, h('span', { class: 'spinner' }), 'Speichert…');
function dropLook(id) {
  const e = savingLook.get(id);
  savingLook.delete(id);
  if (e && ![...savingLook.values()].some((x) => x.url === e.url)) URL.revokeObjectURL(e.url);
}
/** the photo as it is in the editor now, small */
function lookCanvas() {
  const { data, w, h: hh } = R.readSmall(S.recipe, S.mode, 1600);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = hh;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(w, hh), row = w * 4;
  for (let y = 0; y < hh; y++) img.data.set(data.subarray((hh - 1 - y) * row, (hh - y) * row), y * row); // (read back bottom-up)
  ctx.putImageData(img, 0, 0);
  return cv;
}
/** the photo as it is in the editor now (small), for its tile and the viewer while it is saved */
function captureLook(ids, orig) {
  if (!R || !S.recipe || !S.px) return;
  let cv;
  try { cv = lookCanvas(); } catch { return; }
  cv.toBlob((b) => {
    if (!b) return;
    const url = URL.createObjectURL(b);
    for (const id of new Set(ids.filter(Boolean))) {
      dropLook(id);
      savingLook.set(id, { url, orig });
      showLook(id);
    }
    syncSavingCells();
  }, 'image/jpeg', 0.88);
}
/** a tile or the viewer already showing this photo: the edited picture now */
function showLook(id) {
  const url = lookUrl(id);
  if (!url) return;
  $$(`#grid .cell[data-id="${id}"]`).forEach((c) => {
    const img = c.querySelector('img');
    if (img) img.src = url;
    if (!c.querySelector('.saving-badge')) c.append(lookBadge());
  });
  const vImgEl = $('#v-img');
  if (vImgEl && vImgEl.dataset.id === id) vImgEl.src = url;
}
/** photos a task works on: id -> { run, text } (saving, Auto for many photos, denoise, HDR …) */
const TASK_SHORT = { auto: 'Auto', denoise: 'Entrauschen', hdr: 'HDR', pano: 'Panorama', merge: 'Zusammenfügen', video: 'Video' };
function taskOn() {
  const m = new Map();
  for (const t of tasks.server) {
    if (t.state !== 'running') continue;
    for (const id of t.waiting || []) m.set(id, { run: false, text: TASK_SHORT[t.kind] || t.label });
    for (const id of t.assets || []) m.set(id, { run: !t.queued, text: TASK_SHORT[t.kind] || t.label });
  }
  const st = jobs.state;
  if (st) {
    for (const id of st.queue || []) if (!m.has(id)) m.set(id, { run: false, text: 'Speichern' });
    if (st.running) m.set(st.running, { run: true, text: 'Speichert' });
  }
  return m;
}
const taskBadge = (t) => h('span', { class: 'task-badge' + (t.run ? '' : ' wait'), 'data-k': (t.run ? 'r:' : 'w:') + t.text, title: t.run ? `${t.text}: läuft gerade` : `${t.text}: wartet` },
  t.run ? h('span', { class: 'spinner' }) : h('span', { class: 'tb-wait', 'aria-hidden': 'true' }, '⏳'), t.run ? `${t.text} …` : `${t.text} · wartet`);
function syncTaskCells() {
  const m = (S.taskOn = taskOn());
  $$('#grid .cell[data-id]').forEach((c) => {
    const id = c.dataset.id, t = lookSaving(id) ? null : m.get(id); // (a tile being saved has its own note)
    const b = c.querySelector('.task-badge');
    if (!t) { b?.remove(); c.classList.remove('tasking'); return; }
    c.classList.add('tasking');
    if (b && b.dataset.k === (t.run ? 'r:' : 'w:') + t.text) return;
    b?.remove();
    c.append(taskBadge(t));
  });
}
function syncSavingCells() {
  syncTaskCells();
  if (!savingLook.size) return;
  $$('#grid .cell[data-id]').forEach((c) => { if (savingLook.has(c.dataset.id)) c.classList.toggle('saving', lookSaving(c.dataset.id)); });
}
window.__darkroomLooks = savingLook; // (tests)
tasks.refresh();
window.__darkroomJobs = jobs; // (tests)
$('#jobs').addEventListener('click', (e) => { e.stopPropagation(); jobs.togglePop(); });
$('#jobs-pop').addEventListener('click', (e) => {
  const r = e.target.closest('.jp-row');
  if (!r || !r.dataset.id || e.target.closest('button, a')) return;
  jobs.togglePop(false);
  S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${r.dataset.id}`;
});
document.addEventListener('pointerdown', (e) => { if (jobs.popOpen && !e.target.closest('#jobs-pop, #jobs')) jobs.togglePop(false); });
jobs.refresh();

new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) moreRows(); }, { root: $('#grid-wrap'), rootMargin: '600px' })
  .observe($('#grid-more'));

// ====================================================================== develop: open
async function openAsset(id) {
  if (S.id && S.id !== id) leaveAsset();
  S.reload = null;
  S.id = id;
  S.px = null;
  S.tool = null; S.before = false; S.zoom = 'fit'; S.center = [0.5, 0.5];
  if (S.mcat === 'crop') setCat(S.prevCat || 'light');
  updateToolButtons();
  $('#tile').classList.add('hidden');
  stageMsg('<span class="spinner"></span>Foto wird geladen…');
  const ctx = (S.openToken = Symbol());
  quickBadge(false);
  if (!S.peeking && !pre.has(id)) showInstant(id);
  else if (S.peeking && peekCur.dataset.id !== id) showInstant(id);
  try {
    if (autoOn(id)) {
      stageMsg('<span class="spinner"></span>Wird gerade automatisch verbessert…');
      await until(() => !autoOn(id), 300000);
      if (ctx !== S.openToken) return;
    }
    if (jobs.pendingFor(id)) {
      stageMsg('<span class="spinner"></span>Wird gerade im Hintergrund gespeichert…');
      await jobs.waitFor(id);
      if (ctx !== S.openToken) return;
      pre.delete(id);
    }
    const ready = takePrefetched(id);
    let info = (ready && await ready.info) || await api(`/api/asset/${id}`);
    if (info.asset?.video) { replaceHash(`#/video/${id}`); return; }
    if (info.redirect) {
      toast('Das ist eine gespeicherte Bearbeitung – das Original wird mit dieser Version geöffnet.');
      S.pendingVersion = info.version;
      S.openedVia = id;
      replaceHash(`#/edit/${info.redirect}`);
      return;
    }
    if (ctx !== S.openToken) return;
    S.info = info;
    $('#file-name').textContent = info.asset.name;
    renderRating();
    const ex = info.exif || {};
    $('#exif').innerHTML = '';
    $('#exif').append(
      h('span', {}, [ex.make, ex.model].filter(Boolean).join(' ')),
      h('span', {}, [ex.focalLength ? `${Math.round(ex.focalLength)} mm` : '', ex.fNumber ? `f/${ex.fNumber}` : '', ex.exposureTime ? `${ex.exposureTime}s` : '', ex.iso ? `ISO ${ex.iso}` : ''].filter(Boolean).join(' · ')),
    );
    if (info.preset && !(info.versions || []).length) {
      $('#exif').append(h('span', { class: 'fake-raw preset-badge', title: `Startet mit den Einstellungen aus ${info.presetFrom || `der ${presetLabel()}-Datei`}${info.presetNotes?.length ? ` (${info.presetNotes.join(', ')})` : ''}. Erst Änderungen werden ein Entwurf.` }, `${presetLabel()}-Voreinstellungen`));
    }
    if (info.asset.fake) {
      const ext = (info.asset.name || '').split('.').pop().toUpperCase();
      $('#exif').append(h('span', { class: 'fake-raw', title: `Die Datei heißt .${ext}, enthält aber ein ${FAKE_LABEL[info.asset.fake] || info.asset.fake} (z. B. aus iCloud). Sie wird wie ein ${FAKE_LABEL[info.asset.fake] || info.asset.fake} bearbeitet. Korrigieren: Werkzeuge → Falsche RAWs.` },
        `${FAKE_LABEL[info.asset.fake] || info.asset.fake}, kein RAW`));
    }
    stageMsg(`<span class="spinner"></span>${info.asset.raw ? 'RAW wird entwickelt…' : 'Bild wird geladen…'}`);
    const fetchProxy = async () => {
      const r = await authFetch(proxyUrl(id));
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
      return r.arrayBuffer();
    };
    let buf = ready && (settings.source !== 'immich' || ready.bufDone) ? await ready.buf : null;
    let px = null;
    if (!buf && settings.source === 'immich') {
      // Immich's preview: editable at once; the server loads the original for zooming
      try {
        // (Immich's picture: never the edited look of a save on its way)
        px = buildQuickProxy(await loadImage(lookUrl(id) ? `/api/thumb/${id}?size=preview` : peekSrc(id), lookUrl(id) ? null : peekCache.get(id)), info.asset.raw, [info.asset.w, info.asset.h]);
      } catch (e) { px = null; }
      if (ctx !== S.openToken) return;
      if (px) {
        authFetch(`/api/prefetch/${id}?full=1`, { method: 'POST' }).catch(() => {});
        if (info.asset.raw) { // the real development replaces it when it is ready
          const wait = (ready && ready.buf) || fetchProxy();
          quickBadge(true);
          Promise.resolve(wait).then((b) => { if (b && ctx === S.openToken) swapProxy(parseProxy(b)); })
            .catch(() => {}).finally(() => { if (ctx === S.openToken) quickBadge(false); });
        }
      }
    }
    if (!px) {
      if (!buf) buf = await fetchProxy();
      if (ctx !== S.openToken) return;
      px = parseProxy(buf);
    }
    S.px = px; S.pxBase = px; S.pxErase = null; S.eraseShown = new Set(); S.eraseBusy = null; S.mode = px.mode;
    S.pxId = id; // (which photo the canvas holds)
    R.setProxy(px);
    S.eraseWant = ''; S.eraseSeq = (S.eraseSeq || 0) + 1; clearTimeout(S.eraseTimer);
    S.ai = {}; R.setAi(null); aiBadge();
    R.setLens(null); S.lens = null;
    R.setDepth(null); S.depth = null; S.depthId = null; S.depthErr = null; S.showDepth = false; S.depthReveal = null;
    local.reset();
    let recipe = null, note = '';
    const vs = info.versions || [];
    const wanted = vs.find((v) => v.editId === S.pendingVersion);
    S.pendingVersion = null;
    S.target = info.editId; // the saved version this editor session updates (null = new version)
    if (info.note) note = info.note;
    if (info.draft) {
      recipe = info.draft;
      S.target = vs.some((v) => v.editId === info.draftEditId) ? info.draftEditId : null;
      note = 'Ungespeicherte Änderungen wiederhergestellt.';
    } else if (wanted) { recipe = wanted.recipe; S.target = wanted.editId; note = `${wanted.name} geladen.`; }
    else if (info.saved) { recipe = info.saved; note = vs.length > 1 ? `${targetVersion()?.name || 'Bearbeitung'} geladen (${vs.length} Versionen).` : 'Gespeicherte Bearbeitung geladen.'; }
    else if (info.preset) { // start settings from an XMP sidecar: a starting point, no draft until changed
      recipe = info.preset;
      note = `Voreinstellungen aus ${info.presetFrom || presetLabel()} übernommen${info.presetNotes?.length ? `: ${info.presetNotes.join(', ')}` : ''}. „Zurücksetzen“ stellt den Standard her.`;
    }
    S.recipe = mergeRecipe(recipe, S.mode);
    if (info.draft) {
      const key = JSON.stringify(S.recipe);
      const same = vs.find((v) => v.editId === S.target && JSON.stringify(mergeRecipe(v.recipe, S.mode)) === key)
        || (!S.target && [...vs].reverse().find((v) => JSON.stringify(mergeRecipe(v.recipe, S.mode)) === key));
      if (same) { // e.g. reopened while the draft was being saved: nothing unsaved
        S.target = same.editId; info.draft = null; recipe = same.recipe;
        note = `${same.name} geladen.`;
        api(`/api/draft/${id}`, { method: 'PUT', json: { recipe: null } }).then(() => markDrafts([id], false)).catch(() => {});
      }
    }
    S.history = []; S.hIndex = -1;
    rememberCrop();
    pushHistory(recipe ? (info.draft ? 'Entwurf' : targetVersion()?.name || (info.saved ? 'Gespeicherte Bearbeitung' : `${presetLabel()}-Voreinstellungen`)) : 'Geöffnet');
    renderVersions();
    refreshControls();
    updateSaveInfo();
    renderLocation();
    renderAlbums();
    renderKeywords($('#kw-body'), S.id, S.info);
    local.renderMasks(); local.renderSpots();
    loadLens();
    stageMsg(null);
    layout(); draw();
    if (!recipe && info.merged?.options?.autoTone) autoTone(); // the merge option "automatic tones"
    prefetchScene(id);
    filmstrip.render();
    endPeek();
    if (note) toast(note);
    if (nrNext?.id === id) nrOpened(ctx);
    setTimeout(() => { if (S.id === id) { prefetchNext(); preloadPeeks(); } }, 500);
  } catch (e) {
    endPeek();
    stageMsg('Fehler: ' + e.message);
  }
}

/** the editable preview from Immich's preview -> the real one (RAW development) */
function swapProxy(px) {
  S.pxBase = px; // (a patched proxy already comes from the real development)
  S.px = px;
  R.setProxy(px);
  if (S.lens) { S.lensKey = null; loadLens(); }
  refreshControls();
  layout(); draw();
}
function quickBadge(on) {
  const b = $('#quick-badge');
  b.classList.toggle('hidden', !on);
}

function targetVersion() { return S.info?.versions?.find((v) => v.editId === S.target) || null; }
function nextVersionNo() { return Math.max(0, ...(S.info?.versions || []).map((v) => v.n || 1)) + 1; }
const fmtDate = (d) => new Date(d).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------- prefetch the next photo
const pre = new Map(); // asset id -> { t, info: Promise, buf: Promise<ArrayBuffer|null> }
function previewSize() { return settings.preview === 'auto' ? (S.mobile ? 1280 : 2048) : +settings.preview; }
function proxyUrl(id) { return `/api/proxy/${id}?size=${previewSize()}`; }
function prefetchMode() { return settings.prefetch === 'auto' ? (S.mobile ? 'server' : 'full') : settings.prefetch; }
function takePrefetched(id) {
  const e = pre.get(id);
  pre.delete(id);
  return e && Date.now() - e.t < 3 * 60 * 1000 ? e : null;
}
function prefetchAsset(id, follow = true) {
  if (pre.has(id) || id === S.id) return;
  const e = { t: Date.now() };
  pre.set(id, e);
  e.info = api(`/api/asset/${id}`).catch(() => null);
  e.buf = e.info.then(async (inf) => {
    if (!inf) return null;
    if (inf.redirect) { pre.delete(id); if (follow) prefetchAsset(inf.redirect, false); return null; }
    const r = await authFetch(proxyUrl(id));
    return r.ok ? r.arrayBuffer() : null;
  }).catch(() => null);
  e.buf.then((b) => { e.bufDone = !!b; });
  while (pre.size > 3) pre.delete(pre.keys().next().value);
}
function prefetchNext() {
  const mode = prefetchMode();
  if (mode === 'off' || S.view !== 'develop') return;
  const items = S.lib.items;
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  const next = i >= 0 ? items[i + (S.navDir || 1)] : null;
  if (!next) return;
  prefetchScene(next.id);
  if (mode === 'server') {
    authFetch(`/api/prefetch/${next.id}?size=${previewSize()}`, { method: 'POST' }).catch(() => {});
  } else prefetchAsset(next.id);
}

function updateSaveInfo() {
  const v = targetVersion();
  $('#save-info').innerHTML = v
    ? `Du bearbeitest <b>${v.name}</b> (gespeichert ${fmtDate(v.savedAt)}).<br>Das Original bleibt unverändert, die Versionen liegen im Stapel darüber.`
    : S.info?.versions?.length
      ? `Neue Version – wird als Version ${nextVersionNo()} gespeichert. Das Original bleibt unverändert.`
      : 'Noch nicht gespeichert. Das Original bleibt immer unverändert.';
  updateSaveButton();
  renderPhotoInfo();
  const name = S.info?.asset?.name || '';
  $('#file-name').textContent = v && S.info.versions.length > 1 ? `${name} · ${v.name}` : name;
}

/** list of saved versions ("duplicates") of the open original */
/** edit a saved version (v) or start again from the unedited original (v = null); undoable */
function switchTarget(v, label) {
  S.target = v ? v.editId : null;
  S.recipe = v ? mergeRecipe(v.recipe, S.mode) : defaultRecipe(S.mode);
  if (S.tool === 'crop') setTool(null);
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  pushHistory(label || (v ? `${v.name} geladen` : 'Neue Version'));
  refreshControls(); layout(); draw(); renderVersions(); saveDraftSoon(); updateDiscard();
}
function renderVersions() {
  const ul = $('#versions');
  ul.innerHTML = '';
  const vs = S.info?.versions || [];
  $('#versions-panel').classList.toggle('hidden', !vs.length);
  const dirty = () => {
    const base = targetVersion()?.recipe;
    return JSON.stringify(S.recipe) !== JSON.stringify(base ? mergeRecipe(base, S.mode) : defaultRecipe(S.mode));
  };
  const pick = (v) => {
    if ((v?.editId ?? null) === S.target) return;
    if (dirty() && !confirm('Ungespeicherte Änderungen verwerfen?\n(Sie bleiben im Verlauf, bis du ein anderes Foto öffnest.)')) return;
    switchTarget(v);
  };
  for (const v of [...vs].reverse()) {
    const li = h('li', { class: v.editId === S.target ? 'current' : '', title: 'Diese Version bearbeiten' },
      h('span', {}, v.name, h('span', { class: 'muted' }, ` · ${fmtDate(v.savedAt)}${v.stacked === false ? ' · eigenständig' : ''}`)),
      h('span', { class: 'v-acts' },
        S.status?.publicUrl ? h('a', { class: 'x', href: `${S.status.publicUrl}/photos/${v.editId}`, target: '_blank', rel: 'noopener', title: 'In Immich öffnen', onclick: (e) => e.stopPropagation() }, '↗') : null,
        h('button', { class: 'v-del', title: `${v.name} löschen`, 'aria-label': `${v.name} löschen`, onclick: (e) => { e.stopPropagation(); deleteVersion(v); } }, '🗑')));
    li.addEventListener('click', () => pick(v));
    ul.append(li);
  }
  const fresh = h('li', { class: S.target ? '' : 'current', title: 'Mit den Standardwerten neu beginnen und als weitere Version speichern' }, h('span', {}, '＋ Neue Version vom Original'));
  fresh.addEventListener('click', () => pick(null));
  ul.append(fresh);
  updateSaveInfo();
  updateDiscard();
}

// ====================================================================== viewer
// Library -> look at the photo (Immich's preview, zoom loads the full size) ->
// "Bearbeiten" opens the editor. Arrow keys / swipe go through the list.
// vUnder: the preview exactly below the full size. Phones cut very large pictures into pieces, and when
// zoomed the black stage showed through between them as fine lines; now the same colours do.
const vUnder = $('#v-under');
const vImg = $('#v-img'), vPeek = $('#v-peek'), vStage = $('#v-stage');
const V = { z: 1, x: 0, y: 0, base: [0, 0], nat: [0, 0], ptrs: new Map(), g: null, lastTap: null };
function vItems() { return S.lib.items; }
function vNeighbourItem(dir) {
  const items = vItems();
  let i = items.findIndex((a) => a.id === S.vid);
  if (i < 0 && S.vAnchor) i = items.findIndex((a) => a.id === S.vAnchor); // a version picked in the viewer: its place in the list
  return i >= 0 ? items[i + dir] || null : null;
}
function openViewer(id) {
  const same = S.vid === id;
  S.vid = id;
  if (vItems().some((a) => a.id === id)) S.vAnchor = id;
  const it = vItems().find((a) => a.id === id);
  if (!same) {
    S.vAsset = it ? { ...it } : null;
    S.vInfo = null;
    vMediaStop();
    vReset();
    vImg.dataset.full = '';
    if (vImg.dataset.id !== id) {
      vImg.classList.add('loading');
      vImg.dataset.id = id;
      vImg.src = peekSrc(id);
    }
    $('#v-msg').classList.add('hidden');
  }
  renderViewerBar(); renderViewerInfo(); vMedia();
  api(`/api/exif/${id}`).then((r) => {
    if (S.vid !== id) return;
    S.vInfo = r; S.vAsset = { ...(S.vAsset || {}), ...r.asset };
    renderViewerBar(); renderViewerInfo(); vMedia();
  }).catch(() => {});
  // neighbours: previews ready for swiping
  for (const d of [1, -1]) {
    const n = vNeighbourItem(d);
    if (n && !peekCache.has(n.id)) { const im = new Image(); im.src = peekSrc(n.id); peekCache.set(n.id, im); }
  }
  while (peekCache.size > 8) peekCache.delete(peekCache.keys().next().value);
  // looked at for a moment: get it ready for editing in the background
  clearTimeout(S.vPre);
  S.vPre = setTimeout(() => {
    if (S.vid !== id || S.view !== 'viewer' || settings.prefetch === 'off' || S.vAsset?.video) return;
    const q = settings.source === 'immich' ? 'full=1' : `size=${previewSize()}`;
    authFetch(`/api/prefetch/${id}?${q}`, { method: 'POST' }).catch(() => {});
  }, 1500);
}
vImg.addEventListener('load', () => {
  vImg.classList.remove('loading');
  if (vImg.dataset.full) return; // the full size has the same shape
  V.nat = [vImg.naturalWidth, vImg.naturalHeight];
  vLayout();
});
vImg.addEventListener('error', () => {
  if (vImg.dataset.full) return;
  vImg.classList.remove('loading');
  const m = $('#v-msg'), id = S.vid, src = vImg.getAttribute('src');
  m.textContent = 'Noch keine Vorschau. Nach einem Import erstellt Immich sie erst – sie erscheint hier von selbst.'; m.classList.remove('hidden');
  peekCache.delete(id);
  const again = () => {
    if (S.vid !== id || S.view !== 'viewer' || vImg.getAttribute('src') !== src) return;
    const im = new Image();
    im.onload = () => {
      if (S.vid !== id || vImg.getAttribute('src') !== src) return;
      m.classList.add('hidden');
      vImg.removeAttribute('src'); // the same address again
      vImg.src = src;
    };
    im.onerror = () => setTimeout(again, 4000);
    im.src = src;
  };
  setTimeout(again, 3000);
});
function renderViewerBar() {
  const a = S.vAsset;
  $('#v-name').textContent = a?.name || '';
  const el = $('#v-rating');
  el.replaceChildren();
  let i = vItems().findIndex((x) => x.id === S.vid);
  if (i < 0 && S.vAnchor) i = vItems().findIndex((x) => x.id === S.vAnchor);
  $('#v-prev').disabled = i <= 0;
  $('#v-next').disabled = i < 0 || i >= vItems().length - 1;
  renderViewerVersions();
  filmstrip.render();
  const dr = S.vInfo?.darkroom;
  const badge = $('#v-badge');
  badge.textContent = dr?.edit ? `✎ Bearbeitung${dr.version ? ` · Version ${dr.version}` : ''}` : dr?.versions ? `${dr.versions} ${dr.versions === 1 ? 'Version' : 'Versionen'} gespeichert` : '';
  badge.classList.toggle('hidden', !badge.textContent || !!settings.photoInfo);
  if (!a) return;
  $('#v-rate').classList.toggle('active', a.rating > 0 || !!a.favorite);
  for (let n = 1; n <= 5; n++) {
    el.append(h('button', { class: 'star' + (a.rating >= n ? ' on' : ''), title: `${n} ${n === 1 ? 'Stern' : 'Sterne'} (${n})`,
      onclick: () => setFlags([S.vid], { rating: a.rating === n ? null : n }) }, '★'));
  }
  el.append(
    h('button', { class: 'flag fav' + (a.favorite ? ' on' : ''), title: 'Favorit (P)', onclick: () => setFlags([S.vid], { favorite: !a.favorite }) }, '♥'),
    h('button', { class: 'flag rej' + (a.rating === -1 ? ' on' : ''), title: 'Ablehnen (X)', onclick: () => setFlags([S.vid], { rating: a.rating === -1 ? null : -1 }) }, '✕'));
}
// centre an item in a horizontal strip: scrolls only the strip (scrollIntoView would also
// scroll the stages around it, shifting the whole viewer on a phone)
function centerIn(strip, el, behavior = 'auto') {
  if (!strip || !el) return;
  const sr = strip.getBoundingClientRect(), er = el.getBoundingClientRect();
  strip.scrollTo({ left: strip.scrollLeft + (er.left - sr.left) - (sr.width - er.width) / 2, behavior });
}
// ---- version picker: the original and its saved versions as thumbnails (collapsible)
function renderViewerVersions() {
  const box = $('#v-vers');
  const famOf = (f) => (f ? [f.original, ...f.versions.map((v) => v.editId), ...(f.others || []).map((o) => o.id)] : []);
  let fam = S.vid && S.vInfo && S.vInfo.asset?.id === S.vid ? S.vInfo.family : null;
  if (fam) S.vFam = fam;
  // picked another photo of the stack: the picker stays (same family) while its details load
  else if (S.vid && !S.vInfo && famOf(S.vFam).includes(S.vid)) fam = S.vFam;
  const on = !!fam && !S.vAsset?.video;
  box.classList.toggle('hidden', !on);
  if (!on) return;
  const open = settings.viewerVersions !== false;
  box.classList.toggle('collapsed', !open);
  $('#v-vers-head').setAttribute('aria-expanded', String(open));
  const n = fam.versions.length;
  const others = fam.others || [];
  const cur = fam.versions.find((v) => v.editId === S.vid);
  const curOther = others.find((o) => o.id === S.vid);
  const origLabel = fam.originalKind || fam.originalLabel || 'Original';
  const count = others.length ? `${1 + n + others.length} im Stapel` : `${n} ${n === 1 ? 'Version' : 'Versionen'}`;
  $('#v-vers-title').textContent = open ? count : `${cur ? cur.name : curOther ? curOther.label : origLabel} · ${count}`;
  $('#v-vers-head').title = open ? 'Einklappen' : (others.length ? 'Fotos im Stapel zeigen' : 'Versionen zeigen');
  const strip = $('#v-vers-strip');
  const key = JSON.stringify([fam, S.vid, open]);
  if (strip.dataset.key === key) return;
  strip.dataset.key = key;
  strip.replaceChildren();
  if (!open) return;
  const item = (id, label, sub, v, del, onDel) => {
    const b = h('button', { class: 'vv-item' + (id === S.vid ? ' current' : ''), 'data-id': id, title: `${label} ansehen`, 'aria-current': id === S.vid ? 'true' : null,
      onclick: () => { if (id !== S.vid) replaceHash(`#/view/${id}`); } },
    h('img', { src: `/api/thumb/${id}`, alt: '', loading: 'lazy', draggable: 'false' }),
    h('span', { class: 'vv-label' }, label, sub ? h('small', {}, sub) : null));
    const wrap = h('div', { class: 'vv-cell' }, b);
    const name = v ? v.name : label;
    if (v || del) wrap.append(h('button', { class: 'vv-del', title: `${name} löschen`, 'aria-label': `${name} löschen`, onclick: (e) => { e.stopPropagation(); if (onDel) onDel(); else if (v) viewerDeleteVersion(fam, v); else viewerDeleteMember(fam, id, label); } }, '🗑'));
    return wrap;
  };
  const topMark = (id) => (fam.top === id ? ' · oben' : '');
  const origDel = others.length > 0 && (fam.originalDel !== undefined ? !!fam.originalDel : !n);
  // a denoised DNG with versions on it: goes with them
  const origDelWith = fam.originalDel === 'withVersions' && n ? () => viewerDeleteMember(fam, fam.original, origLabel, n) : null;
  strip.append(item(fam.original, origLabel, fam.originalKind ? `${fam.originalExt || ''}${fam.originalFrom ? ` aus ${fam.originalFrom}` : ''}${others.length ? topMark(fam.original) : ''}` : !others.length ? '' : fam.originalLabel ? (fam.top === fam.original ? 'oben im Stapel' : '') : `${fam.originalExt || ''}${topMark(fam.original)}`, null, origDel, origDelWith));
  for (const v of fam.versions) strip.append(item(v.editId, v.name, (v.savedAt ? new Date(v.savedAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) : '') + (others.length ? topMark(v.editId) : ''), v));
  for (const o of others) {
    // a version of another photo of the stack (e.g. an older edit of the camera RAW): deleted as a version
    const ov = o.source ? { editId: o.id, name: o.of ? `${o.label} von ${o.of}` : o.label } : null;
    const onDel = ov ? () => viewerDeleteVersion({ original: o.source, versions: [], others: [], foreign: true }, ov)
      : o.del === 'withVersions' && o.versions ? () => viewerDeleteMember(fam, o.id, o.label, o.versions) : null;
    const el = item(o.id, o.label, [o.of ? `von ${o.of}` : '', o.from ? `aus ${o.from}` : '', o.top ? (o.of ? 'oben' : 'oben im Stapel') : ''].filter(Boolean).join(' · '), null, o.source ? true : o.del !== undefined ? !!o.del : !o.versions, onDel); // (versions build on it: those go first)
    el.querySelector('.vv-item').title = `${o.name || o.label} ansehen`;
    strip.append(el);
  }
  // compare: every photo of the stack and its versions side by side, zoom and position coupled
  const all = [[fam.original, origLabel], ...fam.versions.map((v) => [v.editId, v.name]), ...others.map((o) => [o.id, o.of ? `${o.label} von ${o.of}` : o.label])];
  if (all.length >= 2) {
    strip.append(h('div', { class: 'vv-cmp-cell' }, h('button', { class: 'vv-cmp', id: 'v-vers-compare', title: 'Alle nebeneinander vergleichen – Zoom und Ausschnitt gekoppelt',
      onclick: () => {
        // more than fit: the one shown now and the newest ones
        let pick = all;
        if (all.length > 6) pick = [...all.filter(([i]) => i === S.vid), ...all.filter(([i]) => i !== S.vid)].slice(0, 6);
        compareView(pick.map(([i]) => i), { max: 6, title: `Versionen vergleichen${all.length > 6 ? ` (6 von ${all.length})` : ''}`, labels: Object.fromEntries(pick) });
      } }, h('span', { class: 'vv-ico', 'aria-hidden': 'true' }, '⇆'), h('span', { class: 'vv-label' }, 'Vergleichen', h('small', {}, `${Math.min(all.length, 6)} nebeneinander`)))));
  }
  requestAnimationFrame(() => centerIn(strip, strip.querySelector('.current')));
}
$('#v-vers-head').addEventListener('click', () => {
  settings.viewerVersions = settings.viewerVersions === false;
  storeSettings();
  renderViewerVersions();
});
async function viewerDeleteVersion(fam, v) {
  if (jobs.pendingFor(fam.original)) { toast('Bitte warten, bis das Speichern fertig ist.'); return; }
  if (!confirm(`${v.name} löschen?\n\nDie Datei kommt in den Papierkorb von Immich und lässt sich dort wiederherstellen. Das Original bleibt unverändert.`)) return;
  try {
    const res = await api(`/api/version/${fam.original}/${v.editId}`, { method: 'DELETE' });
    S.lib.stale = true;
    pre.delete(fam.original); pre.delete(v.editId);
    const viewing = S.vid === v.editId;
    // the library cell of the stack pointed at the deleted version: go on from the original
    if (S.vAnchor === v.editId) S.vAnchor = fam.original;
    toast(`${v.name} gelöscht – in Immichs Papierkorb wiederherstellbar.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 6000 });
    if (viewing) {
      // show the newest remaining version, else the original
      const rest = (res.versions || []).filter((x) => x.editId !== fam.original);
      const next = rest.length ? rest.reduce((a, b) => ((b.savedAt || '') > (a.savedAt || '') ? b : a)).editId : fam.original;
      replaceHash(`#/view/${next}`);
      return;
    }
    if (fam.foreign) { // a version of another photo of the stack: read the picker again
      const vid = S.vid, r = await api(`/api/exif/${vid}`);
      if (S.vid === vid) { S.vInfo = r; renderViewerBar(); renderViewerInfo(); }
    } else if (S.vInfo?.family === fam) {
      fam.versions = fam.versions.filter((x) => x.editId !== v.editId);
      if (!fam.versions.length && !fam.others?.length) S.vInfo.family = null;
      if (S.vInfo.darkroom?.versions) S.vInfo.darkroom.versions = fam.versions.length || null;
      if (S.vInfo.darkroom && !S.vInfo.darkroom.edit && !fam.versions.length) S.vInfo.darkroom = null;
      renderViewerBar(); renderViewerInfo();
    }
  } catch (e) {
    toast('Löschen fehlgeschlagen: ' + e.message, { error: true });
  }
}
// a photo of the stack that is no saved version (the phone's JPEG, the camera original, a denoised DNG)
async function viewerDeleteMember(fam, id, label, withVersions = 0) {
  if (jobs.pendingFor(fam.original) || jobs.pendingFor(id)) { toast('Bitte warten, bis das Speichern fertig ist.'); return; }
  const what = withVersions ? `${label} und ${withVersions === 1 ? 'die darauf gespeicherte Version' : `die ${withVersions} darauf gespeicherten Versionen`}` : label;
  if (!confirm(`${what} löschen?\n\nDie ${withVersions ? 'Dateien kommen' : 'Datei kommt'} in den Papierkorb von Immich und ${withVersions ? 'lassen' : 'lässt'} sich dort wiederherstellen. Die anderen Fotos im Stapel bleiben.`)) return;
  try {
    const res = await api(`/api/stack-member/${id}${withVersions ? '?withVersions=1' : ''}`, { method: 'DELETE' });
    if (withVersions) for (const v of fam.versions) pre.delete(v.editId);
    S.lib.stale = true;
    pre.delete(id); pre.delete(fam.original);
    // what went: the photo, and with withVersions the versions saved on it
    const gone = new Set([id, ...(withVersions ? [...(id === fam.original ? fam.versions.map((v) => v.editId) : []), ...(fam.others || []).filter((o) => o.source === id).map((o) => o.id)] : [])]);
    const rest = [fam.original, ...fam.versions.map((v) => v.editId), ...(fam.others || []).map((o) => o.id)].filter((x) => !gone.has(x));
    const next = res.top && !gone.has(res.top) ? res.top : rest[0];
    if (gone.has(S.vAnchor)) S.vAnchor = next;
    toast(`${what} gelöscht – in Immichs Papierkorb wiederherstellbar.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 6000 });
    if (gone.has(S.vid)) { if (next) replaceHash(`#/view/${next}`); return; }
    const vid = S.vid; // the family changed: read it again
    const r = await api(`/api/exif/${vid}`);
    if (S.vid === vid) { S.vInfo = r; renderViewerBar(); renderViewerInfo(); }
  } catch (e) {
    toast('Löschen fehlgeschlagen: ' + e.message, { error: true });
  }
}
function renderViewerInfo() {
  const box = $('#v-info');
  const on = !!settings.photoInfo && !!S.vAsset;
  box.classList.toggle('hidden', !on);
  $('#v-badge').classList.toggle('hidden', !$('#v-badge').textContent || !!settings.photoInfo);
  if (!on) return;
  const dr = S.vInfo?.darkroom;
  const edit = dr?.edit ? [`Bearbeitung${dr.version ? ` (Version ${dr.version})` : ''}`, dr.savedAt ? `gespeichert ${fmtWhen(dr.savedAt)}` : '']
    : dr?.versions ? [`${dr.versions} ${dr.versions === 1 ? 'Version' : 'Versionen'} gespeichert`, ''] : null;
  box.replaceChildren(...infoContent(S.vAsset, S.vInfo?.exif || {}, edit, S.vid));
}
function editFromViewer() {
  if (!S.vid) return;
  if (S.vAsset?.video) { vMediaStop(); S.fromViewer = S.vid; location.hash = `#/video/${S.vid}`; return; }
  S.navDir = 1; S.openedVia = null; S.fromViewer = S.vid;
  location.hash = `#/edit/${S.vid}`;
}
function vGo(dir) {
  const n = vNeighbourItem(dir);
  if (!n) { toast(dir > 0 ? 'Letztes Foto der Liste.' : 'Erstes Foto der Liste.', { ms: 1500 }); return false; }
  replaceHash(`#/view/${n.id}`); // "back" leads to the library, not through every photo
  return true;
}
/** back to the library: show the photo that was looked at (also once the list is reloaded) */
function revealCell(id) {
  S.revealId = id;
  requestAnimationFrame(() => revealNow());
}
function revealNow() {
  const id = S.revealId;
  if (!id || S.view !== 'library') return;
  if (listOn() && !$(`#grid .cell[data-id="${id}"]`)) { // a row not made yet (back from the viewer)
    const i = S.lib.items.findIndex((a) => a.id === id);
    if (i >= 0) renderRowsUpTo(i + 50);
  }
  const c = $(`#grid .cell[data-id="${id}"]`);
  if (!c) return;
  S.revealId = null;
  $$('#grid .cell.selected').forEach((x) => x.classList.remove('selected'));
  c.classList.add('selected');
  c.scrollIntoView({ block: 'nearest' });
}
// --- zoom and pan (CSS transform of the preview; the full size is loaded when zooming in)
function vReset() { V.z = 1; V.x = 0; V.y = 0; vApply(); }
function vLayout() {
  if (S.view !== 'viewer' || !V.nat[0]) return;
  const sw = vStage.clientWidth, sh = vStage.clientHeight - fsH(vStage);
  const f = Math.min(sw / V.nat[0], sh / V.nat[1]);
  V.base = [V.nat[0] * f, V.nat[1] * f];
  vImg.style.width = `${V.base[0]}px`; vImg.style.height = `${V.base[1]}px`;
  vVid.style.width = `${V.base[0]}px`; vVid.style.height = `${V.base[1]}px`;
  vApply();
}

// --- videos and live photos in the viewer
const vVid = $('#v-video');
const vIsVideo = () => !!S.vAsset?.video;
function vMedia() {
  const a = S.vAsset, id = S.vid;
  $('#v-live').classList.toggle('hidden', !(a && !a.video && a.live));
  $('#v-vbar').classList.toggle('hidden', !a?.video);
  vStage.classList.toggle('is-video', !!a?.video);
  if (!a?.video || vVid.dataset.id === id) return;
  vVid.dataset.id = id; vVid.dataset.kind = 'video';
  vVid.loop = false;
  vVid.muted = !!settings.videoMuted;
  vVid.poster = peekSrc(id);
  vVid.src = `/api/video/${id}/play`;
  vVid.classList.remove('hidden');
  vVid.play().catch(() => { vVid.muted = true; vUpdateBar(); vVid.play().catch(() => {}); }); // autoplay with sound may be blocked
  vUpdateBar();
}
function vMediaStop() {
  if (!vVid.dataset.id) return;
  vVid.pause();
  vVid.removeAttribute('src'); vVid.load();
  vVid.dataset.id = ''; vVid.dataset.kind = '';
  vVid.classList.add('hidden');
  vStage.classList.remove('live-playing');
}
/** live photo: play the motion part over the still (tap on LIVE, or hold the photo) */
function vLivePlay(hold) {
  const a = S.vAsset;
  if (!a?.live || a.video) return;
  if (V.z > 1.01) { V.z = 1; V.x = 0; V.y = 0; vApply(true); }
  vVid.dataset.id = S.vid; vVid.dataset.kind = 'live';
  vVid.loop = !!hold;
  vVid.muted = !!settings.videoMuted;
  vVid.removeAttribute('poster');
  if (!vVid.src.endsWith(`/api/video/${a.live}/play`)) vVid.src = `/api/video/${a.live}/play`;
  vVid.currentTime = 0;
  vVid.classList.remove('hidden');
  vStage.classList.add('live-playing');
  vVid.play().catch(() => { vVid.muted = true; vVid.play().catch(() => vLiveStop()); });
}
function vLiveStop() {
  if (vVid.dataset.kind !== 'live') return;
  vVid.pause();
  vVid.classList.add('hidden');
  vVid.dataset.kind = ''; vVid.dataset.id = '';
  vStage.classList.remove('live-playing');
}
vVid.addEventListener('ended', () => { if (vVid.dataset.kind === 'live') vLiveStop(); });
$('#v-live').addEventListener('click', () => (vVid.dataset.kind === 'live' ? vLiveStop() : vLivePlay(false)));
function vTogglePlay() {
  if (!vIsVideo()) return;
  if (vVid.paused || vVid.ended) vVid.play().catch(() => {}); else vVid.pause();
}
function vUpdateBar() {
  const d = vVid.duration || S.vAsset?.duration || 0, t = vVid.currentTime || 0;
  $('#v-play').classList.toggle('playing', !vVid.paused && !vVid.ended);
  $('#v-play').title = vVid.paused ? 'Abspielen (Leertaste)' : 'Pause (Leertaste)';
  $('#v-time').textContent = `${fmtDur(t)} / ${fmtDur(d)}`;
  if (!S.vSeeking) $('#v-seek').value = d ? String(Math.round((t / d) * 1000)) : '0';
  $('#v-mute').classList.toggle('muted', vVid.muted);
  $('#v-mute').title = vVid.muted ? 'Ton ein' : 'Ton aus';
}
['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'volumechange'].forEach((ev) => vVid.addEventListener(ev, () => { if (vVid.dataset.kind === 'video') vUpdateBar(); }));
$('#v-play').addEventListener('click', vTogglePlay);
$('#v-mute').addEventListener('click', () => { vVid.muted = !vVid.muted; settings.videoMuted = vVid.muted; storeSettings(); vUpdateBar(); });
$('#v-seek').addEventListener('input', () => {
  S.vSeeking = true;
  const d = vVid.duration || 0;
  if (d) vVid.currentTime = (+$('#v-seek').value / 1000) * d;
});
$('#v-seek').addEventListener('change', () => { S.vSeeking = false; });
function vMaxZ() {
  const W = S.vAsset?.w || V.nat[0];
  return Math.max(4, (W / (window.devicePixelRatio || 1)) / (V.base[0] || 1) * 2);
}
function vClamp() {
  const sw = vStage.clientWidth, sh = vStage.clientHeight - fsH(vStage);
  const mx = Math.max(0, (V.base[0] * V.z - sw) / 2), my = Math.max(0, (V.base[1] * V.z - sh) / 2);
  V.x = Math.max(-mx, Math.min(mx, V.x)); V.y = Math.max(-my, Math.min(my, V.y));
}
function vApply(anim) {
  vClamp();
  vImg.style.transition = anim ? 'transform .22s ease-out' : 'none';
  vImg.style.transform = `translate(-50%,-50%) translate(${V.x}px,${V.y}px) scale(${V.z})`;
  vVid.style.transition = vImg.style.transition; vVid.style.transform = vImg.style.transform; // a live photo's motion lies over the still
  const under = V.z > 1.01 && vImg.dataset.full === '1' && vUnder.dataset.id === S.vid;
  if (under) for (const k of ['width', 'height', 'transition', 'transform']) vUnder.style[k] = vImg.style[k];
  vUnder.classList.toggle('hidden', !under);
  vStage.classList.toggle('zoomed', V.z > 1.01);
  // sharper than the preview is needed: load the full size once
  if (V.z > 1.01 && !vImg.dataset.full && S.vid && !lookUrl(S.vid) && V.base[0] * V.z * (window.devicePixelRatio || 1) > V.nat[0] * 1.15) {
    const id = S.vid;
    vImg.dataset.full = 'loading';
    const im = new Image();
    im.onload = () => { if (S.vid === id && vImg.dataset.id === id) { vUnder.src = vImg.src; vUnder.dataset.id = id; vImg.dataset.full = '1'; vImg.src = im.src; vApply(); } };
    im.onerror = () => { if (S.vid === id) vImg.dataset.full = 'none'; };
    im.src = `/api/thumb/${id}?size=fullsize`;
  }
}
function vZoomAt(nz, cx, cy, anim) {
  const r = vStage.getBoundingClientRect();
  const px = cx - r.left - r.width / 2, py = cy - r.top - (r.height - fsH(vStage)) / 2;
  nz = Math.max(1, Math.min(vMaxZ(), nz));
  V.x = px - (px - V.x) * (nz / V.z); V.y = py - (py - V.y) * (nz / V.z);
  V.z = nz;
  vApply(anim);
}
function vToggleZoom(cx, cy) {
  if (V.z > 1.01) { V.z = 1; V.x = 0; V.y = 0; vApply(true); return; }
  const r = vStage.getBoundingClientRect();
  const W = S.vAsset?.w || V.nat[0];
  const one = Math.max(2, W / (window.devicePixelRatio || 1) / (V.base[0] || 1));
  vZoomAt(Math.min(one, vMaxZ()), cx ?? r.left + r.width / 2, cy ?? r.top + (r.height - fsH(vStage)) / 2, true);
}
vStage.addEventListener('wheel', (e) => { e.preventDefault(); if (vIsVideo()) return; vZoomAt(V.z * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
vStage.addEventListener('dblclick', (e) => { if (e.target.closest('button, input, .v-vers') || vIsVideo()) return; if (performance.now() - (V.touchT || 0) > 800) vToggleZoom(e.clientX, e.clientY); });
vStage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button, a, input, .v-vbar, .v-vers') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (e.pointerType !== 'mouse') V.touchT = performance.now();
  clearTimeout(V.holdT);
  if (S.vAsset?.live && !vIsVideo() && V.ptrs.size === 0) V.holdT = setTimeout(() => { if (V.g && !V.g.moved && V.ptrs.size === 1) { V.held = true; vLivePlay(true); } }, 350);
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { vStage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (V.ptrs.size === 2) {
    const [a, b] = [...V.ptrs.values()];
    V.g = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: V.z };
  } else V.g = { type: 'one', x: e.clientX, y: e.clientY, vx: V.x, vy: V.y, moved: false, t: performance.now() };
});
vStage.addEventListener('pointermove', (e) => {
  if (!V.ptrs.has(e.pointerId) || !V.g) return;
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (V.g.type === 'pinch' && V.ptrs.size >= 2) {
    if (vIsVideo()) return;
    const [a, b] = [...V.ptrs.values()];
    vZoomAt(V.g.z0 * Math.hypot(a.x - b.x, a.y - b.y) / V.g.d0, (a.x + b.x) / 2, (a.y + b.y) / 2);
    return;
  }
  if (V.g.type !== 'one') return;
  const dx = e.clientX - V.g.x, dy = e.clientY - V.g.y;
  if (!V.g.moved && Math.hypot(dx, dy) > 6) { V.g.moved = true; clearTimeout(V.holdT); }
  if (!V.g.moved) return;
  if (V.z > 1.01) { V.x = V.g.vx + dx; V.y = V.g.vy + dy; vApply(); return; }
  if (e.pointerType !== 'mouse' || Math.abs(dx) > Math.abs(dy)) vSwipeMove(dx);
});
function vPointerEnd(e) {
  if (!V.ptrs.has(e.pointerId)) return;
  V.ptrs.delete(e.pointerId);
  const g = V.g;
  if (V.ptrs.size === 1 && g?.type === 'pinch') { const [p] = [...V.ptrs.values()]; V.g = { type: 'one', x: p.x, y: p.y, vx: V.x, vy: V.y, moved: true, t: performance.now() }; return; }
  if (V.ptrs.size) return;
  V.g = null;
  clearTimeout(V.holdT);
  if (V.held) { V.held = false; vLiveStop(); return; } // live photo was held
  if (!g || g.type !== 'one') return;
  const dx = e.clientX - g.x;
  if (!g.moved && vIsVideo() && e.type === 'pointerup') { vTogglePlay(); return; } // tap: play / pause
  if (g.moved && V.z <= 1.01) {
    const fast = Math.abs(dx) / Math.max(1, performance.now() - g.t) > 0.5 && Math.abs(dx) > 30;
    if ((Math.abs(dx) > vStage.clientWidth * 0.22 || fast) && vNeighbourItem(dx < 0 ? 1 : -1)) vSwipeCommit(dx < 0 ? 1 : -1);
    else vSwipeCancel();
  } else if (!g.moved && e.pointerType !== 'mouse') { // double tap: zoom
    const now = performance.now();
    if (V.lastTap && now - V.lastTap.t < 320 && Math.hypot(e.clientX - V.lastTap.x, e.clientY - V.lastTap.y) < 40) { V.lastTap = null; vToggleZoom(e.clientX, e.clientY); }
    else V.lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}
vStage.addEventListener('pointerup', vPointerEnd);
vStage.addEventListener('pointercancel', vPointerEnd);
const vShift = (el, x, anim) => {
  el.style.transition = anim ? `transform ${anim}ms cubic-bezier(.2,.7,.3,1)` : 'none';
  el.style.transform = `translate(-50%,-50%) translate(${x}px,0)`;
};
function vSwipeMove(dx) {
  const dir = dx < 0 ? 1 : -1;
  const n = vNeighbourItem(dir);
  if (!n) dx *= 0.3;
  vShift(vImg, dx);
  if (vVid.dataset.id) vShift(vVid, dx);
  if (n) {
    if (vPeek.dataset.id !== n.id) { vPeek.src = peekSrc(n.id); vPeek.dataset.id = n.id; }
    const f = (im) => { const sw = vStage.clientWidth, sh = vStage.clientHeight - fsH(vStage), w = im.naturalWidth || 1, hh = im.naturalHeight || 1, k = Math.min(sw / w, sh / hh); vPeek.style.width = `${w * k}px`; vPeek.style.height = `${hh * k}px`; };
    if (vPeek.complete) f(vPeek); else vPeek.onload = () => f(vPeek);
    vPeek.classList.remove('hidden');
    vShift(vPeek, dx + dir * (vStage.clientWidth + SWIPE_GAP));
  } else vPeek.classList.add('hidden');
}
function vSwipeCancel() {
  vShift(vImg, 0, 200);
  if (vVid.dataset.id) vShift(vVid, 0, 200);
  if (!vPeek.classList.contains('hidden')) {
    const dir = parseFloat(vPeek.style.transform.split('translate(')[2]) > 0 ? 1 : -1;
    vShift(vPeek, dir * (vStage.clientWidth + SWIPE_GAP), 200);
    setTimeout(() => vPeek.classList.add('hidden'), 210);
  }
}
function vSwipeCommit(dir) {
  const w = vStage.clientWidth + SWIPE_GAP;
  vShift(vImg, -dir * w, 220);
  if (vVid.dataset.id) vShift(vVid, -dir * w, 220);
  vShift(vPeek, 0, 220);
  setTimeout(() => {
    // the neighbour's preview becomes the photo; no flash
    const n = vNeighbourItem(dir);
    if (!n) { vSwipeCancel(); return; }
    vImg.dataset.id = n.id; vImg.dataset.full = '';
    V.nat = [vPeek.naturalWidth || V.nat[0], vPeek.naturalHeight || V.nat[1]];
    vImg.src = vPeek.src;
    vPeek.classList.add('hidden');
    vMediaStop(); vShift(vVid, 0);
    V.z = 1; V.x = 0; V.y = 0;
    vLayout();
    vGo(dir);
  }, 230);
}
$('#v-prev').addEventListener('click', () => vGo(-1));
$('#v-next').addEventListener('click', () => vGo(1));
$('#btn-view-edit').addEventListener('click', editFromViewer);
$('#v-btn-info').addEventListener('click', () => togglePhotoInfo());
vStage.addEventListener('contextmenu', (e) => {
  if (e.target.closest('button, input, .v-vers')) return;
  e.preventDefault();
  if (e.pointerType === 'touch' || performance.now() - (V.touchT || 0) < 1500 || !S.vid || !S.vAsset) return;
  openPhotoMenu({ ...S.vAsset, id: S.vid }, e.clientX, e.clientY);
});
$('#v-btn-dl').addEventListener('click', downloadShown);
$('#v-btn-print').addEventListener('click', printCurrent);
$('#v-btn-exif').addEventListener('click', () => showExif(S.vid));
$('#v-rate').addEventListener('click', () => { if (S.vid) rateMenu([S.vid]); });
new ResizeObserver(() => vLayout()).observe(vStage);

// ====================================================================== editor: hide the side panels / the editing bar
function togglePanels(off = !S.panelsOff) {
  S.panelsOff = off;
  $('#develop').classList.toggle('panels-off', off);
  for (const b of [$('#btn-panels'), $('#m-panels')]) { b.classList.toggle('active', off); b.classList.toggle('off', off); b.setAttribute('aria-pressed', String(off)); }
  $('#m-panels').title = off ? 'Bearbeitungsleiste einblenden' : 'Bearbeitungsleiste ausblenden';
  requestAnimationFrame(() => { layout(); draw(); });
}
$('#btn-panels').addEventListener('click', () => togglePanels());
$('#ah-btn').addEventListener('click', () => {
  if (!S.recipe) return;
  if (autoTone() === 'undone') toast('Automatik zurückgenommen.', { ms: 1500 });
});
$('#ah-more').addEventListener('click', (e) => ($('#auto-menu') ? closeAutoMenu() : openAutoMenu(e.currentTarget)));
$('#m-panels').addEventListener('click', () => togglePanels());

/** delete a saved version (its file goes to Immich's trash) */
async function deleteVersion(v) {
  const id = S.id;
  if (!id || S.saving || jobs.pendingFor(id)) { toast('Bitte warten, bis das Speichern fertig ist.'); return; }
  if (!confirm(`${v.name} löschen?\n\nDie Datei kommt in den Papierkorb von Immich und lässt sich dort wiederherstellen. Das Original bleibt unverändert.`)) return;
  try {
    const res = await api(`/api/version/${id}/${v.editId}`, { method: 'DELETE' });
    S.lib.stale = true;
    pre.delete(id);
    if (S.id !== id) return;
    const wasTarget = S.target === v.editId;
    const dirty = wasTarget && JSON.stringify(S.recipe) !== JSON.stringify(mergeRecipe(v.recipe, S.mode));
    S.info.versions = res.versions; S.info.editId = res.editId;
    if (wasTarget) {
      if (dirty) S.target = null; // keep the changes: they become a new version
      else {
        const nv = res.versions.find((x) => x.editId === res.editId);
        S.target = nv ? nv.editId : null;
        S.recipe = nv ? mergeRecipe(nv.recipe, S.mode) : defaultRecipe(S.mode);
        rememberCrop();
        pushHistory(nv ? `${nv.name} geladen` : 'Original');
        refreshControls(); layout(); draw();
      }
      saveDraftSoon();
    }
    renderVersions();
    toast(`${v.name} gelöscht – in Immichs Papierkorb wiederherstellbar.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 6000 });
  } catch (e) {
    toast('Löschen fehlgeschlagen: ' + e.message, { error: true });
  }
}

/** delete every saved version: only the original stays (files go to Immich's trash) */
async function deleteAllVersions() {
  const id = S.id, n = S.info?.versions?.length || 0;
  if (!id || !n) return;
  if (S.saving || jobs.pendingFor(id)) { toast('Bitte warten, bis das Speichern fertig ist.'); return; }
  if (!confirm(`${n === 1 ? 'Die gespeicherte Version' : `Alle ${n} gespeicherten Versionen`} löschen?\n\nNur das Original bleibt. Die Dateien kommen in den Papierkorb von Immich und lassen sich dort wiederherstellen. Ungespeicherte Änderungen gehen verloren.`)) return;
  try {
    const res = await api(`/api/versions/${id}`, { method: 'DELETE' });
    S.lib.stale = true;
    pre.delete(id); if (S.openedVia) pre.delete(S.openedVia);
    markDrafts([id, S.openedVia].filter(Boolean), false);
    if (S.id !== id) return;
    S.info.versions = []; S.info.editId = null; S.info.saved = null; S.info.draft = null;
    S.target = null;
    S.recipe = defaultRecipe(S.mode);
    if (S.tool === 'crop') setTool(null);
    S.maskSel = -1; S.spotSel = -1;
    rememberCrop();
    S.history = []; S.hIndex = -1; // the history pointed at the deleted versions
    pushHistory('Alle Versionen gelöscht');
    local.renderMasks(); local.renderSpots();
    refreshControls(); layout(); draw(); renderVersions(); updateSaveInfo(); updateDiscard();
    toast(`${res.count === 1 ? 'Version' : `${res.count} Versionen`} gelöscht – nur das Original ist übrig. In Immichs Papierkorb wiederherstellbar.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 6000 });
  } catch (e) {
    toast('Löschen fehlgeschlagen: ' + e.message, { error: true });
  }
}

// ---------------------------------------------------------------- photo info overlay (I)
const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 2 })} GB` : `${(b / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`);
function fmtShutter(t) {
  if (t == null || t === '') return '';
  if (typeof t === 'string' && t.includes('/')) return `${t} s`;
  const v = +t;
  if (!isFinite(v) || v <= 0) return String(t);
  return v >= 0.5 ? `${Math.round(v * 10) / 10} s` : `1/${Math.round(1 / v)} s`;
}
function togglePhotoInfo(on = !settings.photoInfo) {
  settings.photoInfo = on;
  storeSettings();
  renderPhotoInfo();
}
/** rows of the info overlay: a = slim asset, ex = EXIF, edit = [line, sub] */
function infoContent(a, ex, edit, exifId) {
  const rows = [];
  const row = (icon, main, sub) => { if (main) rows.push(h('div', { class: 'pi-row' }, h('span', { class: 'pi-ico', 'aria-hidden': 'true' }, icon), h('div', {}, h('div', {}, main), sub ? h('div', { class: 'pi-sub' }, sub) : null))); };
  // when it was taken (local time of the place)
  const d = a.date && new Date(a.date);
  if (d && !isNaN(d)) {
    row('🕓', d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
      d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' }) + (ex.timeZone ? ` · ${ex.timeZone}` : ''));
  }
  // camera, lens, exposure
  const cam = cameraName(ex);
  const expo = exposureLine(ex);
  if (cam || expo) row('📷', cam || 'Unbekannte Kamera', [ex.lensModel, expo].filter(Boolean).join('\n'));
  // file
  const W = a.w || ex.exifImageWidth, H = a.h || ex.exifImageHeight;
  const ext = (a.name || '').split('.').pop().toUpperCase();
  const size = W && H ? `${W} × ${H} px · ${(W * H / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MP` : '';
  row('🖼', size || ext, [a.raw ? `RAW (${ext})` : a.fake ? `${FAKE_LABEL[a.fake] || a.fake} (als .${ext} gespeichert)` : ext, ex.fileSizeInByte ? fmtMB(ex.fileSizeInByte) : ''].filter(Boolean).join(' · '));
  // place
  const place = [ex.city, ex.state, ex.country].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(', ');
  if (place || ex.latitude != null) row('📍', place || 'Standort gespeichert', ex.latitude != null ? `${(+ex.latitude).toFixed(5)}, ${(+ex.longitude).toFixed(5)}` : '');
  if (edit) row('✎', edit[0], edit[1]);
  return [h('div', { class: 'pi-name', title: a.name || '' }, a.name || ''), ...rows,
    exifId ? h('button', { class: 'small pi-more', onclick: () => showExif(exifId) }, 'Alle EXIF-Daten …') : null];
}
function cameraName(ex) {
  const make = (ex.make || '').trim(), model = (ex.model || '').trim();
  return model && make && model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase()) ? model : [make, model].filter(Boolean).join(' ');
}
function exposureLine(ex) {
  return [ex.focalLength ? `${Math.round(ex.focalLength * 10) / 10} mm` : '', ex.fNumber ? `f/${ex.fNumber}` : '', fmtShutter(ex.exposureTime), ex.iso ? `ISO ${ex.iso}` : ''].filter(Boolean).join(' · ');
}
const fmtWhen = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
function renderPhotoInfo() {
  for (const b of [$('#btn-info'), $('#v-btn-info')]) {
    b.classList.toggle('active', !!settings.photoInfo);
    b.setAttribute('aria-pressed', String(!!settings.photoInfo));
  }
  renderViewerInfo();
  renderExifPanel();
  const box = $('#photo-info');
  const on = !!settings.photoInfo && !!S.info;
  box.classList.toggle('hidden', !on);
  if (!on) return;
  const v = targetVersion(), n = S.info.versions?.length || 0;
  const edit = [v ? `${v.name} von ${n}` : n ? `Neue Version (${n} gespeichert)` : 'Noch keine gespeicherte Bearbeitung', v?.savedAt ? `gespeichert ${fmtWhen(v.savedAt)}` : ''];
  box.replaceChildren(...infoContent(S.info.asset || {}, S.info.exif || {}, edit, S.id));
}
/** editor, left: the key EXIF data and a way to all of them */
function renderExifPanel() {
  const body = $('#exif-body');
  if (!body) return;
  if (!S.info) { body.replaceChildren(); return; }
  const a = S.info.asset || {}, ex = S.info.exif || {};
  const kv = [];
  const add = (k, v) => { if (v) kv.push(h('dt', {}, k), h('dd', {}, v)); };
  const d = a.date && new Date(a.date);
  add('Aufnahme', d && !isNaN(d) ? d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }) : '');
  add('Kamera', cameraName(ex));
  add('Objektiv', ex.lensModel);
  add('Belichtung', exposureLine(ex));
  add('Größe', a.w && a.h ? `${a.w} × ${a.h} px` : '');
  add('Datei', [a.name, ex.fileSizeInByte ? fmtMB(ex.fileSizeInByte) : ''].filter(Boolean).join(' · '));
  body.replaceChildren(h('dl', { class: 'exif-kv' }, ...kv),
    h('button', { class: 'small', id: 'btn-exif-all', onclick: () => showExif(S.id) }, 'Alle EXIF-Daten …'));
}

// ---------------------------------------------------------------- EXIF dialog (every tag, via exiftool)
const EXIF_LABELS = {
  make: 'Hersteller', model: 'Modell', lensModel: 'Objektiv', fNumber: 'Blende', focalLength: 'Brennweite',
  exposureTime: 'Belichtungszeit', iso: 'ISO', dateTimeOriginal: 'Aufnahmezeit', modifyDate: 'Geändert', timeZone: 'Zeitzone',
  exifImageWidth: 'Breite (px)', exifImageHeight: 'Höhe (px)', orientation: 'Ausrichtung', fileSizeInByte: 'Dateigröße',
  latitude: 'Breitengrad', longitude: 'Längengrad', city: 'Ort', state: 'Region', country: 'Land', description: 'Beschreibung',
  rating: 'Bewertung', projectionType: 'Projektion', colorspace: 'Farbraum', bitsPerSample: 'Bits pro Kanal',
  profileDescription: 'Farbprofil', fps: 'Bilder/s', livePhotoCVID: 'Live-Foto',
};
async function showExif(id) {
  if (!id) return;
  const body = h('div', { class: 'exif-body' }, h('div', { class: 'muted' }, h('span', { class: 'spinner' }), ' Wird gelesen …'));
  const search = h('input', { type: 'search', class: 'exif-search', placeholder: 'Suchen (z. B. Objektiv, ISO, GPS) …', 'aria-label': 'EXIF-Daten durchsuchen' });
  const title = h('h3', {}, 'EXIF-Daten');
  const sub = h('div', { class: 'muted small-text' });
  modal([h('div', { class: 'exif-modal' }, title, sub, search, body),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'Schließen'))]);
  let r;
  try { r = await api(`/api/exif/${id}?full=1`); } catch (e) { body.replaceChildren(h('div', { class: 'muted' }, 'Fehler: ' + e.message)); return; }
  if (!$('#modal-box').contains(body)) return;
  title.textContent = `EXIF-Daten – ${r.asset?.name || ''}`;
  const n = r.tags ? Object.values(r.tags).reduce((t, g) => t + Object.keys(g).length, 0) : 0;
  sub.textContent = r.tags ? `${n} Einträge aus der Originaldatei` : r.tagsError ? `Ausführliche Daten nicht lesbar: ${r.tagsError}` : 'Ausführliche Daten nicht verfügbar (exiftool fehlt) – hier die Übersicht aus Immich.';
  const table = (obj, label) => h('table', {}, ...Object.entries(obj).map(([k, v]) => h('tr', {}, h('td', {}, label ? label(k) : k), h('td', {}, String(v)))));
  const sections = [];
  const fmtV = { fileSizeInByte: fmtMB, dateTimeOriginal: (v) => fmtWhen(v), modifyDate: (v) => fmtWhen(v), exposureTime: fmtShutter, focalLength: (v) => `${v} mm`, fNumber: (v) => `f/${v}` };
  const ex = Object.fromEntries(Object.entries(r.exif || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, fmtV[k] ? fmtV[k](v) : v]));
  sections.push(h('details', { open: true }, h('summary', {}, 'Übersicht', h('span', { class: 'muted' }, 'aus Immich')), table(ex, (k) => EXIF_LABELS[k] || k)));
  const order = (g) => { const i = ['IFD0', 'ExifIFD', 'Composite', 'GPS', 'XMP-xmp', 'XMP-dc', 'XMP-exif', 'XMP-tiff', 'XMP-aux', 'IPTC', 'File'].indexOf(g); return i < 0 ? 50 : i; };
  const groups = Object.entries(r.tags || {}).sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b));
  groups.forEach(([g, tags], i) => sections.push(h('details', { open: i < 3 }, h('summary', {}, g, h('span', { class: 'muted' }, `${Object.keys(tags).length}`)), table(tags))));
  body.replaceChildren(...sections);
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const d of body.querySelectorAll('details')) {
      let any = false;
      for (const tr of d.querySelectorAll('tr')) { const hit = !q || tr.textContent.toLowerCase().includes(q); tr.classList.toggle('hide', !hit); any ||= hit; }
      d.classList.toggle('hide', !any);
      if (q && any) d.open = true;
    }
  });
  if (!S.mobile) search.focus();
}

$('#btn-info').addEventListener('click', () => togglePhotoInfo());

function stageMsg(html) {
  const m = $('#stage-msg');
  if (!html) { m.classList.add('hidden'); return; }
  m.innerHTML = html; m.classList.remove('hidden');
}

// ====================================================================== develop: geometry helpers
function orientedDims(geo, w, h) { return geo.rot % 2 ? [h, w] : [w, h]; }
/** output-normalised -> source-normalised uv (mirror of engine.source_coords) */
function displayGeo() {
  const g = S.recipe.geometry;
  return S.tool === 'crop' ? { ...g, crop: [0, 0, 1, 1] } : g;
}

// ====================================================================== develop: layout / draw
const stage = $('#stage');
const canvas = $('#canvas');
let viewRect = [0, 0, 1, 1];

/** height of the filmstrip at the bottom of a stage (the photo stays above it) */
function fsH(st) { return parseFloat(st.style.getPropertyValue('--fs-h')) || 0; }
function fitInfo() {
  const geo = displayGeo();
  const [pw, ph] = R.outputSize(geo); // proxy px
  const sc = S.px.fullW / S.px.w;
  const fullW = pw * sc, fullH = ph * sc; // full-res output px
  const sw = stage.clientWidth, sh = stage.clientHeight - fsH(stage);
  const pad = S.tool === 'crop' ? (S.mobile ? 24 : 40) : 16;
  return { fullW, fullH, sw, sh, fitZ: Math.min((sw - 2 * pad) / fullW, (sh - 2 * pad) / fullH) };
}
/** crop on a touch screen: the frame always as big as the view allows, the photo zoomed to it */
function cropFillView() {
  const { fullW, fullH, sw, sh } = fitInfo();
  const pad = S.mobile ? 24 : 40;
  const [x, y, w, hh] = S.recipe.geometry.crop;
  return { z: Math.min((sw - 2 * pad) / (w * fullW), (sh - 2 * pad) / (hh * fullH)), c: [x + w / 2, y + hh / 2] };
}
/** after a corner was dragged: the frame grows back to full size, the photo zooms along */
function cropRefit() {
  const from = S.cropView, to = cropFillView(), t0 = performance.now();
  if (!from) { layout(); draw(); return; }
  const step = (t) => {
    if (S.tool !== 'crop') { S.cropView = null; return; }
    const k = Math.min(1, (t - t0) / 220), e = 1 - (1 - k) ** 3;
    S.cropView = k < 1 ? { z: from.z * (to.z / from.z) ** e, c: [from.c[0] + (to.c[0] - from.c[0]) * e, from.c[1] + (to.c[1] - from.c[1]) * e] } : null;
    layout(); draw();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
/** where the whole photo is on the screen (in crop mode it may be bigger than the view) */
function imgRect() {
  const cr = canvas.getBoundingClientRect();
  const W = cr.width / (viewRect[2] - viewRect[0]), H = cr.height / (viewRect[3] - viewRect[1]);
  return { left: cr.left - viewRect[0] * W, top: cr.top - viewRect[1] * H, width: W, height: H };
}
function layout() {
  if (!S.px || S.view !== 'develop') return;
  const { fullW, fullH, sw, sh, fitZ } = fitInfo();
  const dpr = window.devicePixelRatio || 1;
  let cw, chh, left, top;
  let z = S.zoom === 'fit' || S.tool === 'crop' ? fitZ : S.zoom;
  const fill = S.tool === 'crop' && S.cropFill;
  if (fill) { // the crop fills the view, in its middle: the photo zoomed and moved to it
    const v = S.cropView || cropFillView();
    z = v.z; S.center = v.c.slice();
  }
  S.curZ = z;
  const dispW = fullW * z, dispH = fullH * z;
  if (fill) {
    const ix = sw / 2 - S.center[0] * dispW, iy = sh / 2 - S.center[1] * dispH; // the whole photo's place
    const l = Math.max(0, ix), t = Math.max(0, iy), r = Math.min(sw, ix + dispW), b = Math.min(sh, iy + dispH);
    cw = Math.max(1, r - l); chh = Math.max(1, b - t); left = l; top = t;
    viewRect = [(l - ix) / dispW, (t - iy) / dispH, (l - ix + cw) / dispW, (t - iy + chh) / dispH];
  } else if (dispW <= sw && dispH <= sh) {
    cw = dispW; chh = dispH; left = (sw - cw) / 2; top = (sh - chh) / 2; viewRect = [0, 0, 1, 1];
    S.center = [0.5, 0.5];
  } else {
    cw = Math.min(sw, dispW); chh = Math.min(sh, dispH);
    left = (sw - cw) / 2; top = (sh - chh) / 2;
    const vw = cw / dispW, vh = chh / dispH;
    S.center = [clamp(S.center[0], vw / 2, 1 - vw / 2), clamp(S.center[1], vh / 2, 1 - vh / 2)];
    viewRect = [S.center[0] - vw / 2, S.center[1] - vh / 2, S.center[0] + vw / 2, S.center[1] + vh / 2];
  }
  Object.assign(canvas.style, { left: `${left}px`, top: `${top}px`, width: `${cw}px`, height: `${chh}px` });
  const W = Math.max(1, Math.round(cw * dpr)), Hh = Math.max(1, Math.round(chh * dpr));
  if (canvas.width !== W || canvas.height !== Hh) { canvas.width = W; canvas.height = Hh; }
  $('#zoom-label').textContent = `${Math.round(z * 100)} %`;
  stage.classList.toggle('pan', S.zoom !== 'fit' && S.tool !== 'crop' && (dispW > sw || dispH > sh));
  if (S.tool === 'crop') drawCropOverlay();
}
window.addEventListener('resize', () => { layout(); draw(); });

let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    if (!S.px || S.view !== 'develop') return;
    const rec = S.before ? { ...defaultRecipe(S.mode), geometry: S.recipe.geometry } : S.tween ? tweenRec() : S.recipe;
    local.syncBrush();
    syncErase();
    syncAi();
    const want = (!S.before && S.pxErase) || S.pxBase; // before/after: the photo without removals
    if (want && R.px !== want) { S.px = want; R.setProxy(want); }
    if (!S.before && (S.recipe.lensBlur?.amount > 0 || S.showDepth)) loadDepth();
    R.render(rec, S.mode, { sharpen: true, view: viewRect, geometry: displayGeo(), bg: S.tool === 'crop' ? [0.06, 0.06, 0.06] : [0, 0, 0], clip: S.clip, showMask: S.before ? -1 : local.showMask(), showDepth: S.showDepth && !S.before });
    if (S.tool === 'mask' || S.tool === 'heal' || S.eraseBusy) local.drawOverlay();
    histogramSoon();
    positionTile();
    tileSoon();
  });
}

// ---------------------------------------------------------------- histogram
const histogramSoon = (() => {
  let t = 0, pending = false;
  return () => {
    if (pending) return;
    const wait = Math.max(0, 120 - (performance.now() - t));
    pending = true;
    setTimeout(() => { pending = false; t = performance.now(); drawHistogram(); }, wait);
  };
})();

function drawHistogram() {
  if (!S.px) return;
  const rec = S.before ? { ...defaultRecipe(S.mode), geometry: S.recipe.geometry } : S.recipe;
  const { data } = R.readSmall(rec, S.mode, 220);
  const N = 128;
  const hr = new Uint32Array(N), hg = new Uint32Array(N), hb = new Uint32Array(N);
  let full = 0; // all three channels at white: really blown out
  for (let i = 0; i < data.length; i += 4) {
    hr[data[i] >> 1]++; hg[data[i + 1] >> 1]++; hb[data[i + 2] >> 1]++;
    if (data[i] >= 254 && data[i + 1] >= 254 && data[i + 2] >= 254) full++;
  }
  const cv = $('#histogram'), g = cv.getContext('2d');
  const W = cv.width, Hh = cv.height;
  g.clearRect(0, 0, W, Hh);
  let max = 1;
  for (let i = 2; i < N - 2; i++) max = Math.max(max, hr[i], hg[i], hb[i]);
  g.globalCompositeOperation = 'lighter';
  for (const [arr, col] of [[hr, 'rgba(220,60,60,0.75)'], [hg, 'rgba(60,200,80,0.75)'], [hb, 'rgba(70,110,235,0.8)']]) {
    g.fillStyle = col;
    g.beginPath(); g.moveTo(0, Hh);
    for (let i = 0; i < N; i++) g.lineTo((i / (N - 1)) * W, Hh - Math.min(1, arr[i] / max) * (Hh - 4));
    g.lineTo(W, Hh); g.closePath(); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  // clipping indicators
  const tot = data.length / 4;
  const clipHi = (hr[N - 1] + hg[N - 1] + hb[N - 1]) / tot, clipLo = (hr[0] + hg[0] + hb[0]) / tot;
  // triangles in the corners, lit when something clips, click shows it in the photo
  const tri = (x0, dir, lit, on, col) => {
    g.beginPath(); g.moveTo(x0, 4); g.lineTo(x0 + dir * 22, 4); g.lineTo(x0, 26); g.closePath();
    g.fillStyle = lit ? col : '#3a3f48'; g.fill();
    if (on) { g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
  };
  tri(4, 1, clipLo > 0.003, S.clip & 2, '#4aa3ff');
  // red: blown out (white); orange: only single colour channels at the limit
  tri(W - 4, -1, clipHi > 0.003 || full / tot > 0.0005, S.clip & 1, full / tot > 0.0005 ? '#ff5050' : '#ffa030');
  S.clipStat = { full: full / tot, channel: clipHi };
  S.histLum = { r: hr, g: hg, b: hb, max };
  if (curveUI) curveUI.draw();
}

/** clipping overlay: bit 1 highlights (red), bit 2 shadows (blue) */
function toggleClip(bits) {
  S.clip = (S.clip & bits) === bits ? S.clip & ~bits : S.clip | bits;
  $('#btn-clip')?.classList.toggle('active', !!S.clip);
  $$('.clip-btn').forEach((b) => b.classList.toggle('on', !!S.clip));
  draw(); drawHistogram();
}
$('#btn-clip').addEventListener('click', () => toggleClip(3));
$('#histogram').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
  if (x < 0.15) toggleClip(2); else if (x > 0.85) toggleClip(1);
});

// ---------------------------------------------------------------- 100% tiles from the server
let tileReq = 0;
let tileState = null; // { key, region, url }
function tileWanted() {
  if (!S.px || S.tool || S.before || S.zoom === 'fit') return null;
  const dpr = window.devicePixelRatio || 1;
  const proxyScale = S.px.w / S.px.fullW;
  const scale = Math.min(1, S.curZ * dpr);
  if (scale <= proxyScale * 1.1) return null;
  return { region: viewRect.slice(), scale, key: JSON.stringify(S.recipe) };
}
const tileSoon = debounce(async () => {
  const want = tileWanted();
  if (!want) { $('#tile').classList.add('hidden'); tileState = null; return; }
  if (tileState && tileState.key === want.key && tileState.scale === want.scale &&
      tileState.region[0] <= want.region[0] + 1e-6 && tileState.region[1] <= want.region[1] + 1e-6 &&
      tileState.region[2] >= want.region[2] - 1e-6 && tileState.region[3] >= want.region[3] - 1e-6) return;
  const my = ++tileReq;
  // ask for a bit more than visible so small pans stay sharp
  const [x0, y0, x1, y1] = want.region, mx = (x1 - x0) * 0.15, my_ = (y1 - y0) * 0.15;
  const region = [clamp(x0 - mx, 0, 1), clamp(y0 - my_, 0, 1), clamp(x1 + mx, 0, 1), clamp(y1 + my_, 0, 1)];
  $('#zoom-label').innerHTML = `${Math.round(S.curZ * 100)} % <span class="spinner" style="width:10px;height:10px"></span>`;
  try {
    const r = await authFetch(`/api/tile/${S.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: S.recipe, region, scale: want.scale }) });
    if (!r.ok) throw new Error(r.statusText);
    const got = JSON.parse(r.headers.get('X-Region'));
    const blob = await r.blob();
    if (my !== tileReq || want.key !== JSON.stringify(S.recipe)) return;
    if (tileState?.url) URL.revokeObjectURL(tileState.url);
    tileState = { key: want.key, scale: want.scale, region: got, url: URL.createObjectURL(blob) };
    $('#tile').src = tileState.url;
    positionTile();
  } catch (e) { /* keep the GPU preview */ }
  finally { if (my === tileReq) $('#zoom-label').textContent = `${Math.round(S.curZ * 100)} %`; }
}, 350);

function positionTile() {
  const img = $('#tile');
  if (!tileState || tileState.key !== JSON.stringify(S.recipe) || !tileWanted()) { img.classList.add('hidden'); return; }
  const [x0, y0, x1, y1] = tileState.region;
  const [v0, w0, v1, w1] = viewRect;
  const cl = parseFloat(canvas.style.left), ct = parseFloat(canvas.style.top);
  const cw = parseFloat(canvas.style.width), chh = parseFloat(canvas.style.height);
  const sx = cw / (v1 - v0), sy = chh / (w1 - w0);
  Object.assign(img.style, {
    left: `${cl + (x0 - v0) * sx}px`, top: `${ct + (y0 - w0) * sy}px`,
    width: `${(x1 - x0) * sx}px`, height: `${(y1 - y0) * sy}px`,
    clipPath: `inset(${Math.max(0, (w0 - y0) * sy)}px ${Math.max(0, (x1 - v1) * sx)}px ${Math.max(0, (y1 - w1) * sy)}px ${Math.max(0, (v0 - x0) * sx)}px)`,
  });
  img.classList.remove('hidden');
}

// ---------------------------------------------------------------- zoom & pan
function setZoom(z, anchor) {
  if (!S.px) return;
  const old = viewRect.slice();
  S.zoom = z;
  if (anchor && z !== 'fit') {
    // keep the point under the cursor fixed
    const [ax, ay, fx, fy] = anchor;
    layout();
    const vw = viewRect[2] - viewRect[0], vh = viewRect[3] - viewRect[1];
    S.center = [ax - (fx - 0.5) * vw, ay - (fy - 0.5) * vh];
  }
  layout(); draw();
  return old;
}
function eventToOut(e) {
  const r = canvas.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  return [viewRect[0] + fx * (viewRect[2] - viewRect[0]), viewRect[1] + fy * (viewRect[3] - viewRect[1]), fx, fy];
}
stage.addEventListener('wheel', (e) => {
  if (!S.px || S.tool === 'crop') return;
  e.preventDefault();
  const cur = S.curZ;
  const nz = clamp(cur * Math.exp(-e.deltaY * 0.0015), 0.02, 8);
  const r = stage.getBoundingClientRect();
  const { fitZ } = fitInfo();
  if (nz <= fitZ * 1.001) { setZoom('fit'); return; }
  const a = eventToOut(e);
  // fraction relative to stage (canvas may be smaller than stage)
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  setZoom(nz, [a[0], a[1], fx, fy]);
}, { passive: false });

// Mouse: drag pans when zoomed, double-click toggles 1:1, wheel zooms.
// Touch: one finger pans (or swipes to the next photo when not zoomed),
// two fingers pinch-zoom, double-tap toggles 1:1, press-and-hold shows "before".
const ptrs = new Map();
let gest = null, lastTap = null, holdTimer = 0;
function setBefore(on) { S.before = on; updateToolButtons(); draw(); }
function stopHold() { clearTimeout(holdTimer); holdTimer = 0; }
function pinchInfo() {
  const [a, b] = [...ptrs.values()];
  return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}
function startOne(p, moved) {
  gest = { type: 'one', x: p.x, y: p.y, c: S.center.slice(), moved, touch: p.touch, t: performance.now() };
}
stage.addEventListener('pointerdown', (e) => {
  if (!S.px || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (e.target.closest('button, a')) return; // controls on the photo (info) are not gestures
  if (e.pointerType !== 'mouse') S.lastTouch = performance.now();
  if (S.tool === 'wb') { pickWB(e); return; }
  if (S.tool === 'focus') { pickFocus(e); return; }
  if (S.tool === 'crop') return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' });
  try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (ptrs.size === 2) {
    stopHold();
    if (gest?.hold) setBefore(false);
    const { d, mx, my } = pinchInfo();
    const a = eventToOut({ clientX: mx, clientY: my });
    gest = { type: 'pinch', d0: d, z0: S.curZ, ax: a[0], ay: a[1] };
    return;
  }
  if (ptrs.size > 2) return;
  startOne(ptrs.get(e.pointerId), false);
  if (S.zoom !== 'fit') stage.classList.add('panning');
  if (gest.touch && !S.tool) {
    holdTimer = setTimeout(() => { if (gest?.type === 'one' && !gest.moved) { gest.hold = true; setBefore(true); } }, 380);
  }
});
stage.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX; p.y = e.clientY;
  if (gest?.type === 'pinch') {
    if (ptrs.size < 2) return;
    const { d, mx, my } = pinchInfo();
    const { fitZ } = fitInfo();
    const nz = clamp(gest.z0 * (d / gest.d0), 0.02, 8);
    if (nz <= fitZ * 1.02) { if (S.zoom !== 'fit') setZoom('fit'); return; }
    const r = stage.getBoundingClientRect();
    setZoom(nz, [gest.ax, gest.ay, (mx - r.left) / r.width, (my - r.top) / r.height]);
    return;
  }
  if (!gest || gest.type !== 'one' || gest.hold) return;
  const dx = e.clientX - gest.x, dy = e.clientY - gest.y;
  if (!gest.moved) {
    if (Math.hypot(dx, dy) < (gest.touch ? 10 : 3)) return;
    gest.moved = true; stopHold();
    gest.swipe = gest.touch && S.zoom === 'fit' && !S.tool && Math.abs(dx) > Math.abs(dy);
  }
  if (gest.swipe) { swipeMove(dx); return; }
  if (S.zoom === 'fit') return;
  const vw = viewRect[2] - viewRect[0], vh = viewRect[3] - viewRect[1];
  const cw = parseFloat(canvas.style.width), chh = parseFloat(canvas.style.height);
  S.center = [gest.c[0] - (dx / cw) * vw, gest.c[1] - (dy / chh) * vh];
  layout(); draw();
});
function pointerEnd(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  stopHold();
  if (gest?.type === 'pinch') {
    // one finger left: keep panning with it, never treat it as a tap
    if (ptrs.size === 1) startOne([...ptrs.values()][0], true); else gest = null;
    return;
  }
  const g = gest;
  gest = null;
  stage.classList.remove('panning');
  if (!g || ptrs.size) { if (g?.swipe) swipeCancel(); return; }
  if (g.hold) { setBefore(false); return; }
  if (g.swipe) {
    const dx = e.clientX - g.x, dt = performance.now() - g.t;
    const dir = dx < 0 ? 1 : -1;
    const far = Math.abs(dx) > stage.clientWidth * 0.22 || (Math.abs(dx) > 40 && dt < 300);
    if (e.type === 'pointerup' && far && neighbourItem(dir)) swipeCommit(dir); else swipeCancel();
    return;
  }
  if (e.type !== 'pointerup' || !g.touch || S.tool) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!g.moved) {
    // double-tap: toggle fit / 1:1 at the tapped point
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
      lastTap = null; toggleZoom(e);
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}

// ---------------------------------------------------------------- swipe: the photo follows the finger,
// the neighbour slides in (its preview is preloaded; the full photo is prefetched)
// peek: the neighbour sliding in; peekCur: the photo being opened (Immich's preview until the
// editable one is there) - two, so a swipe during loading keeps the current one in view
const peek = $('#peek'), peekCur = $('#peek-cur');
const peekCache = new Map(); // id -> Image (preloaded previews)
const SWIPE_GAP = 28;
function peekSrc(id) {
  const v = S.lib.items.find((a) => a.id === id)?.thumbhash;
  return thumbSrc(id, 'big', v);
}
function preloadPeeks() {
  for (const d of [1, -1]) {
    const it = neighbourItem(d);
    if (it && !peekCache.has(it.id)) { const im = new Image(); im.src = peekSrc(it.id); peekCache.set(it.id, im); }
  }
  while (peekCache.size > 6) peekCache.delete(peekCache.keys().next().value);
}
function setX(el, x, anim) {
  el.style.transition = anim ? `transform ${anim}ms cubic-bezier(.2,.7,.3,1)` : 'none';
  el.style.transform = x ? `translate3d(${x}px,0,0)` : '';
}
function swipeMove(dx) {
  const dir = dx < 0 ? 1 : -1;
  const it = neighbourItem(dir);
  if (!it) dx *= 0.3; // rubber band at the end of the list
  $('#tile').classList.add('hidden');
  setX(canvas, dx);
  if (S.peeking) setX(peekCur, dx);
  if (it) {
    if (peek.dataset.id !== it.id) { peek.src = peekSrc(it.id); peek.dataset.id = it.id; }
    peek.classList.remove('hidden');
    peek.dataset.dir = dir;
    setX(peek, dx + dir * (stage.clientWidth + SWIPE_GAP));
  } else peek.classList.add('hidden');
}
function swipeCancel() {
  setX(canvas, 0, 220);
  if (S.peeking) setX(peekCur, 0, 220);
  if (!peek.classList.contains('hidden')) {
    setX(peek, +peek.dataset.dir * (stage.clientWidth + SWIPE_GAP), 220);
    setTimeout(() => { if (!S.peeking) peek.classList.add('hidden'); }, 230);
  }
}
function swipeCommit(dir) {
  const w = stage.clientWidth + SWIPE_GAP;
  // the photo still loading must not finish now (it would show up again for a moment)
  S.openToken = Symbol();
  quickBadge(false);
  S.peeking = true;
  setX(canvas, -dir * w, 240);
  if (!peekCur.classList.contains('hidden')) setX(peekCur, -dir * w, 240);
  setX(peek, 0, 240);
  stage.classList.add('peeking');
  setTimeout(() => {
    canvas.style.visibility = 'hidden';
    setX(canvas, 0);
    // the neighbour that slid in becomes the photo being opened
    if (peekCur.dataset.id !== peek.dataset.id) { peekCur.src = peek.src; peekCur.dataset.id = peek.dataset.id; }
    setX(peekCur, 0);
    peekCur.classList.remove('hidden');
    peek.classList.add('hidden');
    setX(peek, 0);
    neighbour(dir);
  }, 250);
  clearTimeout(S.peekTimer);
  S.peekTimer = setTimeout(() => { if (S.peeking) endPeek(); }, 15000); // safety net
}
/** show Immich's ready-made preview at once while the editable photo loads */
function showInstant(id) {
  S.peeking = true;
  canvas.style.visibility = 'hidden';
  $('#tile').classList.add('hidden');
  stage.classList.add('peeking');
  setX(peekCur, 0);
  if (peekCur.dataset.id !== id) { peekCur.src = peekSrc(id); peekCur.dataset.id = id; }
  peekCur.classList.remove('hidden');
}
function endPeek() {
  clearTimeout(S.peekTimer);
  if (!S.peeking && peek.classList.contains('hidden') && peekCur.classList.contains('hidden')) return;
  S.peeking = false;
  canvas.style.visibility = '';
  setX(canvas, 0);
  stage.classList.remove('peeking');
  for (const p of [peek, peekCur]) { p.classList.add('hidden'); setX(p, 0); }
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', pointerEnd);
stage.addEventListener('dblclick', (e) => {
  if (!S.px || S.tool || performance.now() - (S.lastTouch || 0) < 1000) return;
  toggleZoom(e);
});
stage.addEventListener('contextmenu', (e) => { if (S.lastTouch && performance.now() - S.lastTouch < 1500) e.preventDefault(); });
// ---------------------------------------------------------------- filmstrip
/**
 * A strip of the photos before and after the current one at the bottom of the viewer and the
 * editor (folds away; the choice is kept). A click opens that photo in the same view; near the end
 * of the list the next page is loaded.
 */
const filmstrip = (() => {
  const WIN = 40; // photos shown on each side
  const box = h('div', { id: 'filmstrip', class: 'filmstrip' });
  const head = h('button', { class: 'fs-head', type: 'button', 'aria-expanded': 'false', title: 'Filmstreifen ein-/ausklappen (F)' });
  head.innerHTML = '<svg viewBox="0 0 24 24" class="fs-chev"><path d="M6 15l6-6 6 6"/></svg><span class="fs-title">Filmstreifen</span>';
  const strip = h('div', { class: 'fs-strip', role: 'listbox', 'aria-label': 'Fotos' });
  box.append(head, strip);
  // the stage's own gestures (swipe, pan, zoom) stay out of the strip
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'wheel', 'dblclick', 'mousedown', 'contextmenu']) {
    box.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  }
  head.addEventListener('click', () => { settings.filmstrip = !settings.filmstrip; storeSettings(); render(true); });
  let key = '';
  const where = () => (S.view === 'viewer' ? 'viewer' : S.view === 'develop' ? 'develop' : null);
  const list = (v) => (v === 'develop' ? S.lib.items.filter((a) => !a.video) : vItems());
  const current = (v) => (v === 'viewer' ? [S.vid, S.vAnchor] : [S.id, S.openedVia]);
  function open(v, items, j) {
    const a = items[j];
    if (v === 'viewer') replaceHash(`#/view/${a.id}`);
    else {
      const i = items.findIndex((x) => current(v).includes(x.id));
      S.navDir = j < i ? -1 : 1; S.openedVia = null;
      location.hash = `#/edit/${a.id}`;
    }
  }
  function render(force) {
    const v = where();
    if (!v) return;
    const stage = v === 'viewer' ? $('#v-stage') : $('#stage');
    if (box.parentNode !== stage) stage.append(box);
    const on = !!settings.filmstrip;
    const items = list(v);
    box.classList.toggle('open', on);
    box.classList.toggle('hidden', items.length < 2);
    // the photo leaves room for the strip (it never covers the photo)
    const fh = items.length >= 2 ? (on ? null : 25) : 0;
    const setH = (px) => {
      if (stage.style.getPropertyValue('--fs-h') === `${px}px`) return;
      stage.style.setProperty('--fs-h', `${px}px`);
      if (v === 'viewer') vLayout(); else { layout(); draw(); }
    };
    if (fh != null) setH(fh); else requestAnimationFrame(() => setH(Math.round(box.getBoundingClientRect().height)));
    for (const st of ['#v-stage', '#stage']) if ($(st) !== stage) $(st).style.setProperty('--fs-h', '0px');
    head.setAttribute('aria-expanded', String(on));
    head.title = on ? 'Filmstreifen einklappen (F)' : 'Filmstreifen: vorherige und nächste Fotos zeigen (F)';
    const cur = current(v);
    const i = items.findIndex((a) => cur.includes(a.id));
    const k = JSON.stringify([v, on, cur, i, items.length, items[Math.max(0, i - WIN)]?.id]);
    if (k === key && !force) return;
    const first = !strip.childElementCount;
    key = k;
    strip.replaceChildren();
    if (!on || i < 0) return;
    for (let j = Math.max(0, i - WIN); j < Math.min(items.length, i + WIN + 1); j++) {
      const a = items[j], here = j === i;
      strip.append(h('button', { class: 'fs-item' + (here ? ' current' : '') + (a.video ? ' video' : ''), type: 'button', role: 'option', 'data-id': a.id,
        'aria-selected': here ? 'true' : 'false', title: a.name || a.originalFileName || '', onclick: () => { if (!here) open(v, items, j); } },
      h('img', { src: `/api/thumb/${a.id}`, alt: '', loading: 'lazy', draggable: 'false' })));
    }
    requestAnimationFrame(() => centerIn(strip, strip.querySelector('.current'), first || force ? 'auto' : 'smooth'));
    // near the end of what is loaded: the next page
    if (items.length - i < 12 && S.lib.next && !S.lib.loading) loadGrid(false).then(() => render()).catch(() => {});
  }
  return { render, toggle: () => head.click() };
})();
function neighbourItem(dir) {
  const items = S.lib.items.filter((a) => !a.video);
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  return i >= 0 ? items[i + dir] || null : null;
}
function neighbour(dir) {
  const items = S.lib.items.filter((a) => !a.video);
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  const j = i + dir;
  if (i >= 0 && j >= 0 && j < items.length) { S.navDir = dir; S.openedVia = null; location.hash = `#/edit/${items[j].id}`; }
  else if (i >= 0) toast(dir > 0 ? 'Letztes Foto der Liste.' : 'Erstes Foto der Liste.', { ms: 1500 });
}
function toggleZoom(e) {
  if (S.zoom === 'fit') {
    const a = e ? eventToOut(e) : [0.5, 0.5, 0.5, 0.5];
    S.center = [a[0], a[1]];
    setZoom(1 / (window.devicePixelRatio || 1));
  } else setZoom('fit');
}
$('#btn-fit').addEventListener('click', () => setZoom('fit'));
$('#btn-100').addEventListener('click', () => setZoom(1 / (window.devicePixelRatio || 1)));

// ====================================================================== recipe changes / history
function onChange() { angleWatcher(); draw(); updateAutoButtons(); updateDiscard(); }
const GEO_LABELS = new Set(['Winkel', 'Vertikal', 'Horizontal', 'Drehen', 'Seitenverhältnis', 'Skalieren', 'X-Versatz', 'Y-Versatz', 'Upright']);
function rememberCrop() {
  if (S.recipe) { angleWatcher.baseCrop = S.recipe.geometry.crop.slice(); angleWatcher.baseFor = S.id; }
}
function commit(label) {
  if (!GEO_LABELS.has(label)) rememberCrop();
  pushHistory(label);
  saveDraftSoon();
}
function pushHistory(label) {
  const snap = clone(S.recipe);
  const cur = S.history[S.hIndex];
  if (cur && cur.target === S.target && JSON.stringify(cur.recipe) === JSON.stringify(snap)) return;
  S.history = S.history.slice(0, S.hIndex + 1);
  // merge consecutive edits of the same control
  if (cur && cur.label === label && S.hIndex > 0 && performance.now() - cur.t < 1500) S.history.pop();
  S.history.push({ label, recipe: snap, target: S.target, t: performance.now() });
  if (S.history.length > 200) S.history.shift();
  S.hIndex = S.history.length - 1;
  renderHistory();
}
function gotoHistory(i) {
  if (i < 0 || i >= S.history.length) return;
  S.hIndex = i;
  S.recipe = clone(S.history[i].recipe);
  const tgt = S.history[i].target;
  if (tgt !== undefined && tgt !== S.target) { S.target = tgt; renderVersions(); }
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  refreshControls(); renderHistory(); layout(); draw(); saveDraftSoon();
}
function renderHistory() {
  const ul = $('#history'); ul.innerHTML = '';
  S.history.forEach((e, i) => {
    const li = h('li', { class: i === S.hIndex ? 'current' : i > S.hIndex ? 'future' : '' }, e.label);
    li.addEventListener('click', () => gotoHistory(i));
    ul.prepend(li);
  });
  updateDiscard();
  $('#btn-undo').disabled = S.hIndex <= 0;
  $('#btn-redo').disabled = S.hIndex >= S.history.length - 1;
  updateAutoButtons();
}
$('#btn-undo').addEventListener('click', () => gotoHistory(S.hIndex - 1));
$('#btn-redo').addEventListener('click', () => gotoHistory(S.hIndex + 1));

// what the photo is without unsaved changes: the saved version, else XMP start settings, else defaults
// the label of start settings from a sidecar: XMP, AAE (Apple Photos) or both
const presetLabel = (i = S.info) => ({ AAE: 'AAE', 'XMP+AAE': 'XMP/AAE' }[i?.presetKind] || 'XMP');
function baseRecipe() {
  return targetVersion()?.recipe || (!(S.info?.versions || []).length && S.info?.preset) || null;
}
function isUnchanged(rec = S.recipe) {
  const base = baseRecipe();
  return JSON.stringify(base ? mergeRecipe(base, S.mode) : defaultRecipe(S.mode)) === JSON.stringify(rec);
}
/** what is kept as the draft: the recipe - but where the automatic goes to the denoised version (nrGo),
 *  the original stays as it was before it */
function draftRecipe() {
  if (!nrWaits(S.id)) return S.recipe;
  const r = clone(S.recipe);
  autoPut(r, S.autoUndo.before);
  return r;
}
function saveDraftNow() {
  if (!S.id || !S.recipe || !S.px) return Promise.resolve();
  const rec = draftRecipe(), unchanged = isUnchanged(rec);
  const id = S.id;
  return api(`/api/draft/${id}`, { method: 'PUT', keepalive: true, json: { recipe: unchanged ? null : rec, editId: S.target } })
    .then(() => markDrafts([id, S.openedVia].filter(Boolean), !unchanged)).catch(() => {});
}
const saveDraftSoon = debounce(saveDraftNow, 1200);

/** Leaving a photo (next photo, library …): keep the draft and, with
 *  "automatisch speichern", hand it to the background save queue. */
function leaveAsset() {
  quickBadge(false);
  if (!S.id || !S.recipe || !S.px || S.saving) return;
  const id = S.id;
  const dirty = !isUnchanged(draftRecipe());
  const done = saveDraftNow();
  if (dirty && settings.autosave) {
    S.reload = id; // reopen fresh after the background save
    captureLook([S.openedVia || id], id);
    jobs.hold([id]);
    done.then(() => jobs.add([id], true));
  }
}

// ====================================================================== controls
const controls = []; // { path, refresh() }
const controlsByPath = {};
const panelsEl = $('#panels');

function fmtNum(v, step) {
  const d = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const s = Number(v).toFixed(d);
  return v > 0 && !s.startsWith('+') ? `+${s}` : s;
}

function slider(path, label, min, max, step = 1, opts = {}) {
  const def = () => opts.def ?? getPath(defaultRecipe(S.mode), path);
  const range = h('input', { type: 'range', min, max, step });
  const val = h('input', { type: 'text', class: 'val' });
  const lab = h('label', { title: 'Doppelklick: zurücksetzen' }, label);
  const row = h('div', { class: 'slider' }, lab, range, val);
  const ctl = { path, refresh, row, local: !!opts.local };
  row.__ctl = ctl;
  if (opts.track) range.style.setProperty('--track', opts.track);
  const fmt = opts.fmt || ((v) => (opts.signed === false ? String(Math.round(v * 100) / 100) : fmtNum(v, step)));
  const set = (v, label2) => {
    setPath(S.recipe, path, v);
    ctl.refresh();
    onChange();
    if (label2) commit(label2);
  };
  range.addEventListener('input', () => set(parseFloat(range.value)));
  range.addEventListener('change', () => commit(label));
  const reset = () => set(def(), `${label} zurückgesetzt`);
  lab.addEventListener('dblclick', reset);
  range.addEventListener('dblclick', reset);
  val.addEventListener('focus', () => val.select());
  val.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.stopPropagation(); val.blur(); }
    if (e.key === 'Escape') { e.stopPropagation(); refresh(); val.blur(); }
  });
  val.addEventListener('change', () => {
    const v = parseFloat(val.value.replace(',', '.'));
    if (Number.isFinite(v)) set(clamp(v, opts.hardMin ?? min, opts.hardMax ?? max), label); else refresh();
  });
  // Mobile: drag horizontally anywhere on the row (relative, like a jog wheel);
  // vertical drags scroll the sheet; double-tap resets.
  let lastTap = 0;
  row.addEventListener('pointerdown', (e) => {
    if (!(S.mobile || e.pointerType === 'touch') || !S.recipe || e.target === val || (!S.mobile && e.target === range)) return;
    const st = { id: e.pointerId, x: e.clientX, y: e.clientY, v: getPath(S.recipe, path), w: S.mobile ? range.getBoundingClientRect().width || row.clientWidth : Math.max(320, row.clientWidth * 1.5), moved: false };
    const move = (ev) => {
      if (ev.pointerId !== st.id) return;
      const dx = ev.clientX - st.x;
      if (!st.moved) {
        if (Math.abs(dx) < 6 || Math.abs(ev.clientY - st.y) > Math.abs(dx)) return;
        st.moved = true; row.classList.add('dragging');
        try { row.setPointerCapture(st.id); } catch { /* ignore */ }
      }
      const v = clamp(Math.round((st.v + (dx / st.w) * (max - min)) / step) * step, Math.min(min, st.v), Math.max(max, st.v));
      set(+v.toFixed(4));
    };
    const end = (ev) => {
      if (ev.pointerId !== st.id) return;
      row.removeEventListener('pointermove', move);
      row.removeEventListener('pointerup', end);
      row.removeEventListener('pointercancel', end);
      row.classList.remove('dragging');
      if (st.moved) { commit(label); return; }
      if (ev.type !== 'pointerup') return;
      const now = performance.now();
      if (now - lastTap < 320) { lastTap = 0; reset(); } else lastTap = now;
    };
    row.addEventListener('pointermove', move);
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
  });
  function refresh() {
    if (!S.recipe) return;
    let v;
    try { v = getPath(S.recipe, path); } catch { return; }
    if (v === undefined) return;
    range.value = v;
    if (document.activeElement !== val) val.value = fmt(v);
    row.classList.toggle('changed', Math.abs(v - def()) > 1e-9);
    if (opts.onRefresh) opts.onRefresh(v, range);
  }
  controls.push(ctl);
  if (!opts.local) controlsByPath[path] = ctl;
  return row;
}

function refreshControls() {
  for (let i = controls.length - 1; i >= 0; i--) if (controls[i].local && !controls[i].row.isConnected) controls.splice(i, 1);
  controls.forEach((c) => c.refresh());
  renderHistory();
  if (curveUI) curveUI.draw();
}

function panelDefaultOpen(id) {
  const open = localStorage.getItem('panel-' + id);
  return open === null ? id === 'basic' || id === 'crop' : open === '1';
}
/** tag an element with the mobile categories it belongs to */
const M = (el, cats) => { el.dataset.m = cats; return el; };
function panel(id, title, body, actions) {
  const d = h('details', { class: 'panel', 'data-pid': id, open: S.mobile || panelDefaultOpen(id) },
    h('summary', {}, title, actions ? h('span', { class: 'sum-actions', onclick: (e) => e.stopPropagation() }, actions) : null),
    h('div', { class: 'panel-body' }, body));
  d.addEventListener('toggle', () => { if (!S.mobile) localStorage.setItem('panel-' + id, d.open ? '1' : '0'); });
  return d;
}

function tabs(names, onSelect, initial = 0) {
  const wrap = h('div', { class: 'tabs' });
  const btns = names.map((n, i) => {
    const b = h('button', { class: i === initial ? 'active' : '' }, n);
    b.addEventListener('click', () => { btns.forEach((x) => x.classList.remove('active')); b.classList.add('active'); onSelect(i); });
    wrap.append(b);
    return b;
  });
  return wrap;
}

function resetGroupNow(paths, label) {
  const d = defaultRecipe(S.mode);
  paths.forEach((p) => setPath(S.recipe, p, clone(getPath(d, p))));
  refreshControls(); layout(); draw(); commit(label);
}
function resetGroup(paths, label) {
  return h('button', {
    class: 'small', title: 'Bereich zurücksetzen', onclick: (e) => { e.preventDefault(); resetGroupNow(paths, label); },
  }, '↺');
}

/** checkbox bound to a recipe path */
function check(path, label, after, isLocal = false) {
  const box = h('input', { type: 'checkbox' });
  const row = h('label', { class: 'check-row' }, box, h('span', {}, label));
  const ctl = { path, row, local: isLocal, refresh: () => { if (S.recipe) { try { box.checked = !!getPath(S.recipe, path); } catch { /* gone */ } } } };
  row.__ctl = ctl;
  box.addEventListener('change', () => {
    setPath(S.recipe, path, box.checked);
    onChange(); commit(`${label}: ${box.checked ? 'an' : 'aus'}`);
    after?.();
  });
  controls.push(ctl);
  if (!isLocal) controlsByPath[path] = ctl;
  return row;
}

// ---------------------------------------------------------------- lens profile (lensfun, from the server)
async function loadLens() {
  const id = S.id, px = S.px;
  if (!id || !px) return;
  const lensId = S.recipe.lens.lensId || '';
  const key = `${id}:${lensId}`;
  if (S.lensKey === key && S.lens) { renderLensInfo(); return; }
  try {
    const res = await api(`/api/lens/${id}?${new URLSearchParams({ w: px.fullW || px.w, h: px.fullH || px.h, lensId })}`);
    if (S.id !== id) return;
    S.lens = res; S.lensKey = key;
    R.setLens(res.profile);
    renderLensInfo();
    draw();
  } catch (e) { S.lens = { error: e.message }; renderLensInfo(); }
}
function renderLensInfo() {
  const el = $('#lens-info');
  if (!el) return;
  el.innerHTML = '';
  const L = S.lens;
  if (!L) { el.textContent = 'Objektivdaten werden geladen…'; return; }
  if (L.error || L.available === false) { el.textContent = L.error || 'Die Objektivdatenbank (lensfun) ist auf dem Server nicht verfügbar.'; return; }
  const p = L.profile;
  const pick = h('a', { href: '#' }, p ? 'anderes Objektiv…' : 'Objektiv wählen…');
  pick.addEventListener('click', (e) => { e.preventDefault(); lensPicker(); });
  if (p) {
    const what = [p.distortion && 'Verzeichnung', p.tca && 'Farbsäume', p.vignetting && 'Vignettierung'].filter(Boolean).join(', ');
    el.append(h('div', {}, h('b', {}, p.lens), S.recipe.lens.lensId ? ' (gewählt)' : ' (erkannt)'), h('div', {}, `${Math.round(p.focal)} mm · f/${p.aperture} · Profil für ${what}`), pick);
  } else {
    el.append(h('div', {}, L.exifLens ? `Kein Profil für „${L.exifLens}“ gefunden.` : 'Kein Objektiv in den Aufnahmedaten.'), pick);
  }
}
function lensPicker() {
  const input = h('input', { type: 'search', placeholder: 'Objektiv suchen, z. B. „24-105 f/4“' });
  const list = h('ul', { class: 'list pick-list' });
  const run = debounce(async () => {
    const res = await api(`/api/lens-search?q=${encodeURIComponent(input.value)}`).catch(() => []);
    list.innerHTML = '';
    for (const l of res) {
      const li = h('li', {}, l.name);
      li.addEventListener('click', () => {
        modal(null);
        S.recipe.lens.lensId = l.id; S.recipe.lens.profile = true;
        refreshControls(); commit('Objektiv gewählt'); loadLens();
      });
      list.append(li);
    }
    if (!res.length && input.value.trim().length >= 2) list.append(h('li', { class: 'muted' }, 'Nichts gefunden'));
  }, 250);
  input.addEventListener('input', run);
  const auto = h('button', { class: 'small', onclick: () => { modal(null); S.recipe.lens.lensId = null; refreshControls(); commit('Objektiv: automatisch'); loadLens(); } }, 'Automatisch erkennen');
  modal([h('div', { class: 'lens-pick' }, h('h3', {}, 'Objektivprofil wählen'), input, list,
    h('div', { class: 'btnrow' }, auto, h('span', { style: 'flex:1' }), h('button', { onclick: () => modal(null) }, 'Abbrechen')))]);
  setTimeout(() => input.focus(), 50);
}
async function runUpright(mode) {
  if (!S.id) return;
  const names = { auto: 'Auto', level: 'Ebene', vertical: 'Vertikal', full: 'Voll' };
  toast('Linien werden gesucht…', { ms: 1500 });
  try {
    const res = await api(`/api/upright/${S.id}`, { method: 'POST', json: { recipe: S.recipe, mode } });
    const g = S.recipe.geometry;
    g.persp = { ...g.persp, v: res.v, h: res.h };
    g.angle = res.angle;
    g.constrain = true;
    angleWatcher.last = null;
    refreshControls(); onChange(); commit('Upright');
    toast(`Upright „${names[mode]}“: ${res.lines} Linien ausgewertet`, { ms: 2000 });
  } catch (e) { toast('Upright: ' + e.message, { error: true }); }
}

/** RAW profile: the camera look (fitted to the camera's own JPEG) or neutral */
function lookRow() {
  const opts = [['camera', 'Kamera', 'Wie das JPEG der Kamera: Helligkeit, Kontrast und Farbigkeit aus dem eingebetteten Kamerabild abgeleitet'],
    ['neutral', 'Neutral', 'Neutrale Entwicklung ohne Kamera-Look']];
  const btns = opts.map(([v, label, title]) => h('button', { class: 'small', title, onclick: () => {
    if ((S.recipe.look || 'camera') === v) return;
    S.recipe.look = v; refreshControls(); draw(); commit('Profil: ' + label);
  } }, label));
  const row = h('div', { class: 'sub look-row', 'data-m': 'color' }, 'Profil', h('span', { class: 'row gap' }, ...btns));
  controls.push({ row, refresh() {
    row.hidden = !(S.mode === 'raw' && S.px && S.px.look);
    btns.forEach((b, i) => b.classList.toggle('on', (S.recipe.look || 'camera') === opts[i][0]));
  } });
  return row;
}

function buildPanels() {
  // ------------------------------------------------ basic
  const wbRow = h('div', { class: 'sub', 'data-m': 'color' }, 'Weißabgleich', h('span', { class: 'row gap' },
    h('button', { class: 'small', id: 'btn-wb', title: 'Pipette: neutrale Stelle anklicken (W)', onclick: () => setTool(S.tool === 'wb' ? null : 'wb') }, '⌖ Pipette'),
    h('button', { class: 'small', title: 'Automatischer Weißabgleich', onclick: autoWB }, 'Auto'),
    h('button', { class: 'small', title: 'Wie Aufnahme', onclick: () => { S.recipe.temp = 0; S.recipe.tint = 0; refreshControls(); draw(); commit('Weißabgleich: wie Aufnahme'); } }, 'Wie Aufn.')));
  const basic = [
    lookRow(),
    wbRow,
    M(slider('temp', 'Temperatur', -100, 100, 1, { track: 'linear-gradient(90deg,#3d6fe0,#bbb,#e6b63a)', hardMin: -200, hardMax: 200 }), 'color'),
    M(slider('tint', 'Tönung', -100, 100, 1, { track: 'linear-gradient(90deg,#3fbf50,#bbb,#d64fb0)', hardMin: -200, hardMax: 200 }), 'color'),
    h('div', { class: 'sub', 'data-m': 'light' }, 'Tonwert', h('span', { class: 'sub-acts' },
      // clipping in the photo: also on the phone, where there is no histogram
      h('button', { class: 'small clip-btn' + (S.clip ? ' on' : ''), onclick: () => toggleClip(3), title: 'Im Foto zeigen: ausgefressene Lichter rot, nur einzelne Farbkanäle am Anschlag orange, abgesoffene Tiefen blau (J)' }, '◭ Clipping'),
      h('span', { class: 'auto-split' },
        h('button', { class: 'small auto-btn', onclick: () => { if (autoTone() === 'undone') toast('Automatik zurückgenommen.', { ms: 1500 }); }, title: 'Automatische Korrektur' }, 'Auto'),
        h('button', { class: 'small auto-more', title: 'Auto-Profil wählen oder anlegen', 'aria-label': 'Auto-Profile', onclick: (e) => ($('#auto-menu') ? closeAutoMenu() : openAutoMenu(e.currentTarget)) }, '▾')))),
    ...['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'].map((k, i) => M(slider(k, ['Belichtung', 'Kontrast', 'Lichter', 'Tiefen', 'Weiß', 'Schwarz'][i], k === 'exposure' ? -5 : -100, k === 'exposure' ? 5 : 100, k === 'exposure' ? 0.01 : 1), 'light')),
    h('div', { class: 'sub', 'data-m': 'effects' }, 'Präsenz'),
    M(slider('texture', 'Struktur', -100, 100), 'effects'),
    M(slider('clarity', 'Klarheit', -100, 100), 'effects'),
    M(slider('dehaze', 'Dunst entf.', -100, 100), 'effects'),
    h('div', { class: 'sub m-only', 'data-m': 'color' }, 'Präsenz'),
    M(slider('vibrance', 'Dynamik', -100, 100), 'color'),
    M(slider('saturation', 'Sättigung', -100, 100), 'color'),
  ];
  panelsEl.append(M(panel('basic', 'Grundeinstellungen', basic,
    resetGroup(['temp', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'texture', 'clarity', 'dehaze', 'vibrance', 'saturation'], 'Grundeinstellungen zurückgesetzt')), 'light color effects'));

  // ------------------------------------------------ tone curve
  const curveCanvas = h('canvas', { id: 'curve', width: 600, height: 600 });
  const curveBody = [
    tabs(['RGB', 'Rot', 'Grün', 'Blau'], (i) => { curveUI.channel = ['master', 'r', 'g', 'b'][i]; curveUI.draw(); }),
    h('div', { class: 'curve-wrap' }, curveCanvas),
    h('div', { class: 'hint d-only' }, 'Klicken: Punkt hinzufügen · Ziehen: verschieben · Doppelklick oder herausziehen: entfernen'),
    h('div', { class: 'hint m-only' }, 'Tippen: Punkt hinzufügen · Ziehen: verschieben · aus dem Feld ziehen: entfernen'),
  ];
  panelsEl.append(M(panel('curve', 'Gradationskurve', [...curveBody, h('div', { class: 'btnrow m-only' }, h('button', { class: 'small', onclick: () => { S.recipe.curve = defaultRecipe(S.mode).curve; refreshControls(); draw(); commit('Kurve zurückgesetzt'); } }, 'Kurve zurücksetzen'))], resetGroup(['curve'], 'Kurve zurückgesetzt')), 'curve'));
  curveUI = makeCurveEditor(curveCanvas);

  // ------------------------------------------------ HSL
  const hslGroups = ['hue', 'sat', 'lum'].map((k) => h('div', { class: k === 'hue' ? '' : 'hidden' },
    HSL_NAMES.map((n, i) => slider(`hsl.${k}.${i}`, n, -100, 100, 1, {
      track: k === 'hue'
        ? `linear-gradient(90deg, ${HSL_COLORS[(i + 7) % 8]}, ${HSL_COLORS[i]}, ${HSL_COLORS[(i + 1) % 8]})`
        : k === 'sat' ? `linear-gradient(90deg, #777, ${HSL_COLORS[i]})` : `linear-gradient(90deg, #111, ${HSL_COLORS[i]}, #eee)`,
    }))));
  panelsEl.append(M(panel('hsl', 'HSL / Farbe', [
    tabs(['Farbton', 'Sättigung', 'Luminanz'], (i) => hslGroups.forEach((g, j) => g.classList.toggle('hidden', i !== j))),
    ...hslGroups,
  ], resetGroup(['hsl'], 'HSL zurückgesetzt')), 'mix'));

  // ------------------------------------------------ colour grading
  const zones = [['shadows', 'Schatten'], ['midtones', 'Mitteltöne'], ['highlights', 'Lichter'], ['global', 'Global']];
  const rainbow = 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)';
  const zoneGroups = zones.map(([z], zi) => h('div', { class: zi === 0 ? '' : 'hidden' },
    slider(`grading.${z}.h`, 'Farbton', 0, 360, 1, { track: rainbow, signed: false, onRefresh: () => controlsByPath[`grading.${z}.s`]?.refresh() }),
    slider(`grading.${z}.s`, 'Sättigung', 0, 100, 1, {
      signed: false,
      onRefresh: (v, range) => range.style.setProperty('--track', `linear-gradient(90deg,#777,hsl(${getPath(S.recipe, `grading.${z}.h`)},80%,55%))`),
    }),
    slider(`grading.${z}.l`, 'Luminanz', -100, 100),
  ));
  panelsEl.append(M(panel('grading', 'Color Grading', [
    tabs(zones.map((z) => z[1]), (i) => zoneGroups.forEach((g, j) => g.classList.toggle('hidden', i !== j))),
    ...zoneGroups,
    h('div', { class: 'sub' }, 'Bereiche'),
    slider('grading.blending', 'Überblendung', 0, 100, 1, { signed: false }),
    slider('grading.balance', 'Abgleich', -100, 100),
  ], resetGroup(['grading'], 'Color Grading zurückgesetzt')), 'grading'));

  // ------------------------------------------------ detail
  panelsEl.append(M(panel('detail', 'Details', [
    h('div', { class: 'hint' }, 'Die Vorschau zeigt das Schärfen angenähert; exakt (und mit Rauschreduzierung) wird es auf dem Server in voller Auflösung berechnet: in der 1:1-Ansicht und im Export.'),
    h('div', { class: 'sub' }, 'Schärfen', h('button', { class: 'small', onclick: () => setZoom(1 / (window.devicePixelRatio || 1)) }, '1:1 ansehen')),
    slider('sharpen.amount', 'Betrag', 0, 150, 1, { signed: false }),
    slider('sharpen.radius', 'Radius', 0.5, 3, 0.1, { signed: false }),
    slider('sharpen.masking', 'Maskieren', 0, 100, 1, { signed: false }),
    h('div', { class: 'sub' }, 'Rauschreduzierung', h('button', { class: 'small', title: 'KI-Rauschentfernung: neues DNG in Immich',
      onclick: () => S.id && denoiseDialog([S.id], { current: true }) }, 'KI-Entrauschen…')),
    slider('nr.luma', 'Luminanz', 0, 100, 1, { signed: false }),
    slider('nr.color', 'Farbe', 0, 100, 1, { signed: false }),
  ], resetGroup(['sharpen', 'nr'], 'Details zurückgesetzt')), 'detail'));

  // ------------------------------------------------ effects
  panelsEl.append(M(panel('effects', 'Effekte', [
    h('div', { class: 'sub' }, 'Vignettierung'),
    slider('vignette.amount', 'Betrag', -100, 100),
    slider('vignette.midpoint', 'Mittelpunkt', 0, 100, 1, { signed: false }),
    slider('vignette.feather', 'Weiche Kante', 0, 100, 1, { signed: false }),
    h('div', { class: 'sub' }, 'Körnung'),
    slider('grain.amount', 'Stärke', 0, 100, 1, { signed: false }),
    slider('grain.size', 'Größe', 0, 100, 1, { signed: false }),
  ], resetGroup(['vignette', 'grain'], 'Effekte zurückgesetzt')), 'effects'));

  // ------------------------------------------------ lens blur (bokeh)
  panelsEl.append(M(panel('lensblur', 'Objektivunschärfe', [
    h('div', { class: 'btnrow' },
      h('button', { class: 'small', id: 'btn-focus', title: 'Fokuspunkt ins Bild klicken', onclick: () => { if (!(S.recipe.lensBlur.amount > 0)) { S.recipe.lensBlur.amount = 50; refreshControls(); commit('Objektivunschärfe'); } loadDepth(true); setTool(S.tool === 'focus' ? null : 'focus'); } }, '⌖ Fokus'),
      h('button', { class: 'small', id: 'btn-depth', title: 'Tiefenkarte anzeigen (hell = nah, grün = scharf)', onclick: () => { S.depthReveal = null; S.showDepth = !S.showDepth; if (S.showDepth) loadDepth(true); updateToolButtons(); draw(); } }, 'Tiefe')),
    h('div', { id: 'lb-info', class: 'hint' }),
    slider('lensBlur.amount', 'Unschärfe', 0, 100, 1, { signed: false }),
    slider('lensBlur.focus', 'Fokusebene', 0, 100, 0.1, { signed: false }),
    slider('lensBlur.range', 'Fokusbereich', 0, 100, 1, { signed: false }),
    slider('lensBlur.boost', 'Bokeh-Lichter', 0, 100, 1, { signed: false }),
  ], resetGroup(['lensBlur'], 'Objektivunschärfe zurückgesetzt')), 'effects'));
  renderLbInfo();

  // ------------------------------------------------ masks + spot removal
  panelsEl.append(M(panel('masks', 'Masken', [local.masksBox]), 'masks'));
  panelsEl.append(M(panel('spots', 'Reparieren', [local.spotsBox]), 'heal'));

  // ------------------------------------------------ lens corrections
  panelsEl.append(M(panel('lens', 'Objektivkorrekturen', [
    check('lens.profile', 'Profilkorrektur aktivieren', () => loadLens()),
    h('div', { id: 'lens-info', class: 'hint' }),
    slider('lens.distortion', 'Verzeichnung', 0, 200, 1, { signed: false }),
    slider('lens.vignette', 'Vignettierung', 0, 200, 1, { signed: false }),
    check('lens.ca', 'Chromatische Aberration entfernen'),
    h('div', { class: 'sub' }, 'Manuell'),
    slider('lens.manual', 'Verzeichnung', -100, 100),
    slider('lens.manualVig', 'Vignettierung', -100, 100),
    slider('lens.fringeR', 'Rot/Cyan-Saum', -100, 100),
    slider('lens.fringeB', 'Blau/Gelb-Saum', -100, 100),
  ], resetGroup(['lens'], 'Objektivkorrektur zurückgesetzt')), 'optics'));

  // ------------------------------------------------ transform (perspective)
  const up = (mode, label) => h('button', { class: 'small', title: label, onclick: () => runUpright(mode) }, label);
  panelsEl.append(M(panel('transform', 'Transformieren', [
    h('div', { class: 'btnrow wrap' }, up('auto', 'Auto'), up('level', 'Ebene'), up('vertical', 'Vertikal'), up('full', 'Voll'),
      h('button', { class: 'small', title: 'Transformation zurücksetzen', onclick: () => resetGroupNow(['geometry.persp'], 'Transformieren zurückgesetzt') }, 'Aus')),
    slider('geometry.persp.v', 'Vertikal', -100, 100),
    slider('geometry.persp.h', 'Horizontal', -100, 100),
    slider('geometry.angle', 'Drehen', -45, 45, 0.1),
    slider('geometry.persp.aspect', 'Seitenverhältnis', -100, 100),
    slider('geometry.persp.scale', 'Skalieren', 50, 150, 1, { signed: false }),
    slider('geometry.persp.x', 'X-Versatz', -100, 100, 0.1),
    slider('geometry.persp.y', 'Y-Versatz', -100, 100, 0.1),
    check('geometry.constrain', 'Zuschnitt beschränken', () => { angleWatcher.last = null; angleWatcher(); }),
    h('div', { class: 'hint' }, '„Auto“ sucht gerade Linien (Gebäude, Horizont) und richtet sie aus.'),
  ], resetGroup(['geometry.persp'], 'Transformieren zurückgesetzt')), 'optics'));

  // ------------------------------------------------ crop
  const aspectSel = h('select', { id: 'aspect' },
    ...[['free', 'Frei'], ['orig', 'Original'], ['1', '1 : 1'], ['1.25', '4 : 5 / 5 : 4'], ['1.3333', '3 : 4 / 4 : 3'], ['1.5', '2 : 3 / 3 : 2'], ['1.7778', '9 : 16 / 16 : 9']]
      .map(([v, l]) => h('option', { value: v, selected: v === 'orig' ? '' : null }, l)));
  aspectSel.addEventListener('change', () => { S.aspectFor = S.id; applyAspect(); });
  panelsEl.append(M(panel('crop', 'Zuschneiden & Ausrichten', [
    h('div', { class: 'btnrow m-only' },
      h('button', { onclick: cancelCrop }, 'Abbrechen'),
      h('span', { style: 'flex:1' }),
      h('button', { onclick: () => { resetGroupNow(['geometry'], 'Zuschnitt zurückgesetzt'); } }, 'Zurücksetzen'),
      h('button', { class: 'primary', onclick: () => setCat(S.prevCat || 'light') }, 'Fertig')),
    h('div', { class: 'btnrow' },
      h('button', { id: 'btn-crop2', class: 'd-only', onclick: () => setTool(S.tool === 'crop' ? null : 'crop') }, 'Werkzeug'),
      h('button', { title: '90° links', onclick: () => rotate90(-1) }, '⟲'),
      h('button', { title: '90° rechts', onclick: () => rotate90(1) }, '⟳'),
      h('button', { title: 'Horizontal spiegeln', onclick: flipH }, '⇋'),
      h('button', { title: 'Hoch-/Querformat tauschen', onclick: swapAspect }, '⤢')),
    h('div', { class: 'row gap' }, h('span', { class: 'muted' }, 'Seitenverhältnis'), aspectSel),
    slider('geometry.angle', 'Winkel', -45, 45, 0.1, { onRefresh: () => {} }),
    h('div', { class: 'hint d-only' }, 'Im Werkzeug: Rahmen ziehen, Ecken/Kanten anpassen. Enter übernimmt, Esc bricht ab.'),
    h('div', { class: 'hint m-only' }, 'Foto im Rahmen verschieben, mit zwei Fingern hinein- und herauszoomen, an Ecken und Kanten ziehen. Für den Winkel waagerecht über den Regler wischen.'),
  ], resetGroup(['geometry'], 'Zuschnitt zurückgesetzt')), 'crop'));
}


// ====================================================================== curve editor
let curveUI = null;
function makeCurveEditor(cv) {
  const ui = { channel: 'master' };
  const g = cv.getContext('2d');
  const pts = () => S.recipe.curve[ui.channel];
  const toPx = ([x, y]) => [x * cv.width, (1 - y) * cv.height];
  const fromEv = (e) => {
    const r = cv.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
  };
  ui.draw = () => {
    if (!S.recipe) return;
    const W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    // histogram behind
    if (S.histLum) {
      const { r, g: gg, b, max } = S.histLum;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.beginPath(); g.moveTo(0, H);
      const N = r.length;
      for (let i = 0; i < N; i++) g.lineTo((i / (N - 1)) * W, H - Math.min(1, (r[i] + gg[i] + b[i]) / 3 / max) * H * 0.9);
      g.lineTo(W, H); g.fill();
    }
    g.strokeStyle = '#2c2c2c'; g.lineWidth = 2;
    for (let i = 1; i < 4; i++) {
      g.beginPath(); g.moveTo((i * W) / 4, 0); g.lineTo((i * W) / 4, H); g.stroke();
      g.beginPath(); g.moveTo(0, (i * H) / 4); g.lineTo(W, (i * H) / 4); g.stroke();
    }
    g.strokeStyle = '#444'; g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke();
    const col = { master: '#ddd', r: '#e05050', g: '#50c060', b: '#5080f0' }[ui.channel];
    // other channels faintly
    for (const ch of ['master', 'r', 'g', 'b']) {
      if (ch === ui.channel || isDefaultCurve(S.recipe.curve[ch])) continue;
      const lut = curveLut(S.recipe.curve[ch], 256);
      g.strokeStyle = { master: '#888', r: '#803030', g: '#307040', b: '#304880' }[ch]; g.lineWidth = 2;
      g.beginPath(); lut.forEach((y, i) => { const X = (i / 255) * W, Y = (1 - y) * H; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
    }
    const lut = curveLut(pts(), 256);
    g.strokeStyle = col; g.lineWidth = 3;
    g.beginPath(); lut.forEach((y, i) => { const X = (i / 255) * W, Y = (1 - y) * H; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
    for (const p of pts()) {
      const [X, Y] = toPx(p);
      g.fillStyle = '#111'; g.strokeStyle = col; g.lineWidth = 3;
      g.beginPath(); g.arc(X, Y, 9, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  };
  let dragI = -1, removed = false;
  const hit = (p) => {
    const r = cv.getBoundingClientRect();
    const tol = 12 / r.width;
    return pts().findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) < tol * 1.5);
  };
  cv.addEventListener('pointerdown', (e) => {
    const p = fromEv(e);
    let i = hit(p);
    if (i < 0) {
      const arr = pts();
      arr.push(p); arr.sort((a, b) => a[0] - b[0]);
      i = arr.indexOf(p);
    }
    dragI = i; removed = false;
    cv.setPointerCapture(e.pointerId);
    ui.draw(); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (dragI < 0) return;
    const arr = pts();
    const r = cv.getBoundingClientRect();
    const outside = e.clientX < r.left - 20 || e.clientX > r.right + 20 || e.clientY < r.top - 20 || e.clientY > r.bottom + 20;
    const p = fromEv(e);
    const isEnd = dragI === 0 || dragI === arr.length - 1;
    if (outside && !isEnd && arr.length > 2) { arr.splice(dragI, 1); dragI = -1; removed = true; ui.draw(); draw(); return; }
    const lo = dragI > 0 ? arr[dragI - 1][0] + 0.01 : 0;
    const hi = dragI < arr.length - 1 ? arr[dragI + 1][0] - 0.01 : 1;
    arr[dragI] = [clamp(p[0], lo, hi), p[1]];
    ui.draw(); draw();
  });
  const end = () => { if (dragI >= 0 || removed) commit('Gradationskurve'); dragI = -1; removed = false; };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', (e) => {
    const i = hit(fromEv(e));
    const arr = pts();
    if (i > 0 && i < arr.length - 1) { arr.splice(i, 1); ui.draw(); draw(); commit('Gradationskurve'); }
  });
  return ui;
}

// ====================================================================== tools
function setTool(t) {
  if (S.tool === 'crop' && t !== 'crop') commit('Zuschnitt');
  if (t === 'crop') { S.cropBackup = clone(S.recipe.geometry); syncAspect(); S.cropFill = S.mobile || coarse.matches; S.cropView = null; }
  S.tool = t;
  stage.classList.toggle('pick', t === 'wb' || t === 'focus');
  $('#overlay').classList.toggle('hidden', t !== 'crop');
  updateToolButtons();
  layout(); draw();
  local?.drawOverlay();
  local?.renderSpots();
}
function updateToolButtons() {
  $('#btn-crop').classList.toggle('active', S.tool === 'crop');
  $('#btn-crop2')?.classList.toggle('active', S.tool === 'crop');
  $('#btn-wb')?.classList.toggle('active', S.tool === 'wb');
  $('#btn-focus')?.classList.toggle('active', S.tool === 'focus');
  $('#btn-depth')?.classList.toggle('active', !!S.showDepth);
  $('#btn-masks')?.classList.toggle('active', S.tool === 'mask');
  $('#btn-heal')?.classList.toggle('active', S.tool === 'heal');
  $('#btn-before').classList.toggle('active', S.before);
  $('#before-badge').classList.toggle('hidden', !S.before);
}
$('#btn-crop').addEventListener('click', () => setTool(S.tool === 'crop' ? null : 'crop'));
$('#btn-masks').addEventListener('click', () => { setTool(S.tool === 'mask' ? null : 'mask'); openPanel('masks'); });
$('#btn-heal').addEventListener('click', () => { setTool(S.tool === 'heal' ? null : 'heal'); openPanel('spots'); });
function openPanel(pid) { const d = document.querySelector(`#panels details[data-pid="${pid}"]`); if (d && !S.mobile) { d.open = true; d.scrollIntoView({ block: 'nearest' }); } }
$('#btn-before').addEventListener('click', () => { S.before = !S.before; updateToolButtons(); draw(); });

// ---------------------------------------------------------------- white balance
function sampleSource(u, v, rad = 3) {
  const px = S.px;
  const cx = Math.round(u * px.w - 0.5), cy = Math.round(v * px.h - 0.5);
  const acc = [0, 0, 0]; let n = 0;
  for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
    if (x < 0 || y < 0 || x >= px.w || y >= px.h) continue;
    const i = (y * px.w + x) * 3;
    acc[0] += H2F[px.rgb[i]]; acc[1] += H2F[px.rgb[i + 1]]; acc[2] += H2F[px.rgb[i + 2]]; n++;
  }
  return n ? acc.map((a) => a / n) : null;
}
// ---------------------------------------------------------------- AI: remove objects, sky / subject masks
// Removals change the photo itself: the server applies them (LaMa) and sends
// the preview payload of the patched photo, which replaces the proxy.
function syncErase() {
  if (!S.recipe || !S.pxBase) return;
  const ops = S.recipe.erase || [];
  const want = ops.length ? JSON.stringify([S.id, ops, S.recipe.lens]) : '';
  if (want === S.eraseWant) return;
  S.eraseWant = want;
  clearTimeout(S.eraseTimer);
  const seq = ++S.eraseSeq;
  if (!want) {
    if (S.pxErase) { crossfade(); S.pxErase = null; draw(); }
    S.eraseShown = new Set();
    aiBadge();
    return;
  }
  S.eraseTimer = setTimeout(() => fetchErase(seq, ops), 250);
}
async function fetchErase(seq, ops) {
  const id = S.id;
  // the removals that are new (the scan effect plays over them while the server computes)
  const shown = S.eraseShown || new Set();
  S.erasePending = ops.filter((o) => !shown.has(o.id));
  S.eraseBusy = seq; S.eraseT0 = performance.now(); aiBadge(); local.drawOverlay();
  try {
    const r = await authFetch(`/api/erase-proxy/${id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ erase: ops, lens: S.recipe.lens, size: previewSize() }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText || `Fehler ${r.status}`);
    const px = parseProxy(await r.arrayBuffer());
    if (seq !== S.eraseSeq || S.id !== id) return;
    crossfade();
    S.pxErase = px;
    S.eraseShown = new Set(ops.map((o) => o.id));
    layout(); draw();
  } catch (e) {
    if (seq === S.eraseSeq && S.id === id) toast(`Entfernen: ${e.message}`, { error: true });
  } finally {
    if (S.eraseBusy === seq) { S.eraseBusy = null; S.erasePending = null; aiBadge(); local.drawOverlay(); }
  }
}
/** the picture as it is now fades into the next one (removal applied / taken back) */
function crossfade(ms = 650) {
  if (!S.px || S.view !== 'develop' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const old = $('#xfade');
  if (old) old.remove();
  const c = document.createElement('canvas');
  c.id = 'xfade'; c.className = 'xfade';
  c.width = canvas.width; c.height = canvas.height;
  try { c.getContext('2d').drawImage(canvas, 0, 0); } catch { return; }
  const sr = stage.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
  Object.assign(c.style, { left: `${cr.left - sr.left}px`, top: `${cr.top - sr.top}px`, width: `${cr.width}px`, height: `${cr.height}px`, transition: `opacity ${ms}ms ease` });
  stage.append(c);
  requestAnimationFrame(() => requestAnimationFrame(() => { c.style.opacity = '0'; }));
  setTimeout(() => c.remove(), ms + 100);
}
// ---------------------------------------------------------------- effects: what the AI found, results fading in
// (settings → Effekte; each can be switched off)
const fxOn = (k) => settings[k] !== false;
/** a point of the photo (source, 0..1) on the stage, in CSS px */
function srcToStage(u, v) {
  const [U, V] = srcToOut([u, v], displayGeo(), S.px.w, S.px.h);
  const sr = stage.getBoundingClientRect(), r = canvas.getBoundingClientRect();
  return [r.left - sr.left + ((U - viewRect[0]) / (viewRect[2] - viewRect[0])) * r.width, r.top - sr.top + ((V - viewRect[1]) / (viewRect[3] - viewRect[1])) * r.height];
}
const fx = (() => {
  let cv = null, anims = [], raf = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function frame() {
    raf = 0;
    // the effects' time runs with the frames actually drawn (at most 50 ms a frame): a busy page
    // (the first render of a blur, say) must not swallow an effect before it was ever seen
    const now = performance.now();
    for (const a of anims) { a.el += a.last == null ? 0 : Math.min(50, now - a.last); a.last = now; }
    anims = anims.filter((a) => a.el < a.ms && a.id === S.id && S.view === 'develop');
    const dpr = window.devicePixelRatio || 1, w = stage.clientWidth, h = stage.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    for (const a of anims) a.draw(g, a.el / a.ms);
    if (anims.length) raf = requestAnimationFrame(frame);
    else cv.classList.add('hidden');
  }
  function add(ms, draw) {
    if (reduced.matches || !S.px || S.view !== 'develop') return;
    if (!cv) { cv = h('canvas', { id: 'fx-canvas', class: 'fx-canvas' }); stage.append(cv); }
    cv.classList.remove('hidden');
    anims.push({ el: 0, last: null, ms, draw, id: S.id });
    if (!raf) raf = requestAnimationFrame(frame);
  }
  const last = {};
  /** the outline of an AI mask runs round once, glowing: this is what was found */
  function contour(kind) {
    const mask = R.ai?.[kind];
    if (!fxOn('fxContour') || !mask || !S.px || S.view !== 'develop' || S.before) return;
    if (performance.now() - (last[kind] || 0) < 2500) return;
    last[kind] = performance.now();
    const mw = R.ai.w, mh = R.ai.h, st = Math.max(1, Math.round(Math.max(mw, mh) / 300));
    const on = (x, y) => (x < 0 || y < 0 || x >= mw || y >= mh ? null : mask[y * mw + x] > 128);
    const src = [];
    for (let y = 0; y < mh; y += st) for (let x = 0; x < mw; x += st) {
      if (!on(x, y)) continue;
      // an edge: a neighbour outside the mask (the border of the picture is no edge)
      if ([on(x + st, y), on(x - st, y), on(x, y + st), on(x, y - st)].some((n) => n === false)) src.push([(x + 0.5) / mw, (y + 0.5) / mh]);
    }
    if (src.length < 8) return;
    const pts = src.map(([u, v]) => srcToStage(u, v));
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const ang = pts.map(([x, y]) => (Math.atan2(y - cy, x - cx) + Math.PI * 2.5) % (Math.PI * 2));
    const ord = pts.map((p, i) => i).sort((a, b) => ang[a] - ang[b]);
    const col = kind === 'sky' ? '150,215,255' : '255,214,140';
    add(2000, (g, t) => {
      const grow = Math.min(1, t / 0.55), fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      const n = Math.round(ord.length * grow), head = Math.max(1, Math.round(ord.length * 0.06));
      g.shadowColor = `rgba(${col},.9)`; g.shadowBlur = 8;
      for (let k = 0; k < n; k++) {
        const [x, y] = pts[ord[k]], hot = grow < 1 && k > n - head;
        g.fillStyle = `rgba(${hot ? '255,255,255' : col},${(hot ? 1 : 0.85) * fade})`;
        g.fillRect(x - 1.2, y - 1.2, hot ? 3 : 2.4, hot ? 3 : 2.4);
      }
      g.shadowBlur = 0;
    });
  }
  /** rings where the lens blur put its focus */
  function pulse(u, v) {
    if (!fxOn('fxPulse') || !S.px) return;
    const [x, y] = srcToStage(u, v);
    add(1600, (g, t) => {
      for (let i = 0; i < 3; i++) {
        const k = t * 1.6 - i * 0.28;
        if (k < 0 || k > 1) continue;
        g.strokeStyle = `rgba(140,220,160,${(1 - k) * 0.9})`; g.lineWidth = 2.5 * (1 - k) + 0.5;
        g.beginPath(); g.arc(x, y, 8 + k * 60, 0, Math.PI * 2); g.stroke();
      }
      g.fillStyle = `rgba(140,220,160,${Math.max(0, 1 - t)})`;
      g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
    });
  }
  return { contour, pulse };
})();
/**
 * Fading in an automatic result instead of jumping: the numbers of the recipe go from where they
 * were to the new values over half a second (new AI masks fade in with them). Only the display:
 * the recipe has its new values at once.
 */
const TWEEN_MS = 550;
function startTween(from, maskIds = []) {
  if (!fxOn('fxFade') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  S.tween = { from, maskIds: new Set(maskIds), t0: performance.now(), id: S.id };
  const step = () => {
    if (!S.tween) return;
    draw();
    if (performance.now() - S.tween.t0 >= TWEEN_MS) { S.tween = null; draw(); } else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function tweenRec() {
  const tw = S.tween;
  if (!tw || tw.id !== S.id) { S.tween = null; return S.recipe; }
  const k = clamp((performance.now() - tw.t0) / TWEEN_MS, 0, 1), e = k * k * (3 - 2 * k);
  const r = { ...S.recipe };
  for (const [key, v] of Object.entries(tw.from)) {
    if (typeof v === 'number' && typeof r[key] === 'number') r[key] = v + (r[key] - v) * e;
  }
  if (tw.from.lensBlur && r.lensBlur) r.lensBlur = { ...r.lensBlur, amount: (tw.from.lensBlur.amount || 0) + ((r.lensBlur.amount || 0) - (tw.from.lensBlur.amount || 0)) * e };
  if (tw.maskIds.size && r.masks) {
    r.masks = r.masks.map((m) => (tw.maskIds.has(m.id) ? { ...m, adj: Object.fromEntries(Object.entries(m.adj).map(([a, b]) => [a, typeof b === 'number' ? b * e : b])) } : m));
  }
  return r;
}
const AI_NAMES = { sky: 'Himmel', subject: 'Motiv' };
function syncAi() {
  if (!S.recipe || !S.id) return;
  for (const m of (S.recipe.masks || []).slice(0, 8)) {
    if (AI_NAMES[m.type] && !S.ai[m.type] && S.aiInfo?.[m.type]?.available !== false) loadAi(m.type);
  }
}
async function loadAi(kind, { quiet = false } = {}) {
  const id = S.id;
  S.ai[kind] = 'loading'; aiBadge();
  S.aiT0 = performance.now(); depthScan(); // the same scan over the photo as for the depth
  try {
    const r = await authFetch(`/api/aimask/${id}/${kind}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText || `Fehler ${r.status}`);
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const rgba = g.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint8Array(c.width * c.height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
    if (S.id !== id) return;
    R.setAi(kind, { w: c.width, h: c.height, data });
    S.ai[kind] = 'ok';
    // show what was found for a moment (like the depth map): the mask overlay
    const mi = (S.recipe?.masks || []).findIndex((m) => m.type === kind);
    if (S.tool === 'mask' && mi >= 0 && S.maskSel === mi && !S.maskShow) {
      const tk = (S.maskReveal = {});
      setTimeout(() => { if (S.maskReveal === tk) { S.maskReveal = null; draw(); } }, 1400);
    }
    let cover = 0;
    for (let i = 0; i < data.length; i += 7) cover += data[i];
    if (!quiet && cover / (data.length / 7) < 2) toast(kind === 'sky' ? 'Kein Himmel gefunden.' : 'Kein Motiv gefunden.');
    draw();
    requestAnimationFrame(() => fx.contour(kind));
  } catch (e) {
    if (S.id === id) { S.ai[kind] = 'error'; toast(`${AI_NAMES[kind]}: ${e.message}`, { error: true }); }
  } finally {
    if (S.id === id) { aiBadge(); local.renderMasks(); }
  }
}
function aiBadge() {
  const b = $('#ai-badge');
  if (!b) return;
  const what = [];
  if (S.eraseBusy && !S.erasePending?.length) what.push('Wird aktualisiert…'); // (new removals: the label sits on the photo)
  // (sky / subject detection: shown on the photo, like the depth scan)
  b.querySelector('.txt').textContent = what.join(' · ');
  b.classList.toggle('hidden', !what.length);
}

// ---------------------------------------------------------------- lens blur (depth map from the server)
/** force: try again after an error (an automatic call never repeats a failed one) */
async function loadDepth(force = false) {
  const id = S.id;
  if (!id || S.depthId === id || S.depthLoading === id) return;
  if (S.depthErr && !force) return;
  S.depthErr = null;
  S.depthLoading = id;
  S.depthT0 = performance.now();
  renderLbInfo();
  depthScan();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 300000);
  try {
    let r;
    try { r = await authFetch(`/api/depth/${id}`, { signal: ac.signal }); } catch (e) {
      throw new Error(ac.signal.aborted ? 'Zeitüberschreitung' : e instanceof TypeError ? 'Server nicht erreichbar' : e.message);
    }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText || `Fehler ${r.status}`);
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const rgba = g.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint8Array(c.width * c.height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
    if (S.id !== id) return;
    S.depth = { w: c.width, h: c.height, data };
    S.depthId = id;
    R.setDepth(S.depth);
    const lb = S.recipe.lensBlur;
    if (lb.amount > 0 && lb.fx == null && lb.focus === 50) { // first use: focus on the middle of the picture
      Object.assign(lb, { fx: 0.5, fy: 0.5, focus: depthAt(0.5, 0.5, 0.06) });
      refreshControls(); saveDraftSoon();
    }
    // show what was found for a moment: bright = near, green = in focus
    if (!S.showDepth) {
      S.depthReveal = id; S.showDepth = true; updateToolButtons();
      setTimeout(() => { if (S.depthReveal === id) { S.depthReveal = null; if (S.id === id) { S.showDepth = false; updateToolButtons(); draw(); } } }, 1400);
    }
    draw();
  } catch (e) {
    if (S.id === id) { S.depthErr = e.message || 'Fehler'; toast(`Tiefenkarte: ${S.depthErr}`); }
  } finally {
    clearTimeout(timer);
    if (S.depthLoading === id) S.depthLoading = null;
    renderLbInfo();
  }
}
/** overlay over the photo while the depth is estimated: a scan sweeping over the picture */
function depthScan(frame) {
  if (!frame && S.scanOn) return; // already running
  const el = $('#depth-scan');
  const depth = S.depthLoading && S.depthLoading === S.id;
  const ai = Object.keys(AI_NAMES).filter((k) => S.ai?.[k] === 'loading');
  // the automatic working (recognising the subject, laying the AI masks): also when it takes a moment
  const auto = (S.autoBusyN || 0) > 0 && performance.now() - (S.autoBusyT0 || 0) > 250;
  const scene = auto && S.scenePending === S.id;
  const on = (depth || ai.length > 0 || auto) && S.view === 'develop' && !!S.px;
  el.classList.toggle('hidden', !on);
  S.scanOn = on;
  if (!on) return;
  const style = settings.aiFx || 'shimmer';
  if (el.dataset.fx !== style) el.dataset.fx = style;
  const what = [...(scene ? ['Motiv'] : []), ...(depth ? ['Tiefe'] : []), ...ai.map((k) => AI_NAMES[k])];
  const txt = what.length ? `${what.join(' und ')} ${what.length > 1 ? 'werden' : 'wird'} erkannt …` : 'Automatik arbeitet …';
  const w = $('#depth-scan-what');
  if (w.textContent !== txt) w.textContent = txt;
  const sr = stage.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
  const l = Math.max(0, cr.left - sr.left), t = Math.max(0, cr.top - sr.top);
  const r = Math.min(sr.width, cr.right - sr.left), b = Math.min(sr.height, cr.bottom - sr.top);
  Object.assign(el.style, { left: `${l}px`, top: `${t}px`, width: `${Math.max(0, r - l)}px`, height: `${Math.max(0, b - t)}px` });
  const sec = Math.floor((performance.now() - (depth ? S.depthT0 : ai.length ? S.aiT0 : S.autoBusyT0)) / 1000);
  $('#depth-scan-t').textContent = sec >= 2 ? ` ${sec} s` : '';
  requestAnimationFrame(() => depthScan(true));
}
/** median depth (0..100) around source position u,v (radius r, fraction of the long edge) */
function depthAt(u, v, r = 0.015) {
  const d = S.depth;
  if (!d) return 50;
  const L = Math.max(d.w, d.h), n = Math.max(1, Math.round(r * L));
  const cx = Math.round(u * d.w - 0.5), cy = Math.round(v * d.h - 0.5);
  const vals = [];
  for (let y = cy - n; y <= cy + n; y++) {
    for (let x = cx - n; x <= cx + n; x++) {
      if (x >= 0 && y >= 0 && x < d.w && y < d.h && (x - cx) ** 2 + (y - cy) ** 2 <= n * n) vals.push(d.data[y * d.w + x]);
    }
  }
  if (!vals.length) return 50;
  vals.sort((a, b) => a - b);
  return Math.round((vals[vals.length >> 1] / 255) * 1000) / 10;
}
function pickFocus(e) {
  const [U, V] = eventToOut(e);
  const [u, v] = outToSrc([U, V], displayGeo(), S.px.w, S.px.h);
  if (u < 0 || v < 0 || u > 1 || v > 1 || !S.depth) return;
  const lb = S.recipe.lensBlur;
  Object.assign(lb, { fx: Math.round(u * 1e4) / 1e4, fy: Math.round(v * 1e4) / 1e4, focus: depthAt(u, v) });
  if (!(lb.amount > 0)) lb.amount = 50;
  refreshControls(); draw(); commit('Fokuspunkt');
  setTool(null);
}
function renderLbInfo() {
  const el = $('#lb-info');
  if (!el) return;
  el.replaceChildren();
  if (S.depthErr) {
    el.append(`Tiefenkarte fehlgeschlagen: ${S.depthErr} `,
      h('button', { class: 'small', id: 'btn-depth-retry', onclick: () => loadDepth(true) }, '↻ Erneut versuchen'));
    return;
  }
  el.textContent = S.depthLoading ? 'Tiefenkarte wird berechnet …'
    : S.depth ? (R.lbOk ? 'Fokuspunkt mit ⌖ ins Bild klicken. „Tiefe“ zeigt die Tiefenkarte, grün = scharf.' : 'Die Vorschau dieses Browsers kann die Unschärfe nicht zeigen – die 1:1-Ansicht und der Export enthalten sie.')
    : 'Die Tiefe wird beim ersten Einschalten per KI aus dem Foto geschätzt.';
}

function pickWB(e) {
  const [U, V] = eventToOut(e);
  const geo = displayGeo();
  const [u, v] = outToSrc([U, V], geo, S.px.w, S.px.h);
  if (u < 0 || v < 0 || u > 1 || v > 1) return;
  const c = sampleSource(u, v);
  if (!c || Math.max(...c) <= 0) return;
  Object.assign(S.recipe, wbFromNeutral(c));
  refreshControls(); draw(); commit('Weißabgleich (Pipette)');
  setTool(null);
}
function sampleStats() {
  const px = S.px, n = px.w * px.h, step = Math.max(1, Math.floor(n / 60000));
  const out = [];
  for (let i = 0; i < n; i += step) out.push([H2F[px.rgb[i * 3]], H2F[px.rgb[i * 3 + 1]], H2F[px.rgb[i * 3 + 2]]]);
  return out;
}
function autoWB() {
  const s = sampleStats();
  const Y = (c) => 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2];
  const ys = s.map(Y).sort((a, b) => a - b);
  const lo = ys[Math.floor(ys.length * 0.2)], hi = ys[Math.floor(ys.length * 0.98)];
  const acc = [0, 0, 0]; let n = 0;
  for (const c of s) { const y = Y(c); if (y >= lo && y <= hi) { acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++; } }
  if (!n) return;
  Object.assign(S.recipe, wbFromNeutral(acc.map((a) => a / n)));
  refreshControls(); draw(); commit('Weißabgleich (Auto)');
}
/**
 * Auto tone: tunes the sliders by measuring the real result. A small version
 * of the photo is rendered with the full pipeline (GPU) and its histogram is
 * analysed after each step, so every slider is set against what you will
 * actually see: brightness, clipped highlights, blocked shadows, white/black
 * point, contrast, haze and colourfulness.
 */
function measure(rec) {
  const { data } = R.readSmall(rec, S.mode, 192);
  const n = data.length / 4;
  const L = new Float32Array(n);
  let logSum = 0, chroma = 0, hi = 0, lo = 0, ch = 0, ch2 = 0;
  for (let k = 0, i = 0; k < n; k++, i += 4) {
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    L[k] = y;
    logSum += Math.log(y + 0.02);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    chroma += mx - mn;
    if (y >= 0.985) hi++; // luminance: saturated colours are not "blown out"
    if (mx <= 0.006) lo++;
    // a colour channel at the limit (gradation lost in that colour; two channels: bright skin, sky)
    if (mx >= 0.996) { ch++; if ((r >= 0.996) + (g >= 0.996) + (b >= 0.996) >= 2) ch2++; }
  }
  L.sort();
  const q = (p) => L[Math.min(n - 1, Math.max(0, Math.floor(p * n)))];
  return { q, key: Math.exp(logSum / n) - 0.02, chroma: chroma / n, clipHi: hi / n, clipLo: lo / n, chClip: ch / n, ch2: ch2 / n };
}
/** smallest |value| in [0, end] (end may be negative) for which ok() holds; bisection */
function findValue(rec, key, end, ok, steps = 7) {
  rec[key] = 0;
  if (ok(measure(rec))) return 0;
  rec[key] = end;
  if (!ok(measure(rec))) return end;
  let a = 0, b = end;
  for (let i = 0; i < steps; i++) {
    const m = (a + b) / 2;
    rec[key] = m;
    if (ok(measure(rec))) b = m; else a = m;
  }
  return b;
}
const AUTO_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dehaze', 'vibrance', 'saturation'];
// everything the automatic may change (white balance, detail and its sky mask included)
const AUTO_PARTS = [...AUTO_KEYS, 'temp', 'tint', 'sharpen', 'nr', 'masks', 'lensBlur'];
const autoTake = (r) => Object.fromEntries(AUTO_PARTS.map((k) => [k, clone(r[k])]));
const autoPut = (r, v) => { AUTO_PARTS.forEach((k) => { if (k in v) r[k] = clone(v[k]); }); };
const autoSnap = (r) => JSON.stringify(AUTO_PARTS.map((k) => r[k]));
/** white balance that makes the mid tones neutral (grey world on the source) */
function wbNeutral() {
  const s = sampleStats();
  const Y = (c) => 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2];
  const ys = s.map(Y).sort((a, b) => a - b);
  const lo = ys[Math.floor(ys.length * 0.2)], hi = ys[Math.floor(ys.length * 0.98)];
  const acc = [0, 0, 0]; let n = 0;
  for (const c of s) { const y = Y(c); if (y >= lo && y <= hi) { acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++; } }
  return n ? wbFromNeutral(acc.map((a) => a / n)) : null;
}
/**
 * Sharpening and noise reduction from ISO (EXIF): low ISO = crisper, high ISO =
 * more noise reduction and sharpening only on edges. JPEG / HEIC from phones and
 * cameras are already processed: much less of both.
 */
function autoDetail(iso, raw, s, n, denoised) {
  if (denoised) n = 0; // a KI-entrauschtes DNG: no noise reduction on top
  const t = clamp(Math.log2((iso || (raw ? 200 : 100)) / 100), 0, 7); // 100 … 12800
  const at = (pts) => { // linear between the points (ISO 100, 200, 400 … 12800)
    const i = Math.min(pts.length - 2, Math.floor(t));
    return pts[i] + (pts[i + 1] - pts[i]) * (t - i);
  };
  const r = (v) => Math.round(clamp(v, 0, 150));
  if (raw) {
    return {
      sharpen: { amount: r(at([45, 45, 40, 35, 30, 25, 20, 15]) * s), radius: 1, masking: Math.round(at([10, 15, 25, 35, 45, 55, 65, 70])) },
      nr: { luma: r(at([0, 0, 10, 18, 28, 38, 48, 58]) * n), color: r(at([20, 25, 25, 30, 35, 40, 50, 60]) * n) },
    };
  }
  return {
    sharpen: { amount: r(at([15, 15, 12, 8, 4, 0, 0, 0]) * s), radius: 1, masking: Math.round(at([20, 25, 35, 45, 55, 65, 70, 70])) },
    nr: { luma: r(at([0, 0, 0, 5, 12, 20, 30, 38]) * n), color: r(at([0, 0, 0, 5, 8, 12, 18, 25]) * n) },
  };
}
/**
 * autoTone(p, opts): p is an auto profile (see AUTO_DEF), default the active one.
 * opts.force: always apply (no undo on a second click); opts.silent: no history entry
 * (live preview while a profile is edited).
 */
function autoTone(p = activeAutoProfile(), opts = {}) {
  const r = autoToneMain(p, opts);
  const q = fullProfile(p);
  if (r && r !== 'undone' && !opts.silent && !opts.scene && (q.nr === 'detect' || q.nr === 'iso')) {
    const id = S.id;
    Promise.resolve(q.smart ? S.autoSmartP : null).then(() => { if (S.id === id) nrOffer(q); });
  }
  return r;
}
/** a profile with "KI-Entrauschen vorher": would it denoise this photo (ISO / noise after the
 *  automatic's brightening)? Then offer it: the server denoises and applies the automatic to the new DNG */
async function nrOffer(p) {
  const id = S.id;
  let r;
  try { r = await api(`/api/noise/${id}`, { method: 'POST', json: { profile: p, ev: +S.recipe?.exposure || 0, size: previewSize() } }); } catch { return; }
  S.nrCheck = { id, ...r };
  if (S.id !== id || !r.want) return;
  if (S.view !== 'develop') return;
  if (r.have) { nrGo(id, r.have, p); return; } // there is a denoised version: the automatic belongs there
  if (!r.available) { toast(`${r.why} – KI-Entrauschen ist auf diesem Server nicht verfügbar.`, { ms: 5000 }); return; }
  actionToast(`${r.why}: erst KI-entrauschen? Es entsteht ein neues DNG über dem Original, das diese Automatik bekommt. Es öffnet sich, sobald es fertig ist.`,
    'Entrauschen + Auto', async () => {
      if (S.id !== id || S.view !== 'develop') return;
      const w = { p, key: null };
      nrWait.set(id, w);
      await saveDraftNow(); // (the original as it was before the automatic: the new DNG starts from there)
      const job = await runBatchAuto([id], p, false, true);
      if (!job) { nrWait.delete(id); if (S.id === id) saveDraftSoon(); return; }
      w.key = `auto-${job.id}`;
      toast('Foto wird entrauscht – die entrauschte Fassung öffnet sich von selbst, wenn sie fertig ist. Du kannst solange weiterarbeiten.', { ms: 7000 });
      tasks.refresh();
    }, { ms: 30000 });
}
/** The automatic with KI-Entrauschen works on the denoised DNG, not on the original: the editor goes
 *  there, the original goes back to what it was before. nrWait: originals whose denoised version is on its way */
const nrWait = new Map(); // original -> { p: profile, key: its task }
let nrNext = null; // the denoised version being opened: { id, orig, p: automatic still to be applied }
/** is the automatic's result on this original only shown until its denoised version is there? (not once it was changed by hand) */
const nrWaits = (id) => nrWait.has(id) && !!S.recipe && S.autoUndo?.id === id && S.autoUndo.target === S.target && autoSnap(S.recipe) === S.autoUndo.after;
function nrGo(id, to, p) {
  // nothing of its own on the denoised version yet: it starts with the original's settings
  let base = null;
  if (S.recipe) {
    base = clone(S.recipe);
    if (S.autoUndo?.id === id) autoPut(base, S.autoUndo.before);
    if (isUnchanged(base) && !baseRecipe()) base = null;
  }
  S.autoRun = (S.autoRun || 0) + 1; // AI masks still loading are for the original
  nrWait.set(id, { p, key: null });
  nrNext = { id: to, orig: id, p, base };
  pre.delete(to);
  S.lib.stale = true;
  S.navDir = 1; S.openedVia = null;
  replaceHash(`#/edit/${to}`); // leaving saves the original's draft (see draftRecipe)
}
/** the denoised version is open: the automatic on it, and the way back to the original */
async function nrOpened(ctx) {
  const n = nrNext;
  nrNext = null;
  nrWait.delete(n.orig);
  const here = () => S.id === n.id && ctx === S.openToken && S.view === 'develop';
  if (n.p) {
    // measured on the real development, not on Immich's preview shown first
    await until(() => !here() || $('#quick-badge').classList.contains('hidden'), 60000);
    if (!here()) return;
    if (n.base && !S.info.draft && !(S.info.versions || []).length) {
      S.recipe = mergeRecipe({ ...n.base, nr: { luma: 0, color: 0 } }, S.mode);
      rememberCrop(); local.renderMasks(); local.renderSpots(); refreshControls(); layout(); draw();
    }
    autoTone({ ...n.p, nr: 'off' }, { force: true });
    if (n.p.smart) await S.autoSmartP;
    if (!here()) return;
  }
  actionToast('Das ist jetzt die KI-entrauschte Fassung, mit der Automatik. Das Original ist unverändert.', 'Zum Original', () => { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${n.orig}`; }, { ms: 8000 });
}
/** denoised versions asked for in the editor that are ready now (called with every task list) */
function nrDone(list) {
  for (const [id, w] of [...nrWait]) {
    const t = w.key && list.find((x) => x.key === w.key);
    if (!t || t.state === 'running') continue;
    const to = t.state === 'done' && t.open?.[0], here = S.view === 'develop' && S.id === id;
    if (!to) { nrWait.delete(id); if (here) saveDraftSoon(); continue; } // failed or cancelled: the automatic stays on the original
    S.lib.stale = true;
    if (!here) { nrWait.delete(id); continue; }
    if (nrWaits(id) && $('#modal').classList.contains('hidden')) {
      w.key = null;
      nrNext = { id: to, orig: id, p: null };
      pre.delete(to);
      S.navDir = 1; S.openedVia = null;
      replaceHash(`#/edit/${to}`);
    } else { // changed by hand meanwhile: not taken away
      nrWait.delete(id); saveDraftSoon();
      actionToast('Die KI-entrauschte Fassung ist fertig.', 'Öffnen', () => { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${to}`; }, { ms: 30000 });
    }
  }
}
function autoToneMain(p, opts) {
  p = fullProfile(p);
  if (!p.smart || opts.scene) return autoToneCore(p, opts);
  if (!S.px) return;
  // KI-Automatik: first what the photo shows (Immich ML, faces), then the automatic with the
  // profile that fits; a second click (nothing changed since) takes it back as usual
  const a = S.autoUndo;
  if (!opts.force && a && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after) return autoToneCore(p, opts);
  const id = S.id, target = S.target, run = (S.smartRun = (S.smartRun || 0) + 1);
  const quick = sceneCache.has(id);
  if (!quick && !opts.silent) toast('KI-Automatik: Motiv wird erkannt …', { ms: 4000 });
  autoBusy(+1);
  if (!quick) S.scenePending = id;
  S.autoSmartP = sceneFor(id).catch((e) => { console.warn('scene', e); return null; }).then((sc) => {
    if (S.id !== id || S.target !== target || S.smartRun !== run || !S.recipe || !S.px) return;
    const m = smartProfile(p, sc);
    autoToneCore(m, { ...opts, scene: sc || {} });
    S.sceneShown = { id, target, found: m.found };
    renderAutoStatus();
    if (!opts.silent) toast(`KI-Automatik: ${m.found}`, { ms: 3000 });
  }).finally(() => { if (S.scenePending === id) S.scenePending = null; autoBusy(-1); });
  return 'applied';
}
function autoToneCore(p, opts = {}) {
  if (!S.px) return;
  p = fullProfile(p);
  // second click (nothing changed since): take the automatic back
  const a = S.autoUndo;
  if (!opts.force && a && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after) {
    const was = autoTake(S.recipe);
    autoPut(S.recipe, a.before);
    startTween(was);
    S.autoUndo = null;
    S.sceneShown = null;
    S.autoRun = (S.autoRun || 0) + 1; // a sky still loading must not come back
    refreshControls(); draw(); commit('Auto zurückgenommen');
    updateAutoButtons();
    return 'undone';
  }
  if (!opts.scene) S.sceneShown = null; // another (not KI) profile applied: no recognised scene
  // applying again while an automatic result is active: undo still goes back to before the first run
  const chained = a && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after;
  const before = opts.before || (chained ? a.before : autoTake(S.recipe));
  const t0 = performance.now();
  const run = (S.autoRun = (S.autoRun || 0) + 1);
  const rec = clone(S.recipe);
  Object.assign(rec, { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, dehaze: 0, vibrance: 0, saturation: Math.round(clamp(+p.saturation || 0, -100, 100)) });
  const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;
  // the auto sky mask of an earlier run is measured anew (or goes, if the profile has none)
  rec.masks = (rec.masks || []).filter((m) => !m.auto);
  // the lens blur of an earlier run goes back to what it was before the automatic (set anew below if wanted)
  if (before.lensBlur) rec.lensBlur = clone(before.lensBlur);

  // 0. white balance: towards neutral mid tones; strong casts (sunset, candle light)
  //    are only softened, they are usually the mood of the photo
  //    warmth: then warmer (+) or cooler (−), from the neutral (or the photo's own) balance
  const n = p.wb ? wbNeutral() : null;
  if (n) {
    const soft = (d, k) => d / (1 + Math.abs(d) / k);
    // a JPEG already has the camera's white balance: only correct part of the way;
    // making a warm photo cooler is held back most (warm light is usually the mood)
    const f = (p.wb / 100) * (S.mode === 'raw' ? 1 : 0.5);
    rec.temp = Math.round(soft(n.temp * f * (n.temp < 0 ? 0.5 : 1), 70));
    rec.tint = Math.round(soft(n.tint * f, 45));
  } else { rec.temp = before.temp ?? rec.temp; rec.tint = before.tint ?? rec.tint; }
  if (p.warmth) rec.temp = Math.round(clamp(rec.temp + +p.warmth, -100, 100));
  // detail: from the ISO of the photo (works on the full image on the server)
  const det = autoDetail(+S.info?.exif?.iso || 0, S.mode === 'raw', (+p.detail || 0) / 100, (+p.noise || 0) / 100, NR_NAME.test(S.info?.asset?.name || ''));
  if (p.detail) rec.sharpen = det.sharpen; // (0: as it was)
  if (p.noise) rec.nr = det.nr;

  // 1. brightness: geometric mean of the result to a pleasant mid level.
  //    Dark scenes with a few bright parts (night, stage, sunset) are meant to
  //    be dark: they get a lower target and gentler shadow lifting.
  const base = measure(rec);
  const ratio = base.q(0.98) / (base.q(0.5) + 0.01);
  const night = p.scene && base.key < 0.06 && ratio > 4;
  const lowKey = p.scene && !night && ratio > 3.5;
  // (brilliance and the background mask take some brightness back: aim a little higher)
  const target = (night ? 0.13 : lowKey ? 0.22 : 0.38) * (1 + clamp(+p.tone || 0, 0, 100) * 0.003);
  const maxShadows = night ? 15 : lowKey ? 25 : 70;
  // a JPEG / HEIC was already exposed by the camera: change it only part of the way
  // (dark, contrasty photos are often meant to be so); RAW needs the full way
  const lift = (e) => (S.mode === 'raw' ? e : e > 0 ? e * (lowKey || night ? 0.45 : 0.7) : e * 0.6);
  // profile strengths: 100 % = standard; the value found is scaled before the next step measures
  const st = (key, v) => Math.round(clamp(v * p[key] / 100, -100, 100));
  const expoFor = (tgt) => {
    let a = -2.5, b = night ? 1.5 : 3;
    for (let i = 0; i < 12; i++) { rec.exposure = (a + b) / 2; if (measure(rec).key < tgt) a = rec.exposure; else b = rec.exposure; }
    return round((a + b) / 2, 2);
  };
  const ev = clamp(+p.ev || 0, -2, 2);
  // (a darker profile shifts after the highlight limit, a brighter one may go past it a little)
  const evUp = Math.max(0, ev), evDown = Math.min(0, ev);
  rec.exposure = round(clamp(lift(expoFor(target)) + evUp, -5, 5), 2);
  // never brighter than the bright parts allow: faces, skin and lit areas must not burn out.
  // (Only takes back brightening: an already bright photo is not made darker for it.)
  const clipOk = (x) => x.clipHi <= 0.002 + evUp * 0.02 && x.ch2 <= 0.004 + evUp * 0.02 && x.q(0.99) <= 0.93 + evUp * 0.05;
  const guard = () => {
    if (rec.exposure <= 0 || clipOk(measure(rec))) return;
    let lo = 0, hi = rec.exposure;
    rec.exposure = 0;
    if (!clipOk(measure(rec))) return; // bright already without brightening
    for (let i = 0; i < 9; i++) { rec.exposure = (lo + hi) / 2; if (clipOk(measure(rec))) lo = rec.exposure; else hi = rec.exposure; }
    rec.exposure = round(lo, 2);
  };

  // 2. highlights: recover until hardly anything is clipped
  //    brilliance (profile "tone"): highlights down and shadows up as a base anyway, the white
  //    and black point below pull the picture back to full range: more local contrast, the look
  //    of a carefully developed RAW (50 = about -68 / +48)
  const tone = clamp(+p.tone || 0, 0, 100);
  const hlBase = -Math.round(tone * 1.35), shBase = Math.round(Math.min(tone * 0.95, maxShadows));
  if (p.highlights) rec.highlights = Math.min(hlBase, st('highlights', findValue(rec, 'highlights', -90, (m) => m.clipHi < 0.003 && m.q(0.995) < 0.97)));
  else rec.highlights = hlBase;
  // 3. shadows: open up blocked shadows (max +70)
  if (p.shadows) rec.shadows = Math.max(shBase, st('shadows', findValue(rec, 'shadows', maxShadows, (m) => m.q(0.08) >= (night ? 0.03 : 0.085))));
  else rec.shadows = shBase;
  // brightness again after highlights/shadows
  const tmp = rec.exposure;
  rec.exposure = round(clamp(lift(expoFor(target)) + evUp, tmp - 1, tmp + 1), 2);
  guard();
  rec.exposure = round(rec.exposure + evDown, 2);

  // 4. white point: bright end near white without new clipping
  let m = measure(rec);
  // (also stops when colour channels start hitting the limit: bright saturated colours, e.g. a blue sky)
  const chW = Math.max(m.chClip * 1.3 + 0.002, 0.006);
  if (!p.whites) { /* off in this profile */ }
  else if (m.q(0.998) < 0.9 + tone * 0.0008) rec.whites = st('whites', findValue(rec, 'whites', 60, (x) => x.q(0.998) >= 0.93 + tone * 0.0006 || x.clipHi > 0.003 || x.chClip > chW));
  else if (m.clipHi > 0.004) rec.whites = st('whites', findValue(rec, 'whites', -60, (x) => x.clipHi <= 0.003));
  // 5. black point: true blacks, but don't crush
  m = measure(rec);
  if (!p.blacks) { /* off */ }
  // (with brilliance the lifted shadows are wanted: the deepest tones stay a little open)
  else if (!night && m.q(0.003) > 0.05 + tone * 0.0003) rec.blacks = st('blacks', findValue(rec, 'blacks', -40, (x) => x.q(0.003) <= 0.035 + tone * 0.0003 || x.clipLo > 0.004));
  else if (m.clipLo > 0.01) rec.blacks = st('blacks', findValue(rec, 'blacks', 50, (x) => x.clipLo <= 0.006));

  // 6. contrast from the spread of mid tones (+ the profile's shift); 7. haze; 8. colourfulness
  m = measure(rec);
  const spread = m.q(0.75) - m.q(0.25);
  const c0 = spread < 0.24 ? Math.round(clamp((0.3 - spread) * 220, 0, 35)) : spread > 0.45 ? -Math.round(clamp((spread - 0.45) * 150, 0, 20)) : (S.mode === 'raw' ? 8 : 0);
  rec.contrast = Math.round(clamp((lowKey || night ? c0 / 2 : c0) + (+p.contrast || 0), -100, 100));
  m = measure(rec);
  if (p.dehaze && m.q(0.02) > 0.1 && m.chroma < 0.16) rec.dehaze = st('dehaze', clamp((m.q(0.02) - 0.08) * 160, 0, 25));
  m = measure(rec);
  rec.vibrance = st('vibrance', Math.max(night ? 0 : tone * 0.4, night ? 8 : m.chroma < 0.07 ? 25 : m.chroma < 0.13 ? 18 : m.chroma < 0.2 ? 10 : 3));
  // colourfulness must not push many colours against the edge (a flat, posterised sky or skin):
  // at most a little more of that than the photo has without it
  // (only the vibrance found here: a saturation set in the profile is a chosen look)
  if (rec.vibrance > 0) {
    const v0 = rec.vibrance;
    rec.vibrance = 0;
    const limit = Math.max(measure(rec).chClip * 1.3, 0.008);
    rec.vibrance = v0;
    if (measure(rec).chClip > limit) {
      const fits = (f) => { rec.vibrance = Math.round(v0 * f); return measure(rec).chClip <= limit; };
      let lo = 0, hi = 1;
      for (let i = 0; i < 6; i++) { const f = (lo + hi) / 2; if (fits(f)) lo = f; else hi = f; }
      fits(lo);
    }
  }
  guard(); // contrast / white point may have pushed the bright parts out again
  S.autoScene = night ? 'night' : lowKey ? 'lowkey' : 'normal';

  const was = autoTake(S.recipe);
  autoPut(S.recipe, autoTake(rec));
  if (!opts.silent) startTween(was);
  refreshControls(); draw();
  if (!opts.silent) commit(p.name && p.id !== 'std' ? `Auto (${p.name})` : 'Auto-Tonwert');
  S.autoMs = Math.round(performance.now() - t0);
  S.autoUndo = { id: S.id, target: S.target, before, after: autoSnap(S.recipe) };
  updateAutoButtons();
  if ((p.sky && aiAvailable('sky')) || ((p.subject || p.background) && aiAvailable('subject')) || (p.bokeh && aiAvailable('depth'))) { autoBusy(+1); S.autoAiP = autoAi(p, run, opts).catch((e) => console.warn('auto AI', e)).finally(() => autoBusy(-1)); }
  else S.autoAiP = null;
  return 'applied';
}
const aiAvailable = (k) => S.aiInfo?.[k]?.available !== false && !!S.aiInfo;
/** wait until the AI mask of this photo is there (loads it if needed); false if none */
async function aiReady(kind) {
  const id = S.id;
  if (S.ai[kind] !== 'ok' && S.ai[kind] !== 'loading') loadAi(kind, { quiet: true });
  for (let i = 0; i < 1200 && S.id === id && S.ai[kind] === 'loading'; i++) await new Promise((r) => setTimeout(r, 100));
  return S.id === id && S.ai[kind] === 'ok';
}
/**
 * Lens blur for the automatic: the focus lies on the subject's upper part (for a
 * person: the face) and its depth; the focus range covers the subject's depth so
 * hair and shoulders stay sharp. Without a subject: the middle of the picture.
 */
function autoFocus(amount, subj) {
  const d = S.depth;
  let fx = 0.5, fy = 0.45, focus = depthAt(0.5, 0.45, 0.06), spread = 10;
  if (subj) {
    // the largest connected part of the subject mask (on a coarse grid): the person, not a speck
    const mw = R.ai.w, mh = R.ai.h, G = 4, gw = Math.ceil(mw / G), gh = Math.ceil(mh / G);
    const on = new Uint8Array(gw * gh);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) if (subj[y * mw + x] > 128) on[((y / G) | 0) * gw + ((x / G) | 0)] = 1;
    const lab = new Int32Array(gw * gh);
    let best = 0, bestN = 0, cur = 0;
    const stack = [];
    for (let i = 0; i < on.length; i++) {
      if (!on[i] || lab[i]) continue;
      cur++; let n = 0;
      lab[i] = cur; stack.push(i);
      while (stack.length) {
        const j = stack.pop(); n++;
        const x = j % gw, y = (j / gw) | 0;
        for (const k of [x > 0 ? j - 1 : -1, x < gw - 1 ? j + 1 : -1, y > 0 ? j - gw : -1, y < gh - 1 ? j + gw : -1]) {
          if (k >= 0 && on[k] && !lab[k]) { lab[k] = cur; stack.push(k); }
        }
      }
      if (n > bestN) { bestN = n; best = cur; }
    }
    let top = gh, bot = -1;
    for (let i = 0; i < lab.length; i++) if (lab[i] === best) { const y = (i / gw) | 0; if (y < top) top = y; if (y > bot) bot = y; }
    if (bestN > 0) {
      const band = top + (bot - top) * 0.4; // the upper 40 %: for a person the head
      let sx = 0, sy = 0, n = 0;
      const ds = [];
      for (let i = 0; i < lab.length; i++) {
        if (lab[i] !== best) continue;
        const x = i % gw, y = (i / gw) | 0;
        if (y > band) continue;
        sx += x; sy += y; n++;
        const u = (x + 0.5) / gw, v = (y + 0.5) / gh;
        ds.push(d.data[Math.min(d.h - 1, Math.floor(v * d.h)) * d.w + Math.min(d.w - 1, Math.floor(u * d.w))]);
      }
      if (n) {
        fx = (sx / n + 0.5) / gw; fy = (sy / n + 0.5) / gh;
        ds.sort((a, b) => a - b);
        focus = Math.round((ds[ds.length >> 1] / 255) * 1000) / 10;
        spread = ((ds[Math.floor(ds.length * 0.9)] - ds[Math.floor(ds.length * 0.1)]) / 255) * 100;
      }
    }
  }
  return {
    amount: Math.round(clamp(amount, 0, 100)), focus, range: Math.round(clamp(spread * 1.2 + 8, 12, 40)), boost: 0,
    fx: Math.round(fx * 1e4) / 1e4, fy: Math.round(fy * 1e4) / 1e4,
  };
}
/** weighted statistics of the source photo inside / outside an AI mask */
function aiMaskStats(mask) {
  const mw = R.ai.w, mh = R.ai.h, px = S.px;
  let sw = 0, sy = 0, rw = 0, ry = 0, sat = 0;
  const step = Math.max(1, Math.floor((mw * mh) / 40000));
  for (let i = 0; i < mw * mh; i += step) {
    const x = i % mw, y = (i / mw) | 0;
    const j = (Math.min(px.h - 1, Math.floor(((y + 0.5) * px.h) / mh)) * px.w + Math.min(px.w - 1, Math.floor(((x + 0.5) * px.w) / mw))) * 3;
    const r = H2F[px.rgb[j]], g = H2F[px.rgb[j + 1]], b = H2F[px.rgb[j + 2]];
    const Y = 0.2627 * r + 0.678 * g + 0.0593 * b, w = mask[i] / 255;
    sw += w; sy += w * Y; rw += 1 - w; ry += (1 - w) * Y;
    sat += w * (Math.max(r, g, b) - Math.min(r, g, b)) / (Math.max(r, g, b) + 1e-4);
  }
  return {
    cover: sw / (sw + rw || 1),
    // how many stops the inside is brighter (+) or darker (−) than the rest
    stops: Math.log2((sy / Math.max(sw, 1e-6) + 1e-4) / (ry / Math.max(rw, 1e-6) + 1e-4)),
    sat: sat / Math.max(sw, 1e-6),
  };
}
/**
 * Medians of the rendered result inside / outside an AI mask (what you will see).
 * Only when the photo is not cropped / rotated (then mask and picture line up);
 * otherwise null.
 */
function renderedMaskMedians(rec, mask) {
  if (JSON.stringify(rec.geometry) !== JSON.stringify(defaultRecipe(S.mode).geometry)) return null;
  const { data, w, h } = R.readSmall(rec, S.mode, 160);
  const mw = R.ai.w, mh = R.ai.h;
  const inn = [], out = [], innMax = [];
  let sr = 0, sg = 0, sb = 0, sn = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((h - 1 - y) * w + x) * 4; // (read back bottom-up)
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mv = mask[Math.min(mh - 1, Math.floor(((y + 0.5) * mh) / h)) * mw + Math.min(mw - 1, Math.floor(((x + 0.5) * mw) / w))];
    if (mv > 160) {
      inn.push(Y); innMax.push(Math.max(r, g, b));
      // skin-like pixels of the subject (red > green > blue, not grey, not clipped)
      if (r > g && g > b && r - b > 0.06 && r - b < 0.6 * r + 0.05 && Y > 0.15 && r < 0.98) { sr += r; sg += g; sb += b; sn++; }
    } else if (mv < 60) out.push(Y);
  }
  if (inn.length < 20 || out.length < 20) return null;
  const q = (a, f) => { a.sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(f * a.length))]; };
  // the mean skin colour: hue in degrees (natural skin about 18–32°) and saturation
  let skin = null;
  if (sn >= 30 && sn >= inn.length * 0.08) {
    const r = sr / sn, g = sg / sn, b = sb / sn;
    skin = { hue: (60 * (g - b)) / Math.max(r - b, 1e-3), sat: (r - b) / Math.max(r, 1e-3), n: sn };
  }
  // (inHi: the brightest colour channel – bright skin clips in red first)
  return { inMed: q(inn, 0.5), inHi: Math.max(q(inn, 0.97), q(innMax, 0.97) * 0.95), outMed: q(out, 0.5), skin };
}
/**
 * The AI part of the automatic, as masks you can edit afterwards:
 * "Himmel zurückholen" darkens a bright sky and gives it back its colour;
 * "Motiv aufhellen" lifts the person / main subject a little and softens skin texture;
 * "Hintergrund abdunkeln" darkens and calms everything around the subject.
 * How much depends on the photo (how much brighter the sky / background is).
 */
async function autoAi(p, run, opts) {
  const add = [];
  const r2 = (v) => Math.round(v * 100) / 100;
  if (p.sky && aiAvailable('sky') && (await aiReady('sky')) && S.autoRun === run && R.ai.sky) {
    const st = aiMaskStats(R.ai.sky);
    if (st.cover >= 0.03) {
      const s = p.sky / 100, stops = clamp(st.stops, 0, 4), pale = 1 - clamp(st.sat / 0.35, 0, 1);
      const m = newMask('sky', 1);
      Object.assign(m, { name: 'Himmel (Auto)', auto: 'sky' });
      // 100 %: clear and deep, a little cooler (dehaze and clarity); a sky much brighter than the
      // rest comes down; above 100 % ("Himmel zurückholen") it is darkened on top
      const over = Math.max(0, s - 1), bright = Math.max(0, stops - 1.6);
      Object.assign(m.adj, {
        exposure: r2(clamp((0.4 - 0.25 * bright) * Math.min(s, 1) - 0.9 * over, -1.5, 0.6)),
        highlights: -Math.round(clamp(bright * 15 * s + 30 * over, 0, 100)),
        whites: -Math.round(clamp(bright * 6 * s, 0, 40)),
        dehaze: Math.round(clamp(54 * s, 0, 100)),
        clarity: Math.round(clamp(100 * s, 0, 100)),
        saturation: Math.round(clamp(pale * 12 * s + 10 * over, 0, 50)),
        temp: -Math.round(clamp(20 * s, 0, 35)),
      });
      add.push(m);
    }
  }
  // the subject also gives the focus point for the lens blur
  const wantSubject = (p.subject || p.background || p.bokeh) && aiAvailable('subject');
  if (wantSubject && (await aiReady('subject')) && S.autoRun === run && R.ai.subject && (p.subject || p.background)) {
    const st = aiMaskStats(R.ai.subject);
    if (st.cover >= 0.008 && st.cover <= 0.95) {
      // measured on what you see now (after the global automatic); else from the source
      const rm = renderedMaskMedians(S.recipe, R.ai.subject);
      const subjMed = rm ? rm.inMed : 0.45 * 2 ** clamp(st.stops, -3, 3) / (1 + 2 ** clamp(st.stops, -3, 3));
      const subjHi = rm ? rm.inHi : 0.8, bgMed = rm ? rm.outMed : 0.45 / (1 + 2 ** clamp(st.stops, -3, 3));
      if (p.subject) {
        const s = p.subject / 100;
        // towards a well lit subject (median ~0.5), but never into the white
        let e = clamp(Math.log2(0.5 / Math.max(subjMed, 0.02)) * 0.7, -0.4, 1.2);
        if (e > 0) e = Math.min(e, Math.max(0, Math.log2(0.93 / Math.max(subjHi, 0.05))));
        const m = newMask('subject', 1);
        Object.assign(m, { name: 'Motiv (Auto)', auto: 'subject' });
        // skin colour: measured on what you see now. Too red (hue low) → towards green and a little
        // cooler, too strong → less saturation; pale and cool skin a touch warmer. Not measurable: as it is.
        const sk = rm?.skin;
        let temp = 0, tint = 0, sat = 0;
        if (sk) {
          // (the skin patches of a colour checker are at about 18°)
          if (sk.hue < 15) { tint = -(15 - sk.hue) * 2.2; temp = -(15 - sk.hue) * 0.6; }
          else if (sk.hue > 32) tint = (sk.hue - 32) * 1.2; // yellow-green cast: a little magenta back
          if (sk.sat > 0.45) sat = -(sk.sat - 0.45) * 60;
          if (sk.hue >= 15 && sk.sat < 0.2) temp = (0.2 - sk.sat) * 40;
        }
        Object.assign(m.adj, {
          exposure: r2(clamp(e * s, -0.8, 2)),
          highlights: -Math.round(clamp((subjHi > 0.85 ? 25 : 8) * s, 0, 60)),
          shadows: Math.round(clamp(8 * s, 0, 30)),
          // shape: a little more local contrast on the subject, skin only lightly smoothed
          // (no extra contrast on a subject that is already bright: it would burn out)
          contrast: Math.round(clamp((subjHi > 0.88 ? 0 : 5) * s, 0, 15)),
          clarity: Math.round(clamp((subjHi > 0.88 ? 4 : 8) * s, 0, 20)),
          texture: -Math.round(clamp(5 * s, 0, 20)),
          temp: Math.round(clamp(temp * Math.min(s, 1), -15, 8)),
          tint: Math.round(clamp(tint * Math.min(s, 1), -25, 12)),
          saturation: Math.round(clamp(sat * Math.min(s, 1), -15, 0)),
        });
        add.push(m);
      }
      if (p.background) {
        // a backlit subject (clearly darker than its surroundings): the bright light around it is
        // part of the picture, so the background comes down much less
        const s = (p.background / 100) * clamp(1 - Math.max(0, -st.stops - 0.5) * 1.1, 0.3, 1);
        // the background should end up darker than the subject: 0.7 EV at 100 %, a little
        // more the brighter it is now (compared with a third of the subject's brightness)
        const need = Math.log2(Math.max(bgMed, 0.01) / Math.max(subjMed * 0.33, 0.02));
        const m = newMask('subject', 1);
        Object.assign(m, { name: 'Hintergrund (Auto)', auto: 'background', invert: true });
        Object.assign(m.adj, {
          exposure: -r2(clamp((0.7 + 0.15 * Math.max(0, need - 0.7)) * s, 0, 4)),
          highlights: -Math.round(clamp(10 * s, 0, 100)),
          whites: -Math.round(clamp(20 * s, 0, 60)),
          blacks: -Math.round(clamp(5 * s, 0, 40)),
          saturation: -Math.round(clamp(11 * s, 0, 60)),
          clarity: -Math.round(clamp(20 * s, 0, 40)),
          texture: -Math.round(clamp(17 * s, 0, 40)),
        });
        add.push(m);
      }
    }
  }
  // lens blur: depth from the AI, focus on the subject (its upper part: the face), else the middle
  let lb = null;
  if (p.bokeh && aiAvailable('depth') && S.autoRun === run) {
    const id = S.id;
    if (S.depthId !== id) await loadDepth(true);
    if (S.autoRun === run && S.depthId === id && S.depth) lb = autoFocus(p.bokeh, wantSubject && S.ai.subject === 'ok' ? R.ai.subject : null);
  }
  if ((!add.length && !lb) || S.autoRun !== run || !S.recipe) return; // nothing found / another run, undo or photo since
  const masks = (S.recipe.masks || []).filter((q) => !q.auto);
  const room = MAX_MASKS - masks.length;
  const fit = add.slice(0, Math.max(0, room));
  clipGuardMasks(masks, fit);
  const lbWas = S.recipe.lensBlur ? { ...S.recipe.lensBlur } : null;
  S.recipe.masks = [...masks, ...fit];
  if (lb) S.recipe.lensBlur = lb;
  if (!opts.silent) {
    startTween(lb && lbWas ? { lensBlur: lbWas } : {}, fit.map((m) => m.id));
    for (const k of new Set(fit.map((m) => m.type))) if (AI_NAMES[k]) requestAnimationFrame(() => fx.contour(k));
    if (lb && lb.fx != null) requestAnimationFrame(() => fx.pulse(lb.fx, lb.fy));
  }
  refreshControls(); draw(); local.renderMasks();
  const what = [...add.map((m) => ({ sky: 'Himmel', subject: 'Motiv', background: 'Hintergrund' })[m.auto]), ...(lb ? ['Unschärfe'] : [])].join(', ');
  if (!opts.silent) commit(`Auto: ${what} (${p.name || 'Standard'})`);
  if (S.autoUndo && S.autoUndo.id === S.id) S.autoUndo.after = autoSnap(S.recipe);
  updateAutoButtons();
}
/**
 * The AI masks must not burn anything out that the global automatic kept: if they push (many)
 * more colour channels or bright parts to the limit, what brightens and adds colour in them is
 * scaled back until it fits.
 */
function clipGuardMasks(keep, add) {
  if (!add.length || !S.recipe) return;
  const PUSH = ['exposure', 'saturation', 'clarity', 'dehaze', 'contrast', 'whites'];
  const orig = add.map((m) => ({ ...m.adj }));
  const at = (f) => {
    add.forEach((m, i) => { for (const k of PUSH) if (orig[i][k] > 0) m.adj[k] = k === 'exposure' ? Math.round(orig[i][k] * f * 100) / 100 : Math.round(orig[i][k] * f); });
    return measure({ ...S.recipe, masks: [...keep, ...add] });
  };
  const b = measure({ ...S.recipe, masks: keep });
  const ok = (x) => x.chClip <= Math.max(b.chClip * 1.3 + 0.003, 0.006) && x.ch2 <= b.ch2 + 0.002 && x.clipHi <= b.clipHi + 0.002;
  if (ok(at(1))) return;
  let lo = 0, hi = 1;
  for (let i = 0; i < 6; i++) { const f = (lo + hi) / 2; if (ok(at(f))) lo = f; else hi = f; }
  at(lo);
}
/** "Auto" looks pressed while the automatic result is active (click again = undo) */
/** Auto is working (recognition, AI masks): the button shows it at once */
function autoBusy(d) {
  if (d > 0 && !S.autoBusyN) { S.autoBusyT0 = performance.now(); setTimeout(() => depthScan(), 260); }
  S.autoBusyN = Math.max(0, (S.autoBusyN || 0) + d);
  document.querySelectorAll('.auto-btn, #ah-btn, #m-bar [data-act=auto]').forEach((b) => b.classList.toggle('busy', S.autoBusyN > 0));
  renderAutoStatus();
}
function updateAutoButtons() {
  const a = S.autoUndo;
  const on = !!(a && S.recipe && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after);
  document.querySelectorAll('.auto-btn, #ah-btn, #m-bar [data-act=auto]').forEach((b) => {
    b.classList.toggle('on', on);
    b.classList.toggle('busy', (S.autoBusyN || 0) > 0);
    const prof = activeAutoProfile();
    b.title = on ? 'Automatik zurücknehmen' : `Automatische Korrektur${prof.id === 'std' ? '' : ` – Profil „${prof.name}“`}`;
  });
  renderAutoStatus();
}
/**
 * The big Auto button (desktop) with the profile, and what the KI-Automatik recognised: stays shown
 * while that result is part of the photo (until it is taken back, another profile is applied or
 * another photo opens). On the phone a small chip on the photo.
 */
function renderAutoStatus() {
  const prof = activeAutoProfile();
  const lbl = $('#ah-prof');
  if (lbl) lbl.textContent = prof.name;
  const sc = S.sceneShown && S.sceneShown.id === S.id && S.sceneShown.target === S.target ? S.sceneShown : null;
  const busy = (S.autoBusyN || 0) > 0;
  const on = !!(S.autoUndo && S.recipe && S.autoUndo.id === S.id && S.autoUndo.target === S.target && autoSnap(S.recipe) === S.autoUndo.after);
  const st = $('#ah-status');
  if (st) {
    st.replaceChildren();
    st.classList.toggle('scene', !!sc);
    if (busy && prof.smart && !sc) st.append('Motiv wird erkannt …');
    else if (sc) st.append(h('span', { class: 'ah-k' }, 'Erkannt:'), ' ', sc.found);
    else st.append(on ? 'Angewendet – nochmal klicken nimmt es zurück' : (prof.smart ? 'erkennt das Motiv und passt sich an' : autoSummary(prof)));
    st.title = st.textContent;
  }
  const chip = $('#scene-chip');
  if (chip) {
    chip.textContent = sc ? `KI: ${sc.found}` : '';
    chip.classList.toggle('hidden', !sc || S.view !== 'develop');
  }
}

// ---------------------------------------------------------------- auto profiles
/**
 * An auto profile steers autoTone(): ev shifts the target brightness, contrast is
 * added to the contrast found, the other values scale what each step finds
 * (100 % = standard, 0 = leave the slider alone), scene = detect night / low-key shots.
 */
// Standard: tuned on a photo developed by hand (brilliance, slightly more colour, clear sky,
// subject a little lifted and warmer, background a little darker and calmer)
const AUTO_DEF = { ev: 0, contrast: 0, tone: 50, highlights: 100, shadows: 100, whites: 100, blacks: 100, dehaze: 100, vibrance: 100, scene: true,
  saturation: 5, wb: 60, warmth: 0, detail: 100, noise: 100, sky: 100, subject: 60, background: 80, bokeh: 0,
  // KI-Entrauschen first: off / detect (noise measured: nrLevel) / iso (from nrIso on); then a new DNG
  nr: 'off', nrIso: 3200, nrLevel: 'clear', nrStrength: 50 };
/** all values of a profile; one from before sharpening and noise reduction were two sliders: both as the one */
function fullProfile(p) { return { ...AUTO_DEF, ...p, noise: p.noise ?? p.detail ?? AUTO_DEF.noise }; }
const NR_NAME = /-Enhanced-NR\.dng$/i; // what KI-Entrauschen names its DNG
const NR_MODES = { off: 'Nie', detect: 'Wenn Rauschen erkannt wird', iso: 'Ab einem ISO-Wert' };
const NR_LEVELS = { light: 'schon bei leichtem Rauschen', clear: 'bei deutlichem Rauschen', strong: 'nur bei starkem Rauschen' };
const NR_ISOS = [800, 1600, 3200, 6400, 12800, 25600];
const signed = (v) => `${v > 0 ? '+' : ''}${v}`;
const AUTO_PARAMS = [
  { k: 'ev', label: 'Helligkeit', min: -1, max: 1, step: 0.05, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`, title: 'Verschiebt die Zielhelligkeit (in Blendenstufen)' },
  { k: 'contrast', label: 'Kontrast', min: -30, max: 30, step: 1, fmt: (v) => `${v > 0 ? '+' : ''}${v}`, title: 'Wird zum gefundenen Kontrast addiert' },
  { k: 'tone', label: 'Brillanz', min: 0, max: 100, step: 5, fmt: (v) => (v ? String(v) : 'aus'), title: 'Lichter dunkler und Tiefen heller als Grundwert, Weiß- und Schwarzpunkt holen den vollen Umfang zurück: mehr Zeichnung und Leuchten' },
  { k: 'highlights', label: 'Lichter retten', min: 0, max: 200, step: 5, pct: true, title: 'Wie stark ausgefressene Lichter zurückgeholt werden' },
  { k: 'shadows', label: 'Tiefen aufhellen', min: 0, max: 200, step: 5, pct: true, title: 'Wie stark abgesoffene Schatten geöffnet werden' },
  { k: 'whites', label: 'Weißpunkt', min: 0, max: 200, step: 5, pct: true, title: 'Wie weit die hellsten Stellen an Weiß herangeführt werden' },
  { k: 'blacks', label: 'Schwarzpunkt', min: 0, max: 200, step: 5, pct: true, title: 'Wie weit die dunkelsten Stellen an Schwarz herangeführt werden' },
  { k: 'dehaze', label: 'Dunst entfernen', min: 0, max: 200, step: 5, pct: true, title: 'Nur bei flauen, dunstigen Fotos' },
  { k: 'vibrance', label: 'Dynamik', min: 0, max: 200, step: 5, pct: true, title: 'Farbigkeit: blasse Fotos bekommen mehr' },
  { k: 'saturation', label: 'Sättigung', min: -100, max: 50, step: 1, fmt: (v) => (v === -100 ? 'Schwarzweiß' : signed(v)), group: 'Farbe', title: 'Wird als Sättigung gesetzt: −100 = Schwarzweiß, + = kräftigere Farben' },
  { k: 'wb', label: 'Weißabgleich', min: 0, max: 100, step: 5, pct: true, title: 'Farbstich ausgleichen (100 % = ganz neutral). Starke Stimmungen wie Sonnenuntergang werden nur abgeschwächt' },
  { k: 'warmth', label: 'Wärme', min: -40, max: 40, step: 1, fmt: signed, title: 'Danach wärmer (+) oder kühler (−) als neutral' },
  { k: 'detail', label: 'Schärfen', min: 0, max: 200, step: 5, pct: true, group: 'Details', title: 'Schärfen nach ISO-Wert der Aufnahme: bei hohem ISO weniger und nur an Kanten (sichtbar in der 1:1-Ansicht und im Export)' },
  { k: 'noise', label: 'Rauschreduzierung', min: 0, max: 200, step: 5, pct: true, title: 'Einfache Rauschreduzierung nach ISO-Wert der Aufnahme; entfällt bei KI-entrauschten Fotos' },
  { k: 'sky', label: 'Himmel zurückholen', min: 0, max: 200, step: 5, pct: true, ai: 'sky', group: 'KI', title: 'KI erkennt den Himmel und legt eine Maske an: heller Himmel wird abgedunkelt und bekommt Farbe zurück' },
  { k: 'subject', label: 'Motiv aufhellen', min: 0, max: 200, step: 5, pct: true, ai: 'subject', title: 'KI erkennt Person / Hauptmotiv: etwas heller (bei Gegenlicht mehr), Haut weicher' },
  { k: 'background', label: 'Hintergrund abdunkeln', min: 0, max: 200, step: 5, pct: true, ai: 'subject', title: 'KI erkennt Person / Hauptmotiv: alles drumherum dunkler und ruhiger' },
  { k: 'bokeh', label: 'Hintergrund unscharf', min: 0, max: 100, step: 1, fmt: (v) => (v ? String(v) : 'aus'), ai: 'depth', title: 'KI berechnet die Tiefe, scharf bleibt das Motiv (Gesicht), der Hintergrund wird unscharf (Wert = Unschärfe der Objektivunschärfe)' },
];
const BUILTIN_AUTO = [
  { id: 'std', name: 'Standard', builtin: true },
  // gentle: little brilliance, no AI masks
  { id: 'smart', name: 'KI-Automatik', builtin: true, smart: true },
  // the same, and with a person, animal or close-up the background goes out of focus (not with landscapes)
  { id: 'smart-bokeh', name: 'KI-Automatik + Unschärfe', builtin: true, smart: true, bokeh: 30 },
  // the same, and a noisy photo is KI-entrauscht first (a new DNG, the automatic goes there)
  { id: 'smart-nr', name: 'KI-Automatik + Entrauschen', builtin: true, smart: true, nr: 'detect' },
  { id: 'natural', name: 'Natürlich', builtin: true, tone: 25, contrast: -5, highlights: 70, shadows: 60, whites: 70, blacks: 70, dehaze: 50, vibrance: 50, saturation: 0, wb: 50, detail: 80, sky: 0, subject: 0, background: 0 },
  { id: 'punchy', name: 'Kräftig', builtin: true, tone: 65, contrast: 12, blacks: 140, dehaze: 150, vibrance: 170, saturation: 8, detail: 120, sky: 120, background: 100 },
  { id: 'sky', name: 'Himmel zurückholen', builtin: true, highlights: 130, whites: 80, sky: 160 },
  { id: 'bright', name: 'Hell & luftig', builtin: true, tone: 35, ev: 0.3, contrast: -8, shadows: 140, blacks: 50, vibrance: 110, sky: 70, subject: 80, background: 0 },
  { id: 'moody', name: 'Dunkel & stimmungsvoll', builtin: true, tone: 40, ev: -0.35, contrast: 10, shadows: 40, blacks: 150, vibrance: 70, saturation: 0, wb: 30, sky: 120, subject: 40, background: 140 },
  { id: 'warm', name: 'Warm', builtin: true, wb: 70, warmth: 20, vibrance: 110 },
  { id: 'cool', name: 'Kühl', builtin: true, wb: 70, warmth: -18, contrast: 4 },
  { id: 'pop', name: 'Pop', builtin: true, tone: 65, saturation: 22, vibrance: 150, contrast: 12, dehaze: 130, blacks: 120, detail: 120, sky: 120 },
  // portraits: soft (less brilliance), the person lifted; "dunkler Hintergrund" darkens around it
  { id: 'portrait', name: 'Portrait Studio', builtin: true, tone: 25, contrast: -5, shadows: 120, vibrance: 80, saturation: -4, wb: 70, warmth: 6, detail: 60, sky: 60, subject: 100, background: 0 },
  { id: 'portrait-bokeh', name: 'Portrait Studio Bokeh', builtin: true, tone: 25, contrast: -5, shadows: 120, vibrance: 80, saturation: -4, wb: 70, warmth: 6, detail: 60, sky: 60, subject: 100, background: 0, bokeh: 25 },
  { id: 'portrait-dark', name: 'Portrait dunkler Hintergrund', builtin: true, tone: 40, contrast: 8, blacks: 120, vibrance: 80, saturation: 0, wb: 70, warmth: 4, detail: 60, sky: 80, subject: 80, background: 140 },
  { id: 'portrait-dark-bokeh', name: 'Portrait dunkler Hintergrund Bokeh', builtin: true, tone: 40, contrast: 8, blacks: 120, vibrance: 80, saturation: 0, wb: 70, warmth: 4, detail: 60, sky: 80, subject: 80, background: 140, bokeh: 25 },
  { id: 'bw', name: 'Schwarz-Weiß', builtin: true, tone: 60, saturation: -100, vibrance: 0, contrast: 18, whites: 120, blacks: 130, dehaze: 120, wb: 100 },
].map((p) => (fullProfile(p)));
S.autoPresets = { active: null, presets: [], hidden: [], order: [] };
// (tests: the automatic in the browser against the one on the server, tests/autoserver.mjs)
window.__darkroomAuto = { autoTone: (...a) => autoTone(...a), profiles: () => allAutoProfiles(), AUTO_DEF, AUTO_PARAMS, SCENE_ADJ: () => SCENE_ADJ, SCENE_LABEL: () => SCENE_LABEL,
  setScene: (id, sc) => sceneCache.set(id, sc), smartProfile: (p, sc) => smartProfile(p, sc) };
// a built-in profile can be edited: the changed version is stored under the same id
const BUILTIN_IDS = new Set(BUILTIN_AUTO.map((p) => p.id));
const allAutoProfiles = () => {
  const own = S.autoPresets.presets || [];
  const ov = new Map(own.filter((q) => BUILTIN_IDS.has(q.id)).map((q) => [q.id, q]));
  const all = [
    ...BUILTIN_AUTO.map((b) => (ov.has(b.id) ? { ...fullProfile(ov.get(b.id)), id: b.id, builtin: true, edited: true } : b)),
    ...own.filter((q) => !BUILTIN_IDS.has(q.id)).map((q) => fullProfile(q)),
  ];
  // the own order (settings); profiles it does not know yet come last
  const pos = new Map((S.autoPresets.order || []).map((id, i) => [id, i]));
  return pos.size ? all.sort((x, y) => (pos.get(x.id) ?? 1e6) - (pos.get(y.id) ?? 1e6)) : all;
};
/** the profiles offered for choosing (hidden ones not, except the one in use: keep) */
const autoHidden = (id) => (S.autoPresets.hidden || []).includes(id);
const shownAutoProfiles = (keep) => allAutoProfiles().filter((p) => p.id === keep || !autoHidden(p.id));
function activeAutoProfile() {
  return allAutoProfiles().find((p) => p.id === S.autoPresets.active) || BUILTIN_AUTO[0];
}
async function loadAutoPresets() {
  try { S.autoPresets = await api('/api/auto-presets'); } catch { S.autoPresets = { active: null, presets: [], hidden: [], order: [] }; }
  autoDefault();
  updateAutoButtons();
}
/**
 * The auto profile each time the editor is opened (settings: "Auto-Profil beim Öffnen"; default
 * KI-Automatik). "last" keeps whatever was chosen last. Only for this visit: not stored.
 */
function autoDefault() {
  const want = settings.autoDefault || 'smart';
  if (want === 'last') return;
  const p = allAutoProfiles().find((x) => x.id === want) || BUILTIN_AUTO.find((x) => x.id === 'smart');
  S.autoPresets.active = p.id === 'std' ? null : p.id;
  updateAutoButtons();
}
async function storeAutoPresets() {
  try { await api('/api/auto-presets', { method: 'PUT', json: S.autoPresets }); } catch (e) { toast('Auto-Profile: ' + e.message, { error: true }); }
}
// ---------------------------------------------------------------- KI-Automatik
/** what changes per scene, added to the profile (weighted by how sure the recognition is) */
const SCENE_ADJ = {
  portrait: { tone: -10, shadows: 10, vibrance: -20, saturation: -5, wb: 10, warmth: 1, detail: -25, noise: -25, subject: 40, sky: -30 },
  group: { tone: -5, shadows: 10, vibrance: -10, warmth: 1, detail: -15, noise: -15, subject: 20, background: -60, sky: -20 },
  landscape: { tone: 15, contrast: 5, dehaze: 40, vibrance: 30, detail: 10, noise: 10, sky: 20, subject: -60, background: -80 },
  sunset: { wb: -45, warmth: 8, highlights: 30, whites: -20, vibrance: 25, dehaze: -30, sky: -60, subject: -30, background: -50 },
  night: { ev: -0.2, tone: -20, shadows: -50, blacks: 30, vibrance: -20, wb: -20, detail: 20, noise: 20, sky: -100, subject: -40, background: -80 },
  city: { tone: 10, contrast: 5, dehaze: 15, vibrance: -10, saturation: -3, detail: 20, noise: 20, subject: -60, background: -80 },
  interior: { shadows: 30, highlights: 20, wb: 20, vibrance: -10, sky: -100, subject: -40, background: -80 },
  food: { tone: -10, contrast: 6, warmth: 8, saturation: 6, vibrance: 20, wb: 10, detail: 20, noise: 20, sky: -100, subject: -60, background: -60 },
  animal: { detail: 20, noise: 20, sky: -20, subject: -20, background: -30 },
  macro: { vibrance: 20, detail: 30, noise: 30, sky: -100, subject: -30, background: -40 },
  snow: { ev: 0.3, whites: 30, wb: 30, warmth: -4, vibrance: -10, highlights: 10 },
  beach: { ev: 0.15, tone: 5, dehaze: 10, vibrance: 20, warmth: 4 },
  fog: { tone: -20, contrast: -6, dehaze: -90, vibrance: -20, sky: -70, background: -60 },
  stage: { tone: -10, shadows: -30, blacks: 20, wb: -40, vibrance: 10, detail: 20, noise: 20, sky: -100, background: -60 },
  document: { tone: -50, contrast: 15, saturation: -10, vibrance: -60, whites: 40, wb: 40, sky: -100, subject: -60, background: -80 },
};
const SCENE_LABEL = { portrait: 'Porträt', group: 'Personengruppe', landscape: 'Landschaft', sunset: 'Sonnenuntergang', night: 'Nacht',
  city: 'Stadt & Architektur', interior: 'Innenraum', food: 'Essen', animal: 'Tier', macro: 'Nahaufnahme', snow: 'Schnee',
  beach: 'Strand & Meer', fog: 'Nebel', stage: 'Bühne & Konzert', document: 'Dokument' };
const sceneCache = new Map();
const sceneFlight = new Map(); // requests on their way (prefetch and a click share one)
/** with the KI-Automatik chosen: ask for the scene as soon as a photo opens, so Auto is quick */
function prefetchScene(id) { if (id && activeAutoProfile().smart) sceneFor(id).catch(() => {}); }
async function sceneFor(id) {
  // only the recognition is kept (it does not change); faces and a missing service are asked again
  if (sceneCache.has(id)) return sceneCache.get(id);
  if (!sceneFlight.has(id)) {
    sceneFlight.set(id, api(`/api/scene/${id}`).then((sc) => { if (sc.source === 'ml') sceneCache.set(id, sc); return sc; })
      .finally(() => setTimeout(() => sceneFlight.delete(id), 0)));
  }
  return sceneFlight.get(id);
}
/** weights per scene from the recognition (Immich ML), the faces Immich found and the EXIF data */
function sceneWeights(sc) {
  const w = {};
  for (const x of sc?.scenes || []) if (x.p >= 0.1 && SCENE_ADJ[x.key]) w[x.key] = x.p;
  const f = sc?.faces;
  if (f && f.count) {
    // a face filling a good part of the picture is a portrait, several faces a group
    const portrait = clamp((f.maxArea - 0.008) / 0.05, 0, 1);
    if (f.count >= 3) w.group = Math.max(w.group || 0, clamp(f.sumArea / 0.03, 0.3, 0.9));
    else w.portrait = Math.max(w.portrait || 0, portrait * 0.9);
  }
  if (sc && sc.source !== 'ml') {
    // without the recognition: night / stage from the exposure (high ISO, long time)
    const x = sc.exif || {};
    if ((+x.iso || 0) >= 3200 && (+x.exposureSeconds || 0) >= 1 / 30) w.night = Math.max(w.night || 0, 0.5);
  }
  return w;
}
function smartProfile(base, sc) {
  const w = sceneWeights(sc);
  const out = fullProfile(base);
  for (const [k, wt] of Object.entries(w)) {
    for (const [pk, d] of Object.entries(SCENE_ADJ[k])) out[pk] = (+out[pk] || 0) + d * wt;
  }
  if (base.bokeh) {
    // the blur only where there is a subject to set free: people, animals, close-ups, food
    const subj = Math.max(w.portrait || 0, (w.group || 0) * 0.7, w.animal || 0, w.macro || 0, (w.food || 0) * 0.8);
    const wide = Math.max(w.landscape || 0, w.city || 0, w.night || 0, w.document || 0, w.fog || 0, w.snow || 0, w.beach || 0, w.sunset || 0, w.stage || 0);
    out.bokeh = base.bokeh * clamp(subj / 0.5, 0, 1) * (subj >= wide ? 1 : 0.5 * (subj >= 0.25));
  }
  for (const d of AUTO_PARAMS) {
    if (out[d.k] === undefined) continue;
    out[d.k] = clamp(out[d.k], d.min, d.max);
    out[d.k] = d.step < 1 ? Math.round(out[d.k] * 100) / 100 : Math.round(out[d.k]);
  }
  const shown = Object.entries(w).filter(([, v]) => v >= 0.25).sort((a, b) => b[1] - a[1]).map(([k]) => SCENE_LABEL[k]);
  out.found = shown.length ? shown.join(' · ') : (sc?.source === 'ml' ? 'nichts Besonderes – Standard' : 'ohne Immich-KI – Standard');
  out.name = `KI: ${shown.length ? shown.join(' · ') : 'Standard'}`;
  out.smart = false;
  return out;
}
function autoSummary(p) {
  const parts = [];
  if (p.ev) parts.push(`${p.ev > 0 ? '+' : ''}${(+p.ev).toFixed(2)} EV`);
  if (p.contrast) parts.push(`Kontrast ${signed(p.contrast)}`);
  if (p.saturation === -100) parts.push('Schwarzweiß');
  else if (p.saturation) parts.push(`Sättigung ${signed(p.saturation)}`);
  if (p.warmth) parts.push(p.warmth > 0 ? `wärmer ${signed(p.warmth)}` : `kühler ${p.warmth}`);
  if (p.bokeh) parts.push(`Hintergrund unscharf ${p.bokeh} (KI)`);
  for (const d of AUTO_PARAMS) if (d.pct && p[d.k] !== AUTO_DEF[d.k]) parts.push(p[d.k] ? `${d.label} ${p[d.k]} %${d.ai ? ' (KI)' : ''}` : `${d.label} aus`);
  if (!p.scene) parts.push('ohne Szenenerkennung');
  if (p.nr === 'detect') parts.push(`vorher KI-Entrauschen ${NR_LEVELS[p.nrLevel] || NR_LEVELS.clear}`);
  if (p.nr === 'iso') parts.push(`vorher KI-Entrauschen ab ISO ${p.nrIso}`);
  if (p.smart) return ['erkennt das Motiv (Immich-KI, Gesichter) und passt sich an', ...parts].join(' · ');
  return parts.join(' · ') || 'Ausgewogene Automatik';
}
function closeAutoMenu(restore = true) {
  const m = $('#auto-menu');
  if (!m) return;
  if (restore && m.__cancel) m.__cancel();
  m.remove();
}
function placeAutoMenu(menu, anchor) {
  document.body.append(menu);
  const r = anchor?.getBoundingClientRect();
  if (S.mobile || !r || !r.width) { // phone: above the bottom bar, full width
    menu.classList.add('sheet');
    return;
  }
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - menu.offsetHeight - 8, r.bottom + 6))}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
}
/** the list of profiles: choose (and apply), edit, delete, create */
function openAutoMenu(anchor) {
  closeAutoMenu();
  const menu = h('div', { id: 'auto-menu', class: 'menu auto-menu', role: 'menu' });
  menu.append(h('div', { class: 'menu-title' }, 'Auto-Profil'));
  const act = activeAutoProfile();
  for (const p of shownAutoProfiles(act.id)) {
    const row = h('div', { class: 'ap-row' });
    const b = h('button', { role: 'menuitem', class: 'ap-pick' + (p.id === act.id ? ' current' : ''), 'data-id': p.id, title: 'Auswählen und anwenden',
      onclick: async () => {
        S.autoPresets.active = p.id === 'std' ? null : p.id;
        closeAutoMenu(false);
        updateAutoButtons();
        storeAutoPresets();
        if (S.recipe && S.px) { autoTone(p, { force: true }); toast(`Auto „${p.name}“ angewendet.`, { ms: 1500 }); }
      } }, (p.id === act.id ? '✓ ' : '') + p.name, h('small', {}, autoSummary(p)));
    row.append(b);
    row.append(h('button', { class: 'ap-act', title: 'Bearbeiten', 'aria-label': `${p.name} bearbeiten`, onclick: () => editAutoProfile(p, anchor) }, '✎'));
    if (p.edited) {
      row.append(h('button', { class: 'ap-act ap-reset', title: 'Auf die mitgelieferte Fassung zurücksetzen', 'aria-label': `${p.name} zurücksetzen`,
        onclick: async () => {
          const orig = BUILTIN_AUTO.find((b) => b.id === p.id);
          if (!confirm(`„${p.name}“ auf die mitgelieferte Fassung „${orig.name}“ zurücksetzen?`)) return;
          await dropAutoProfile(p);
          openAutoMenu(anchor);
        } }, '↺'));
    }
    if (!p.builtin) {
      row.append(h('button', { class: 'ap-act ap-del', title: 'Löschen', 'aria-label': `${p.name} löschen`,
        onclick: async () => {
          if (!confirm(`Auto-Profil „${p.name}“ löschen?`)) return;
          await dropAutoProfile(p);
          openAutoMenu(anchor);
        } }, '✕'));
    }
    menu.append(row);
  }
  menu.append(h('hr'), h('button', { role: 'menuitem', id: 'btn-auto-new', onclick: () => editAutoProfile(null, anchor) }, 'Neues Profil …',
    h('small', {}, `Ausgehend von „${act.name}“, mit Vorschau am aktuellen Foto`)),
    h('button', { role: 'menuitem', id: 'btn-auto-manage', onclick: () => {
      closeAutoMenu();
      settings.setGroups = { ...(settings.setGroups || {}), auto: true }; storeSettings();
      openSettings();
      $('#modal details[data-g=auto]')?.scrollIntoView({ block: 'start' });
    } }, 'Profile verwalten …', h('small', {}, 'Ausblenden, umbenennen, klonen (Einstellungen)')));
  placeAutoMenu(menu, anchor);
}
/** the fields of a profile; draft is changed in place, changed() is called for what a preview shows */
function autoProfileForm(draft, nameValue, changed = () => {}) {
  const out = [];
  const name = h('input', { type: 'text', id: 'ap-name', maxlength: 40, value: nameValue, placeholder: 'Name, z. B. „Landschaft“' });
  out.push(h('label', { class: 'ap-field' }, h('span', {}, 'Name'), name));
  const scene = h('input', { type: 'checkbox', id: 'ap-scene', checked: draft.scene !== false });
  scene.addEventListener('change', () => { draft.scene = scene.checked; changed(); });
  out.push(h('div', { class: 'ap-group' }, 'Tonwert'));
  for (const d of AUTO_PARAMS) {
    if (d.k === 'saturation') out.push(h('label', { class: 'ap-check', title: 'Nachtaufnahmen und dunkle Motive bleiben dunkel' }, scene, h('span', {}, 'Nacht- und Low-Key-Fotos erkennen')));
    if (d.group) out.push(h('div', { class: 'ap-group' }, d.group));
    const r = h('input', { type: 'range', min: d.min, max: d.max, step: d.step, 'data-k': d.k });
    r.value = String(draft[d.k]);
    const val = h('span', { class: 'ap-val' });
    const show = () => { val.textContent = d.pct ? (draft[d.k] ? `${draft[d.k]} %` : 'aus') : d.fmt(+draft[d.k]); };
    show();
    const def = AUTO_DEF[d.k];
    r.addEventListener('input', () => { draft[d.k] = d.step < 1 ? Math.round(+r.value * 100) / 100 : Math.round(+r.value); show(); changed(); });
    r.addEventListener('dblclick', () => { draft[d.k] = def; r.value = String(def); show(); changed(); });
    const noAi = d.ai && !aiAvailable(d.ai);
    out.push(h('label', { class: 'ap-slider' + (d.ai ? ' ap-ai' : ''), title: d.title + ' – Doppelklick: Standard' },
      h('span', {}, d.label, d.ai ? h('b', { class: 'ap-ki', title: noAi ? 'KI-Modell nicht verfügbar: wird übersprungen' : 'Nutzt KI (braucht beim ersten Mal 1–2 Sekunden)' }, noAi ? 'KI ✕' : 'KI') : ''), r, val));
  }
  // KI-Entrauschen first (only in "Auto verbessern" for many photos it runs by itself; in the editor Auto offers it)
  const sel = (id, opts, val, on) => {
    const s = h('select', { id }, ...Object.entries(opts).map(([k, v]) => h('option', { value: k }, v)));
    s.value = String(val);
    s.addEventListener('change', () => { on(s.value); sync(); });
    return s;
  };
  const nrMode = sel('ap-nr', NR_MODES, draft.nr || 'off', (v) => { draft.nr = v; });
  const nrLevel = sel('ap-nr-level', NR_LEVELS, draft.nrLevel || 'clear', (v) => { draft.nrLevel = v; });
  const nrIso = sel('ap-nr-iso', Object.fromEntries(NR_ISOS.map((i) => [i, `ab ISO ${i}`])), draft.nrIso || 3200, (v) => { draft.nrIso = +v; });
  const nrAmt = h('input', { type: 'range', min: 0, max: 100, step: 5, id: 'ap-nr-strength', value: draft.nrStrength ?? 50 });
  const nrOut = h('span', { class: 'ap-val' }, String(nrAmt.value));
  nrAmt.addEventListener('input', () => { draft.nrStrength = +nrAmt.value; nrOut.textContent = nrAmt.value; });
  const lvRow = h('label', { class: 'ap-field' }, h('span', {}, 'Wann'), nrLevel);
  const isoRow = h('label', { class: 'ap-field' }, h('span', {}, 'Wann'), nrIso);
  const amtRow = h('label', { class: 'ap-slider', title: 'Wie viel vom Ergebnis des Netzes verwendet wird' }, h('span', {}, 'Stärke'), nrAmt, nrOut);
  const show = (el, on) => { el.style.display = on ? '' : 'none'; };
  const sync = () => { show(lvRow, draft.nr === 'detect'); show(isoRow, draft.nr === 'iso'); show(amtRow, draft.nr === 'detect' || draft.nr === 'iso'); };
  sync();
  out.push(h('div', { class: 'ap-group' }, 'KI-Entrauschen vorher'),
    h('label', { class: 'ap-field', title: 'Erzeugt ein neues DNG „…-Enhanced-NR.dng“ über dem Original; die Automatik wird dann darauf angewendet. Im Editor bietet Auto das an, bei „Auto verbessern“ für mehrere Fotos geschieht es von selbst.' },
      h('span', {}, 'Entrauschen'), nrMode), lvRow, isoRow, amtRow);
  return { name, els: out };
}
/** stores a profile (p: the one being changed, null: a new one); null if the name is missing or taken */
function putAutoProfile(draft, p, nameEl) {
  const nm = nameEl.value.trim();
  if (!nm) { nameEl.focus(); toast('Bitte einen Namen eingeben.', { ms: 1800 }); return null; }
  if (allAutoProfiles().some((q) => q.name.toLowerCase() === nm.toLowerCase() && q.id !== p?.id)) { nameEl.focus(); toast(`Ein Profil „${nm}“ gibt es schon.`, { ms: 2000 }); return null; }
  const rec = { ...draft, name: nm, id: p?.id || `u${Date.now().toString(36)}` };
  delete rec.builtin; delete rec.edited;
  if (p && S.autoPresets.presets.some((q) => q.id === p.id)) S.autoPresets.presets = S.autoPresets.presets.map((q) => (q.id === p.id ? rec : q));
  else S.autoPresets.presets.push(rec); // new, or the first change of a built-in profile
  return rec;
}
/** deletes an own profile / puts a built-in one back to the original */
async function dropAutoProfile(p) {
  S.autoPresets.presets = S.autoPresets.presets.filter((q) => q.id !== p.id);
  if (!p.builtin) {
    S.autoPresets.hidden = (S.autoPresets.hidden || []).filter((x) => x !== p.id);
    S.autoPresets.order = (S.autoPresets.order || []).filter((x) => x !== p.id);
    if (S.autoPresets.active === p.id) S.autoPresets.active = null;
    if (settings.autoBatch === p.id || settings.autoDefault === p.id) {
      if (settings.autoBatch === p.id) settings.autoBatch = '';
      if (settings.autoDefault === p.id) settings.autoDefault = 'smart';
      storeSettings();
    }
  }
  await storeAutoPresets();
  updateAutoButtons();
}
/** create (p = null) or edit a profile (own or built-in); every change is previewed live on the open photo */
function editAutoProfile(p, anchor) {
  closeAutoMenu();
  const base = p || activeAutoProfile();
  const draft = fullProfile(base);
  const live = !!(S.recipe && S.px);
  const before = live ? autoTake(S.recipe) : null;
  const beforeUndo = S.autoUndo;
  const restore = () => {
    if (!live || !S.recipe) return;
    S.autoRun = (S.autoRun || 0) + 1; // a sky still loading must not come back
    autoPut(S.recipe, before);
    S.autoUndo = beforeUndo;
    refreshControls(); draw(); local.renderMasks(); updateAutoButtons();
  };
  let tm = 0;
  const preview = () => {
    if (!live) return;
    clearTimeout(tm);
    tm = setTimeout(() => { if (S.recipe && S.px) autoTone(draft, { force: true, silent: true, before }); }, 120);
  };
  const { name, els } = autoProfileForm(draft, p ? p.name : '', preview);
  const menu = h('div', { id: 'auto-menu', class: 'menu auto-menu ap-edit' });
  menu.append(h('div', { class: 'menu-title' }, p ? 'Auto-Profil bearbeiten' : 'Neues Auto-Profil'), ...els);
  menu.append(h('div', { class: 'ap-hint' }, live ? 'Vorschau am aktuellen Foto' : 'Öffne ein Foto, um die Wirkung zu sehen'));
  const save = h('button', { class: 'primary', id: 'ap-save', onclick: async () => {
    const rec = putAutoProfile(draft, p, name);
    if (!rec) return;
    clearTimeout(tm);
    S.autoPresets.active = rec.id;
    menu.__cancel = null;
    closeAutoMenu(false);
    if (live && S.recipe && S.px) autoTone(rec, { force: true, before });
    updateAutoButtons();
    await storeAutoPresets();
    toast(`Auto-Profil „${rec.name}“ gespeichert.`, { ms: 1800 });
  } }, 'Speichern');
  menu.append(h('div', { class: 'ap-buttons' },
    h('button', { onclick: () => { clearTimeout(tm); closeAutoMenu(true); } }, 'Abbrechen'), save));
  menu.__cancel = () => { clearTimeout(tm); restore(); };
  name.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') save.click();
    if (e.key === 'Escape') closeAutoMenu(true);
  });
  placeAutoMenu(menu, anchor);
  preview();
  name.focus();
}
document.addEventListener('pointerdown', (e) => {
  const m = $('#auto-menu');
  // the editor stays open while you look at the photo: only the list closes on outside clicks
  if (m && !m.classList.contains('ap-edit') && !e.target.closest('#auto-menu, .auto-more, #ah-more, #m-bar [data-act=auto], #m-bar [data-act=auto-more]')) closeAutoMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#auto-menu')) { e.stopPropagation(); closeAutoMenu(true); } }, true);

// ---------------------------------------------------------------- crop / rotate
function cancelCrop() {
  if (S.tool !== 'crop') return;
  S.recipe.geometry = S.cropBackup;
  S.tool = null;
  if (S.mobile && S.mcat === 'crop') setCat(S.prevCat || 'light'); else setTool(null);
  refreshControls(); layout(); draw();
}
function geoDims() { return orientedDims(S.recipe.geometry, S.px.w, S.px.h); }
function cropValid(crop, angle) {
  const [w1, h1] = geoDims();
  const M = geoMatrix({ ...S.recipe.geometry, angle }, w1, h1);
  const [x, y, w, hh] = crop;
  if (w <= 0 || hh <= 0 || x < -1e-6 || y < -1e-6 || x + w > 1 + 1e-6 || y + hh > 1 + 1e-6) return false;
  const pts = [[x, y], [x + w, y], [x, y + hh], [x + w, y + hh], [x + w / 2, y], [x + w / 2, y + hh], [x, y + hh / 2], [x + w, y + hh / 2]];
  for (const [px, py] of pts) {
    const [qx, qy] = applyH(M, px * w1, py * h1);
    if (!(qx >= -0.01 && qy >= -0.01 && qx <= w1 + 0.01 && qy <= h1 + 0.01)) return false;
  }
  return true;
}
function fitCrop(crop, angle) {
  // shrink around centre until valid
  if (cropValid(crop, angle)) return crop;
  const [x, y, w, hh] = crop, cx = x + w / 2, cy = y + hh / 2;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    const c2 = [cx - (w * m) / 2, cy - (hh * m) / 2, w * m, hh * m];
    if (cropValid(c2, angle)) lo = m; else hi = m;
  }
  let c2 = [cx - (w * lo) / 2, cy - (hh * lo) / 2, w * lo, hh * lo];
  // if the centre itself is outside the rotated image, pull to centre
  if (lo < 0.02) {
    const cc = [0.5 - w / 2, 0.5 - hh / 2, w, hh];
    return fitCrop(cc, angle);
  }
  return c2;
}
function aspectRatio() {
  const v = $('#aspect')?.value || 'free';
  if (v === 'free') return null;
  const [w1, h1] = geoDims();
  if (v === 'orig') return S.px.fullW / S.px.fullH * (S.recipe.geometry.rot % 2 ? (S.px.fullH / S.px.fullW) ** 2 : 1);
  const r = parseFloat(v);
  const g = S.recipe.geometry;
  const curLandscape = g.crop[2] * w1 >= g.crop[3] * h1;
  return curLandscape ? r : 1 / r;
}
/** the ratio chooser when the crop tool opens: "Original" (the default) unless the photo
 *  is already cut to another ratio – then that one (or "Frei"); a choice made for this photo stays */
function syncAspect() {
  const sel = $('#aspect');
  if (!sel || !S.px || S.aspectFor === S.id) return;
  const g = S.recipe.geometry, [w1, h1] = geoDims();
  const r = (g.crop[2] * w1) / (g.crop[3] * h1);
  const near = (a) => Math.abs(r / a - 1) < 0.01;
  sel.value = 'orig';
  if (near(aspectRatio())) return;
  const hit = ['1', '1.25', '1.3333', '1.5', '1.7778'].find((v) => near(+v) || near(1 / +v));
  sel.value = hit || 'free';
}
function applyAspect() {
  const ar = aspectRatio(); // pixel aspect w/h
  if (!ar) return;
  const g = S.recipe.geometry;
  const [w1, h1] = geoDims();
  let [x, y, w, hh] = g.crop;
  const cx = x + w / 2, cy = y + hh / 2;
  // keep area roughly, fit to ratio
  let pw = w * w1, ph = hh * h1;
  if (pw / ph > ar) pw = ph * ar; else ph = pw / ar;
  w = pw / w1; hh = ph / h1;
  g.crop = fitCrop([clamp(cx - w / 2, 0, 1 - w), clamp(cy - hh / 2, 0, 1 - hh), w, hh], g.angle);
  refreshControls(); layout(); draw(); commit('Seitenverhältnis');
}
function swapAspect() {
  const g = S.recipe.geometry;
  const [w1, h1] = geoDims();
  const [x, y, w, hh] = g.crop;
  const cx = x + w / 2, cy = y + hh / 2;
  let nw = (hh * h1) / w1, nh = (w * w1) / h1;
  const s = Math.min(1, 1 / nw, 1 / nh);
  nw *= s; nh *= s;
  g.crop = fitCrop([clamp(cx - nw / 2, 0, 1 - nw), clamp(cy - nh / 2, 0, 1 - nh), nw, nh], g.angle);
  refreshControls(); layout(); draw(); commit('Ausrichtung getauscht');
}
function rotate90(dir) {
  const g = S.recipe.geometry;
  const [x, y, w, hh] = g.crop;
  if (dir > 0) { g.crop = [1 - y - hh, x, hh, w]; g.rot = (g.rot + 1) % 4; }
  else { g.crop = [y, 1 - x - w, hh, w]; g.rot = (g.rot + 3) % 4; }
  refreshControls(); layout(); draw(); commit(dir > 0 ? 'Drehen rechts' : 'Drehen links');
}
function flipH() {
  const g = S.recipe.geometry;
  g.flip = !g.flip;
  if (g.rot % 2) g.rot = (g.rot + 2) % 4;
  g.angle = -g.angle;
  g.crop = [1 - g.crop[0] - g.crop[2], g.crop[1], g.crop[2], g.crop[3]];
  refreshControls(); layout(); draw(); commit('Spiegeln');
}

// angle slider: keep crop inside (hook into the generic slider)
const angleWatcher = () => {
  if (!S.recipe || !S.px) return;
  const g = S.recipe.geometry;
  const key = `${S.id}:${g.angle}:${JSON.stringify(g.persp)}:${g.constrain}:${g.rot}`;
  if (angleWatcher.last === key) return;
  const perspChanged = angleWatcher.lastPersp !== undefined && angleWatcher.lastPersp !== JSON.stringify(g.persp);
  angleWatcher.last = key; angleWatcher.lastPersp = JSON.stringify(g.persp);
  if (perspChanged && !g.constrain) return; // Transform only crops when "Zuschnitt beschränken" is on
  if (!cropValid(g.crop, g.angle)) {
    const base = angleWatcher.baseCrop && angleWatcher.baseFor === S.id ? angleWatcher.baseCrop : g.crop;
    g.crop = fitCrop(base.slice(), g.angle);
  }
};

function drawCropOverlay() {
  const svg = $('#overlay');
  if (S.tool !== 'crop' || !S.px) { svg.innerHTML = ''; return; }
  const sr = stage.getBoundingClientRect(), cr = imgRect();
  const ox = cr.left - sr.left, oy = cr.top - sr.top, W = cr.width, Hh = cr.height;
  const [x, y, w, hh] = S.recipe.geometry.crop;
  const X = ox + x * W, Y = oy + y * Hh, CW = w * W, CH = hh * Hh;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  svg.innerHTML = '';
  const path = `M0 0H${sr.width}V${sr.height}H0Z M${X} ${Y}V${Y + CH}H${X + CW}V${Y}Z`;
  svg.append(el('path', { d: path, class: 'shade', 'fill-rule': 'evenodd' }));
  for (let i = 1; i < 3; i++) {
    svg.append(el('line', { x1: X + (CW * i) / 3, y1: Y, x2: X + (CW * i) / 3, y2: Y + CH, class: 'grid-line' }));
    svg.append(el('line', { x1: X, y1: Y + (CH * i) / 3, x2: X + CW, y2: Y + (CH * i) / 3, class: 'grid-line' }));
  }
  svg.append(el('rect', { x: X, y: Y, width: CW, height: CH, class: 'move', 'data-h': 'move' }));
  svg.append(el('rect', { x: X, y: Y, width: CW, height: CH, class: 'frame', 'pointer-events': 'none' }));
  const hs = [['nw', X, Y], ['n', X + CW / 2, Y], ['ne', X + CW, Y], ['e', X + CW, Y + CH / 2], ['se', X + CW, Y + CH], ['s', X + CW / 2, Y + CH], ['sw', X, Y + CH], ['w', X, Y + CH / 2]];
  const big = S.mobile || coarse.matches;
  const hit = big ? 22 : 8, vis = big ? 7 : 6;
  for (const [n, hx, hy] of hs) {
    svg.append(el('rect', { x: hx - hit, y: hy - hit, width: 2 * hit, height: 2 * hit, class: 'hit', 'data-h': n, style: `cursor:${n}-resize` }));
    svg.append(el('rect', { x: hx - vis, y: hy - vis, width: 2 * vis, height: 2 * vis, class: 'handle' }));
  }
}

(() => {
  const svg = $('#overlay');
  let st = null;
  // two fingers (anywhere on the photo): the frame stays, the photo zooms and moves under it
  const fingers = new Map();
  let pin = null;
  stage.addEventListener('pointerdown', (e) => {
    if (S.tool !== 'crop' || !S.px || e.pointerType === 'mouse') return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size !== 2) return;
    e.preventDefault();
    if (st && S.cropView) { S.cropView = null; } // a frame drag with the first finger becomes the gesture
    st = null;
    if (!S.cropFill) { S.cropFill = true; layout(); draw(); }
    const [a, b] = [...fingers.values()], F = $('#overlay .frame')?.getBoundingClientRect();
    if (!F || !F.width) return;
    const [x, y, w, hh] = S.recipe.geometry.crop, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    // the point of the photo between the fingers
    pin = { d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), F, crop: [x, y, w, hh],
      px: x + ((mx - F.left) / F.width) * w, py: y + ((my - F.top) / F.height) * hh };
  }, true);
  stage.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    f.x = e.clientX; f.y = e.clientY;
    if (!pin || fingers.size < 2) return;
    const [a, b] = [...fingers.values()], g = S.recipe.geometry, F = pin.F;
    const [, , w0, h0] = pin.crop;
    // apart = zoom in (a smaller part of the photo fills the frame), together = zoom out (at most the whole photo)
    const s = clamp(Math.hypot(a.x - b.x, a.y - b.y) / pin.d0, Math.max(w0, h0), Math.min(w0 / 0.03, h0 / 0.03));
    const w = w0 / s, hh = h0 / s;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const x = pin.px - ((mx - F.left) / F.width) * w, y = pin.py - ((my - F.top) / F.height) * hh;
    const cand = [clamp(x, 0, 1 - w), clamp(y, 0, 1 - hh), w, hh];
    g.crop = cropValid(cand, g.angle) ? cand : fitCrop(cand, g.angle);
    layout(); draw();
  }, true);
  const fingerUp = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (pin && fingers.size < 2) { pin = null; rememberCrop(); }
  };
  stage.addEventListener('pointerup', fingerUp, true);
  stage.addEventListener('pointercancel', fingerUp, true);
  svg.addEventListener('pointerdown', (e) => {
    const hnd = e.target.getAttribute?.('data-h');
    if (!hnd || pin) return;
    e.preventDefault();
    const cr = imgRect();
    st = { hnd, x: e.clientX, y: e.clientY, crop: S.recipe.geometry.crop.slice(), W: cr.width, H: cr.height };
    // full-size frame: the photo holds still while a corner or edge is dragged
    if (S.cropFill && hnd !== 'move') S.cropView = { z: S.curZ, c: S.center.slice() };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!st) return;
    const g = S.recipe.geometry;
    const dx = (e.clientX - st.x) / st.W, dy = (e.clientY - st.y) / st.H;
    let [x, y, w, hh] = st.crop;
    let x2 = x + w, y2 = y + hh;
    const MIN = 0.03;
    if (st.hnd === 'move') {
      // full-size frame: the photo follows the finger under the frame (the frame moves the other way over the photo)
      const k = S.cropFill ? -1 : 1;
      const nx = clamp(x + k * dx, 0, 1 - w), ny = clamp(y + k * dy, 0, 1 - hh);
      // slide as far as allowed
      let lo = 0, hi = 1;
      const cand = (t) => [x + (nx - x) * t, y + (ny - y) * t, w, hh];
      if (cropValid(cand(1), g.angle)) lo = 1;
      else for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (cropValid(cand(m), g.angle)) lo = m; else hi = m; }
      g.crop = cand(lo);
      if (S.cropFill) { layout(); draw(); return; }
    } else {
      if (st.hnd.includes('w')) x = Math.min(x2 - MIN, x + dx);
      if (st.hnd.includes('e')) x2 = Math.max(x + MIN, x2 + dx);
      if (st.hnd.includes('n')) y = Math.min(y2 - MIN, y + dy);
      if (st.hnd.includes('s')) y2 = Math.max(y + MIN, y2 + dy);
      let nc = [x, y, x2 - x, y2 - y];
      const ar = aspectRatio();
      if (ar) {
        const [w1, h1] = geoDims();
        let pw = nc[2] * w1, ph = nc[3] * h1;
        const edgeOnlyV = st.hnd === 'n' || st.hnd === 's';
        const edgeOnlyH = st.hnd === 'e' || st.hnd === 'w';
        if (edgeOnlyV) pw = ph * ar; else if (edgeOnlyH) ph = pw / ar; else if (pw / ph > ar) ph = pw / ar; else pw = ph * ar;
        const nw = pw / w1, nh = ph / h1;
        // anchor at the opposite side
        const ax = st.hnd.includes('w') ? st.crop[0] + st.crop[2] - nw : edgeOnlyV ? st.crop[0] + st.crop[2] / 2 - nw / 2 : st.crop[0];
        const ay = st.hnd.includes('n') ? st.crop[1] + st.crop[3] - nh : edgeOnlyH ? st.crop[1] + st.crop[3] / 2 - nh / 2 : st.crop[1];
        nc = [ax, ay, nw, nh];
      }
      // interpolate from the start crop towards nc as far as valid
      const s0 = st.crop;
      const cand = (t) => s0.map((v, i) => v + (nc[i] - v) * t);
      if (cropValid(nc, g.angle)) g.crop = nc;
      else {
        let lo = 0, hi = 1;
        for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (cropValid(cand(m), g.angle)) lo = m; else hi = m; }
        g.crop = cand(lo);
      }
    }
    drawCropOverlay();
  });
  const end = () => { if (st) { st = null; rememberCrop(); if (S.cropView) cropRefit(); } };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
})();

// ====================================================================== presets / copy-paste / reset
const BUILTIN_PRESETS = [
  { name: 'Kräftig', builtin: true, recipe: { contrast: 20, vibrance: 30, saturation: 5, clarity: 15, blacks: -10 } },
  { name: 'Schatten & Lichter', builtin: true, recipe: { highlights: -60, shadows: 55, whites: 10, blacks: -5, clarity: 10 } },
  { name: 'Schwarzweiß', builtin: true, recipe: { saturation: -100, vibrance: 0, contrast: 25, clarity: 15, hsl: { hue: Array(8).fill(0), sat: Array(8).fill(0), lum: [10, 15, 10, -10, -15, -30, -20, 0] } } },
  { name: 'Matt / Film', builtin: true, recipe: { contrast: -10, saturation: -15, curve: { master: [[0, 0.07], [0.25, 0.22], [0.75, 0.8], [1, 0.95]] }, grain: { amount: 20, size: 30 }, grading: { shadows: { h: 195, s: 18, l: 0 }, highlights: { h: 40, s: 12, l: 0 } } } },
  { name: 'Warm & weich', builtin: true, recipe: { temp: 15, tint: 5, contrast: -10, clarity: -10, vibrance: 15, vignette: { amount: -15, midpoint: 50, feather: 70 } } },
];

async function loadPresets() {
  try { S.presets = await api('/api/presets'); } catch { S.presets = []; }
  renderPresets();
}
function renderPresets() {
  const ul = $('#presets'); ul.innerHTML = '';
  for (const p of [...BUILTIN_PRESETS, ...S.presets]) {
    const li = h('li', { title: p.builtin ? 'Vorgabe' : 'Eigene Vorgabe' }, h('span', {}, p.name));
    if (!p.builtin) {
      const x = h('span', { class: 'x', title: 'Löschen' }, '✕');
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        S.presets = S.presets.filter((q) => q !== p);
        await api('/api/presets', { method: 'PUT', json: S.presets });
        renderPresets();
      });
      li.append(x);
    }
    li.addEventListener('click', () => applyPartial(p.recipe, `Vorgabe: ${p.name}`, !p.builtin));
    ul.append(li);
  }
}
function applyPartial(part, label, full) {
  if (!S.recipe) return;
  const geo = clone(S.recipe.geometry), erase = clone(S.recipe.erase || []);
  const r = full ? defaultRecipe(S.mode) : clone(S.recipe);
  deepAssign(r, clone(part));
  r.geometry = geo; r.erase = erase; // both belong to this photo
  S.recipe = mergeRecipe(r, S.mode);
  refreshControls(); draw(); commit(label);
}
function deepAssign(d, s) {
  for (const [k, v] of Object.entries(s)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && d[k] && typeof d[k] === 'object') deepAssign(d[k], v);
    else d[k] = v;
  }
}
// removals (KI) are places in this photo: never part of presets / copied settings
function withoutGeometry(r) { const c = clone(r); delete c.geometry; delete c.erase; return c; }

$('#btn-preset-save').addEventListener('click', async () => {
  if (!S.recipe) return;
  const name = prompt('Name der Vorgabe:');
  if (!name) return;
  S.presets.push({ name, recipe: withoutGeometry(S.recipe) });
  await api('/api/presets', { method: 'PUT', json: S.presets });
  renderPresets();
  toast(`Vorgabe „${name}“ gespeichert.`);
});
function copySettings() {
  if (!S.recipe) return;
  S.clipboard = withoutGeometry(S.recipe);
  localStorage.setItem('darkroom-clipboard', JSON.stringify(S.clipboard));
  toast('Einstellungen kopiert (ohne Zuschnitt).');
}
function pasteSettings() {
  const c = S.clipboard || JSON.parse(localStorage.getItem('darkroom-clipboard') || 'null');
  if (!c || !S.recipe) { toast('Nichts zum Einfügen.'); return; }
  applyPartial(c, 'Einstellungen eingefügt', true);
}
$('#btn-copy').addEventListener('click', copySettings);
$('#btn-paste').addEventListener('click', pasteSettings);
/** "Verwerfen": back to the saved state (the version being edited, or the
 *  unedited photo) - nothing is left to save; undo brings the changes back */
function updateDiscard() {
  const ready = !!S.recipe && !!S.px && S.view === 'develop';
  const changed = ready && !isUnchanged();
  // the arrow is there whenever there is something to go back to: changes, or a saved version
  const more = ready && (changed || !!S.target || !!S.info?.versions?.length);
  $('#btn-discard').classList.toggle('hidden', !changed);
  $('#btn-discard-more').classList.toggle('hidden', !more);
  $('#btn-discard-more').classList.toggle('solo', more && !changed);
  $('#discard-split').classList.toggle('hidden', !more);
}
function closeDiscardMenu() { $('#discard-menu').classList.add('hidden'); }
function openDiscardMenu() {
  if (!S.recipe || !S.px) return;
  const menu = $('#discard-menu');
  menu.innerHTML = '';
  const v = targetVersion();
  const item = (label, sub, fn, { disabled = false, current = false } = {}) => {
    const b = h('button', { role: 'menuitem', class: current ? 'current' : '', onclick: () => { closeDiscardMenu(); fn(); } },
      (current ? '✓ ' : '') + label, h('small', {}, sub));
    b.disabled = disabled;
    menu.append(b);
  };
  item('Änderungen verwerfen', v ? `Zurück zu ${v.name}, wie gespeichert` : baseRecipe() ? `Zurück zu den ${presetLabel()}-Voreinstellungen` : 'Zurück zum unbearbeiteten Foto', discardChanges, { disabled: isUnchanged() });
  const atOriginal = !S.target && JSON.stringify(S.recipe) === JSON.stringify(defaultRecipe(S.mode));
  item('Zurück zum Original', 'Alle Regler auf Standard – Speichern legt eine neue Version an. Die gespeicherten Versionen bleiben.',
    () => { switchTarget(null, 'Zurück zum Original'); toast('Original – Speichern legt eine neue Version an. Rückgängig mit ↶.'); },
    { disabled: atOriginal, current: atOriginal });
  const vs = S.info?.versions || [];
  if (vs.length) {
    menu.append(h('hr'));
    for (const x of [...vs].reverse()) {
      const cur = x.editId === S.target;
      item(`${x.name} bearbeiten`, `gespeichert ${fmtDate(x.savedAt)}${cur && !isUnchanged() ? ' · ungespeicherte Änderungen verwerfen' : ''}`,
        () => switchTarget(x), { current: cur && isUnchanged(), disabled: cur && isUnchanged() });
    }
    menu.append(h('hr'));
    const b = h('button', { role: 'menuitem', class: 'warn-item', id: 'btn-delete-all-versions', onclick: () => { closeDiscardMenu(); deleteAllVersions(); } },
      vs.length === 1 ? 'Version löschen' : `Alle ${vs.length} Versionen löschen`,
      h('small', {}, 'Nur das Original bleibt – die Dateien kommen in den Papierkorb von Immich'));
    menu.append(b);
  }
  menu.append(h('hr'));
  item(S.before ? 'Vergleich beenden' : 'Original vergleichen (Vorher)', 'Taste \\ – auf dem Handy: Bild gedrückt halten',
    () => { S.before = !S.before; updateToolButtons(); draw(); });
  menu.classList.remove('hidden');
  const r = $('#discard-split').getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#discard-menu, #btn-discard-more')) closeDiscardMenu(); });
$('#btn-discard-more').addEventListener('click', () => ($('#discard-menu').classList.contains('hidden') ? openDiscardMenu() : closeDiscardMenu()));
function discardChanges() {
  if (!S.recipe || isUnchanged()) return;
  const v = targetVersion();
  const base = baseRecipe();
  S.recipe = base ? mergeRecipe(base, S.mode) : defaultRecipe(S.mode);
  if (S.tool === 'crop') setTool(null);
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  pushHistory('Änderungen verworfen');
  refreshControls(); layout(); draw();
  saveDraftNow(); // unchanged -> the draft is removed, nothing gets saved
  toast(`Änderungen verworfen${v ? ` – ${v.name} wie gespeichert` : ''}. Rückgängig mit ↶.`);
}
$('#btn-discard').addEventListener('click', discardChanges);
$('#btn-reset').addEventListener('click', () => {
  if (!S.recipe) return;
  S.recipe = defaultRecipe(S.mode);
  refreshControls(); layout(); draw(); commit('Alles zurückgesetzt');
});

// ====================================================================== save
/** a dialog; size 'wide' for lists and the settings (desktop: wider, the phone uses the width anyway) */
function modal(content, { size = '' } = {}) {
  const m = $('#modal'), box = $('#modal-box');
  box.innerHTML = '';
  box.className = 'modal-box' + (size ? ' ' + size : '');
  if (!content) { m.classList.add('hidden'); return; }
  box.append(...content.filter((c) => c != null));
  m.classList.remove('hidden');
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') modal(null); });

// ---------------------------------------------------------------- settings (per device)
const settings = (() => {
  const d = { format: 'jpeg', quality: 95, stack: true, prefetch: 'auto', autosave: false, preview: 'auto', libView: 'timeline', libAspect: true, memories: true, source: 'immich', openIn: 'viewer', v: 2 };
  let st = {};
  try { st = JSON.parse(localStorage.getItem('darkroom-settings') || '{}') || {}; } catch { /* defaults */ }
  if ((st.v || 1) < 2) { // older versions: three views, and Darkroom's own preview as the default
    if (st.libView === 'justified') Object.assign(st, { libView: 'grid', libAspect: true });
    else if (st.libView === 'grid') st.libAspect = false;
    delete st.source;
    st.v = 2;
  }
  Object.assign(d, st);
  if (localStorage.getItem('darkroom-q')) d.quality = +localStorage.getItem('darkroom-q');
  if (localStorage.getItem('darkroom-fmt')) d.format = localStorage.getItem('darkroom-fmt');
  if (localStorage.getItem('darkroom-stack')) d.stack = localStorage.getItem('darkroom-stack') !== '0';
  ['darkroom-q', 'darkroom-fmt', 'darkroom-stack'].forEach((k) => localStorage.removeItem(k));
  return d;
})();
// settings for every device (kept on the server): editing, effects, saving. The view, thumbnail
// size, preview size and the prefetching stay per device (phone and computer differ there).
const SHARED_SETTINGS = ['openIn', 'autoDefault', 'autoBatch', 'mSheet', 'source', 'aiFx', 'fxContour', 'fxPulse', 'fxFade', 'format', 'quality', 'stack', 'autosave'];
const sharedOf = (o) => JSON.stringify(Object.fromEntries(SHARED_SETTINGS.filter((k) => k in o).map((k) => [k, o[k]])));
let sharedSent = null;
const SYNC_KEY = 'darkroom-shared-synced'; // what this device last had in common with the server
function sendShared(sh) {
  sharedSent = sh;
  localStorage.setItem(SYNC_KEY, sh);
  return api('/api/shared-settings', { method: 'PUT', json: JSON.parse(sh) });
}
function storeSettings() {
  localStorage.setItem('darkroom-settings', JSON.stringify(settings));
  // a copy on the server, so that backups have them too
  clearTimeout(storeSettings.t);
  storeSettings.t = setTimeout(() => api('/api/client-settings', { method: 'PUT', json: settings }).catch(() => {}), 3000);
  const sh = sharedOf(settings);
  if (sharedSent !== null && sh !== sharedSent) {
    sendShared(sh).catch((e) => toast('Einstellungen nicht auf dem Server gespeichert: ' + e.message, { error: true }));
  }
}
// the shared ones from the server. Changed here while the server was out of reach: this
// device's values win; the first device puts its own there; otherwise the server's count.
const sharedReady = api('/api/shared-settings').then((srv) => {
  const mine = sharedOf(settings);
  const synced = localStorage.getItem(SYNC_KEY);
  if (!srv || !Object.keys(srv).length || (synced !== null && synced !== mine)) {
    sendShared(mine).catch(() => {});
  } else {
    for (const k of SHARED_SETTINGS) if (k in srv) settings[k] = srv[k];
    sharedSent = sharedOf(settings);
    localStorage.setItem(SYNC_KEY, sharedSent);
    localStorage.setItem('darkroom-settings', JSON.stringify(settings));
  }
}).catch(() => { /* offline: this device's values */ });

// ---------------------------------------------------------------- size of the thumbnails (photos and albums separately)
const THUMB_STEPS = [0.55, 0.7, 0.85, 1, 1.25, 1.55, 1.9, 2.4];
const THUMB_DEF = 3;
const sizeKey = (kind) => (kind === 'album' ? 'albumSize' : 'thumbSize');
function thumbStep(kind) {
  const v = settings[sizeKey(kind)];
  return Number.isInteger(v) && v >= 0 && v < THUMB_STEPS.length ? v : THUMB_DEF;
}
/** big tiles get Immich's preview instead of the small thumbnail (which would look blurry) */
const thumbBig = (kind) => THUMB_STEPS[thumbStep(kind)] * (S.mobile ? 104 : 180) * Math.min(2, devicePixelRatio || 1) > 330;
/** v: Immich's thumbhash – a new picture gets a new address, the browser never shows an old one */
function thumbSrc(id, kind, v) {
  const look = lookUrl(id);
  if (look) return look;
  const q = [kind === 'big' || thumbBig(kind) ? 'size=preview' : '', v ? 'v=' + encodeURIComponent(v) : ''].filter(Boolean).join('&');
  return `/api/thumb/${id}` + (q ? '?' + q : '');
}
function applyThumbSize(kind) {
  const k = THUMB_STEPS[thumbStep(kind)];
  document.body.style.setProperty(kind === 'album' ? '--as' : '--ts', String(k));
  const inp = $(kind === 'album' ? '#album-size' : '#thumb-size');
  if (inp) { inp.value = String(thumbStep(kind)); inp.title = `Größe der Miniaturansichten (${Math.round(k * 100)} %)`; }
  // switch the image source where the tiles crossed the size the small thumbnail is good for
  const sel = kind === 'album' ? '#album-grid .album-card' : '#grid .cell';
  $$(sel).forEach((c) => {
    const img = c.querySelector('img');
    const id = c.dataset.id || (S.albums || []).find((x) => x.id === c.dataset.album)?.thumb;
    if (img && id) { const src = thumbSrc(id, kind, c.dataset.v); if (!img.src.endsWith(src)) img.src = src; }
  });
}
function setThumbStep(kind, step) {
  if (kind === 'album' && albumListOn()) return; // no tiles to size (pinch)
  step = Math.max(0, Math.min(THUMB_STEPS.length - 1, step));
  if (step === thumbStep(kind)) return;
  settings[sizeKey(kind)] = step;
  storeSettings();
  applyThumbSize(kind);
}
['thumb', 'album'].forEach((kind) => {
  const inp = $(kind === 'album' ? '#album-size' : '#thumb-size');
  inp.max = String(THUMB_STEPS.length - 1);
  inp.addEventListener('input', () => setThumbStep(kind, +inp.value));
  applyThumbSize(kind);
});
// two-finger pinch on the photo grid / album grid changes the size, like in the photo apps
[['#grid-wrap', 'thumb'], ['.albums-wrap', 'album']].forEach(([selector, kind]) => {
  const el = $(selector);
  let d0 = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  el.addEventListener('touchstart', (e) => { d0 = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2 || !d0) return;
    e.preventDefault(); // no page zoom
    const r = dist(e.touches) / d0;
    if (r > 1.3 || r < 0.77) { setThumbStep(kind, thumbStep(kind) + (r > 1 ? 1 : -1)); d0 = dist(e.touches); }
  }, { passive: false });
  el.addEventListener('touchend', (e) => { if (e.touches.length < 2) d0 = 0; }, { passive: true });
  el.addEventListener('gesturestart', (e) => e.preventDefault()); // iPad Safari: no page zoom either
});

function openSettings() {
  closeSaveMenu();
  const fmt = h('select', {}, h('option', { value: 'jpeg' }, 'JPEG (sRGB)'), h('option', { value: 'tiff' }, 'TIFF 16 Bit (sRGB)'));
  fmt.value = settings.format;
  const q = h('input', { type: 'range', min: 60, max: 100, value: settings.quality });
  const ql = h('span', { style: 'width:28px;text-align:right' }, String(settings.quality));
  const qrow = h('div', { class: 'field' }, h('span', {}, 'JPEG-Qualität'), q, ql);
  const syncQ = () => qrow.classList.toggle('hidden', fmt.value !== 'jpeg');
  const st = h('input', { type: 'radio', name: 'set-stack', checked: settings.stack });
  const lo = h('input', { type: 'radio', name: 'set-stack', checked: !settings.stack });
  const pf = h('select', {},
    h('option', { value: 'auto' }, 'Automatisch (Handy: nur Server vorbereiten)'),
    h('option', { value: 'full' }, 'Komplett vorab laden'),
    h('option', { value: 'server' }, 'Nur auf dem Server vorbereiten'),
    h('option', { value: 'off' }, 'Aus'));
  pf.value = settings.prefetch;
  const pv = h('select', {},
    h('option', { value: 'auto' }, 'Automatisch (Rechner groß, Handy mittel)'),
    h('option', { value: '2048' }, 'Groß – 2048 px (beste Vorschau)'),
    h('option', { value: '1536' }, 'Mittel – 1536 px (ca. halb so viele Daten)'),
    h('option', { value: '1024' }, 'Klein – 1024 px (am schnellsten)'));
  pv.value = settings.preview;
  const src = h('select', { id: 'set-source' },
    h('option', { value: 'immich' }, 'Immich-Vorschau – sofort bearbeitbar (schneller)'),
    h('option', { value: 'darkroom' }, 'Darkroom – aus dem Original (genau)'));
  src.value = settings.source || 'immich';
  const as = h('input', { type: 'checkbox', checked: settings.autosave });
  const lv = h('select', { id: 'set-libview' },
    h('option', { value: 'timeline' }, 'Zeitachse (nach Tag, wie Immich)'),
    h('option', { value: 'grid' }, 'Raster'),
    h('option', { value: 'list' }, 'Liste (am Computer)'));
  lv.value = ['timeline', 'list'].includes(settings.libView) ? settings.libView : 'grid';
  const asp = h('input', { type: 'checkbox', id: 'set-aspect', checked: settings.libAspect !== false });
  const mem = h('input', { type: 'checkbox', id: 'set-memories', checked: settings.memories !== false });
  const sload = h('input', { type: 'checkbox', id: 'set-srvload', checked: settings.serverLoad !== false });
  const oi = h('select', { id: 'set-open' },
    h('option', { value: 'viewer' }, 'Ansicht – erst ansehen, dann „Bearbeiten“'),
    h('option', { value: 'editor' }, 'Editor – direkt bearbeiten'));
  oi.value = settings.openIn === 'editor' ? 'editor' : 'viewer';
  const ad = h('select', { id: 'set-auto-default' }), ab = h('select', { id: 'set-auto-batch' });
  const fillAuto = () => { // (again whenever the profiles change)
    for (const [el, val, first] of [[ad, settings.autoDefault || 'smart', ['last', 'Zuletzt gewähltes behalten']], [ab, settings.autoBatch || '', ['', 'Wie im Editor gewählt']]]) {
      el.replaceChildren(h('option', { value: first[0] }, first[1]), ...shownAutoProfiles(val).map((p) => h('option', { value: p.id }, p.name + (autoHidden(p.id) ? ' (ausgeblendet)' : ''))));
      el.value = val;
      if (el.selectedIndex < 0) el.value = el === ad ? 'smart' : '';
    }
  };
  fillAuto();
  const ms = h('select', { id: 'set-msheet' },
    h('option', { value: 'light' }, 'Aufgeklappt (Licht)'),
    h('option', { value: 'closed' }, 'Zugeklappt – nur das Foto'),
    h('option', { value: 'last' }, 'Wie zuletzt'));
  ms.value = settings.mSheet || 'light';
  const afx = h('select', { id: 'set-aifx' },
    h('option', { value: 'scan' }, 'Scan – Lichtkante läuft über das Foto'),
    h('option', { value: 'shimmer' }, 'Schimmer – weicher Lichtschein, schräg (Standard)'),
    h('option', { value: 'grid' }, 'Raster – feines Gitter, zeilenweise abgetastet'),
    h('option', { value: 'wave' }, 'Welle – Ringe von der Mitte aus'),
    h('option', { value: 'off' }, 'Aus – nur der Hinweis'));
  afx.value = settings.aiFx || 'shimmer';
  const fxC = h('input', { type: 'checkbox', id: 'set-fx-contour', checked: settings.fxContour !== false });
  const fxP = h('input', { type: 'checkbox', id: 'set-fx-pulse', checked: settings.fxPulse !== false });
  const fxF = h('input', { type: 'checkbox', id: 'set-fx-fade', checked: settings.fxFade !== false });
  const apply = () => {
    const before = [settings.libView, settings.memories, settings.libAspect, settings.serverLoad];
    Object.assign(settings, { format: fmt.value, quality: +q.value, stack: st.checked, prefetch: pf.value, autosave: as.checked, preview: pv.value,
      libView: lv.value, libAspect: asp.checked, memories: mem.checked, serverLoad: sload.checked, source: src.value, openIn: oi.value, autoDefault: ad.value, autoBatch: ab.value, mSheet: ms.value,
      aiFx: afx.value, fxContour: fxC.checked, fxPulse: fxP.checked, fxFade: fxF.checked });
    ql.textContent = q.value; syncQ(); storeSettings();
    if (before[0] !== settings.libView || before[2] !== settings.libAspect) viewChanged(before[0]);
    if (before[1] !== settings.memories) renderMemories();
    if (before[3] !== settings.serverLoad) srvLoad.start();
  };
  [fmt, q, st, lo, pf, as, pv, lv, asp, mem, sload, src, oi, ad, ab, ms, afx, fxC, fxP, fxF].forEach((x) => x.addEventListener(x === q ? 'input' : 'change', apply));
  syncQ();
  // groups that fold away (which are open is kept on this device)
  const open = settings.setGroups || {};
  const group = (key, title, sub, ...kids) => {
    const d = h('details', { class: 'set-group', 'data-g': key }, h('summary', {}, h('b', {}, title), h('span', { class: 'muted' }, sub)), h('div', { class: 'set-body' }, ...kids));
    d.open = !!open[key];
    d.addEventListener('toggle', () => { settings.setGroups = { ...(settings.setGroups || {}), [key]: d.open }; storeSettings(); });
    return d;
  };
  const check = (input, title, text) => h('label', { class: 'check autosave' }, input, h('span', {}, h('b', {}, title), h('br'), h('span', { class: 'muted' }, text)));
  modal([
    h('h3', {}, 'Einstellungen'),
    h('div', { class: 'settings' },
      group('lib', 'Bibliothek & Anzeige', 'Ansicht, Öffnen, Rückblick, Server-Anzeige',
        h('div', { class: 'field' }, h('span', {}, 'Ansicht'), lv),
        check(asp, 'Fotos im echten Seitenverhältnis', 'Kacheln in Zeilen, nichts wird abgeschnitten. Aus: gleich große, quadratische Kacheln.'),
        check(mem, 'Rückblick „Vor … Jahren“ anzeigen', 'Fotos, die an diesem Tag in früheren Jahren entstanden sind – oben in „Alle Fotos“, einklappbar.'),
        check(sload, 'Server-Auslastung oben anzeigen', 'Kleine CPU- und RAM-Anzeige von Darkroom in der oberen Leiste; Details beim Darüberfahren oder Antippen.')),
      group('edit', 'Bearbeiten', 'Foto öffnen in, Regler, Vorschau, nächstes Foto',
        h('div', { class: 'field' }, h('span', {}, 'Foto antippen öffnet'), oi),
        h('div', { class: 'hint' }, 'Beim Wählen eines Fotos in der Bibliothek oder einem Album: erst die Ansicht (Vollbild, dann „Bearbeiten“) oder sofort den Editor.'),
        h('div', { class: 'field' }, h('span', {}, 'Regler beim Öffnen (Handy)'), ms),
        h('div', { class: 'hint' }, 'Auf dem Handy: ob die Regler unten aufgeklappt sind, wenn du den Editor öffnest, oder erst nur das Foto zu sehen ist (Regler per Tippen auf eine Kategorie).'),
        h('h4', {}, 'Vorschau & Durchblättern'),
        h('div', { class: 'field' }, h('span', {}, 'Bearbeiten mit'), src),
        h('div', { class: 'hint' }, '„Immich-Vorschau“ nimmt das fertige Vorschaubild aus Immich und ist sofort bearbeitbar – ohne auf das Original zu warten. Beim Hineinzoomen und Speichern wird immer das Original verwendet (es wird dafür schon im Hintergrund geladen). Bei RAW-Fotos ist es das Kamera-JPEG: die echte RAW-Entwicklung ersetzt es nach ein paar Sekunden, Lichter und Farben können sich dabei noch leicht ändern.'),
        h('div', { class: 'field' }, h('span', {}, 'Vorschaugröße'), pv),
        h('div', { class: 'hint' }, 'Größe der Bearbeitungsvorschau. Kleiner lädt deutlich schneller (vor allem unterwegs), die 1:1-Ansicht und das Speichern nutzen immer die volle Auflösung.'),
        h('div', { class: 'field' }, h('span', {}, 'Nächstes Foto'), pf),
        h('div', { class: 'hint' }, 'Beim Wechseln zum nächsten Foto wird es schon im Voraus vorbereitet. „Komplett“ lädt auch die Vorschau herunter (je nach Größe ca. 3–12 MB pro Foto) und ist am schnellsten.')),
      group('auto', 'Auto verbessern', 'Standardprofile, Profile bearbeiten, klonen, ausblenden',
        h('div', { class: 'field' }, h('span', {}, 'Auto-Profil beim Öffnen'), ad),
        h('div', { class: 'hint' }, 'Mit diesem Profil startet „Auto“ jedes Mal, wenn du den Editor öffnest. Ein anderes Profil, das du im Editor wählst, gilt bis du ihn verlässt.'),
        h('div', { class: 'field' }, h('span', {}, 'Für mehrere Fotos'), ab),
        h('div', { class: 'hint' }, 'Dieses Profil ist vorgewählt, wenn du in der Bibliothek Fotos auswählst und „Auto verbessern…“ startest. Du kannst dort jedes Mal ein anderes nehmen.'),
        autoProfilesBox(fillAuto)),
      group('fx', 'Effekte', 'während die KI arbeitet, Konturen, Fokus, Überblenden',
        h('div', { class: 'field' }, h('span', {}, 'Während die KI arbeitet'), afx),
        h('div', { class: 'hint' }, 'Über dem Foto, solange Motiv, Himmel oder Tiefe erkannt werden und die Automatik arbeitet.'),
        check(fxC, 'Konturen zeigen', 'Ist eine KI-Maske fertig (Motiv, Himmel), läuft ihr Umriss einmal leuchtend um – so siehst du, was erkannt wurde.'),
        check(fxP, 'Fokus-Puls', 'Setzt die Automatik den Fokus für die Hintergrundunschärfe, pulsieren an der Stelle kurz ein paar Ringe.'),
        check(fxF, 'Ergebnis überblenden', 'Die Automatik blendet in einer halben Sekunde vom Vorher zum Ergebnis über, statt zu springen (auch beim Zurücknehmen).')),
      group('save', 'Speichern', 'Format, Stapel, automatisch speichern',
        h('div', { class: 'field' }, h('span', {}, 'Format'), fmt),
        qrow,
        h('div', { class: 'save-mode' },
          h('label', { class: 'check' }, st, h('span', {}, h('b', {}, 'Mit dem Original stapeln'), h('br'), h('span', { class: 'muted' }, 'Bearbeitung oben, Original darunter (Standard).'))),
          h('label', { class: 'check' }, lo, h('span', {}, h('b', {}, 'Als eigenständiges Foto'), h('br'), h('span', { class: 'muted' }, 'Zweites Foto neben dem Original, ohne Stapel.')))),
        check(as, 'Beim Weiterschalten automatisch speichern', 'Bearbeiten, nächstes Foto – das bearbeitete Foto wird im Hintergrund in Immich gespeichert. Aus: Änderungen bleiben als Entwurf, gespeichert wird per „Speichern“ oder gesammelt in der Bibliothek.')),
      group('ai', 'KI', 'KI-Automatik (Immich-KI), Grafikkarte, Größe entrauschter DNGs',
        mlSettingsBox(),
        aiSettingsBox(),
        helperSettingsBox(),
        dngSettingsBox()),
      group('notify', 'Benachrichtigungen', 'wenn Hintergrundaufgaben fertig sind – auch bei geschlossener App',
        notifySettingsBox()),
      group('server', 'Server', 'Arbeitsspeicher, Auto verbessern in Schritten, Immich anhalten',
        serverSettingsBox(),
        stepsSettingsBox(),
        pauseSettingsBox()),
      group('backup', 'Sicherung', 'Entwürfe, Vorgaben, Einstellungen – automatisch, Export, Import',
        backupSettingsBox()),
      group('about', 'Über', `Version ${updates.version || '?'}`,
        h('div', { class: 'hint' }, `Darkroom-Version ${updates.version || '?'} · „Bearbeiten“ (außer Vorschaugröße und nächstes Foto), „Auto verbessern“, „Effekte“, „Speichern“, „KI“ und „Server“ gelten für alle Geräte; Ansicht, Kachel- und Vorschaugröße für dieses Gerät.`),
        h('div', { class: 'hint', id: 'about' }, 'Darkroom for Immich – freie Software unter der ',
          h('a', { href: 'https://www.gnu.org/licenses/agpl-3.0.html', target: '_blank', rel: 'noopener' }, 'GNU AGPL-3.0'), ' · ',
          h('a', { href: S.status?.source || 'https://github.com/schgucke87/darkroom-for-immich', target: '_blank', rel: 'noopener' }, 'Quellcode'),
          ' · ein unabhängiges Projekt, nicht mit Immich oder FUTO verbunden.'))),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'Fertig')),
  ], { size: 'wide' });
}
$('#btn-settings').addEventListener('click', openSettings);

/** settings: all auto profiles - edit, rename, clone, hide, delete / reset, create. changed(): the profiles are different now */
function autoProfilesBox(changed) {
  const box = h('div', { class: 'ap-box', id: 'ap-box' });
  const store = async () => { await storeAutoPresets(); updateAutoButtons(); changed(); };
  const unusedName = (nm) => {
    const taken = new Set(allAutoProfiles().map((q) => q.name.toLowerCase()));
    for (let i = 1; ; i++) {
      const end = i === 1 ? ' (Kopie)' : ` (Kopie ${i})`, x = nm.slice(0, 40 - end.length) + end;
      if (!taken.has(x.toLowerCase())) return x;
    }
  };
  /** the grip of a row: drag it (mouse, finger) or move it with the arrow keys */
  const keepOrder = () => { S.autoPresets.order = [...box.querySelectorAll('.ap-item')].map((r) => r.dataset.id); return store(); };
  function grip(p) {
    const g = h('button', { class: 'ap-grip', title: 'Ziehen zum Sortieren (oder Pfeiltasten)', 'aria-label': `${p.name} verschieben` }, '⠿');
    let y = null, raf = 0, moved = false;
    // (the neighbours change places, not the dragged row: taking it out of the page would end the drag)
    const step = () => {
      const row = g.closest('.ap-item'), sc = $('#modal-box'), r = sc.getBoundingClientRect();
      if (y < r.top + 40) sc.scrollTop -= 8; else if (y > r.bottom - 40) sc.scrollTop += 8;
      const mid = (e) => { const b = e.getBoundingClientRect(); return b.top + b.height / 2; };
      while (row.nextElementSibling && y > mid(row.nextElementSibling)) { row.before(row.nextElementSibling); moved = true; }
      while (row.previousElementSibling && y < mid(row.previousElementSibling)) { row.after(row.previousElementSibling); moved = true; }
      raf = requestAnimationFrame(step);
    };
    const end = () => {
      if (y === null) return;
      y = null; cancelAnimationFrame(raf);
      g.closest('.ap-item')?.classList.remove('drag');
      if (moved) { keepOrder(); reset(); }
    };
    g.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault(); g.focus({ preventScroll: true });
      g.setPointerCapture(e.pointerId);
      y = e.clientY; moved = false;
      g.closest('.ap-item').classList.add('drag');
      raf = requestAnimationFrame(step);
    });
    g.addEventListener('pointermove', (e) => { if (y !== null) y = e.clientY; });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => g.addEventListener(t, end));
    g.addEventListener('keydown', (e) => {
      const row = g.closest('.ap-item'), up = e.key === 'ArrowUp', to = up ? row.previousElementSibling : row.nextElementSibling;
      if (!up && e.key !== 'ArrowDown') return;
      e.preventDefault(); e.stopPropagation();
      if (!to) return;
      if (up) row.after(to); else row.before(to);
      row.scrollIntoView({ block: 'nearest' });
      keepOrder(); reset();
    });
    return g;
  }
  const reset = () => box.querySelector('#ap-order-reset')?.classList.toggle('hidden', !S.autoPresets.order?.length);
  /** the list; renaming: id of the profile whose name is being typed */
  function list(renaming = null) {
    const rows = allAutoProfiles().map((p) => {
      const off = autoHidden(p.id);
      const act = (label, title, cls, fn) => h('button', { class: `small ${cls}`, title, 'aria-label': `${p.name}: ${label}`, onclick: fn }, label);
      let head;
      if (renaming === p.id) {
        const inp = h('input', { type: 'text', maxlength: 40, value: p.name, class: 'ap-rename-in', 'aria-label': 'Neuer Name' });
        const done = async () => { if (!putAutoProfile(p, p, inp)) return; list(); await store(); };
        inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(); if (e.key === 'Escape') list(); });
        return h('div', { class: 'ap-item', 'data-id': p.id }, h('div', { class: 'ap-name' }, inp),
          h('div', { class: 'ap-tools' }, h('button', { class: 'small', onclick: () => list() }, 'Abbrechen'), h('button', { class: 'small primary ap-rename-ok', onclick: done }, 'Übernehmen')));
      }
      head = h('div', { class: 'ap-name' }, p.name, h('small', { title: autoSummary(p) }, [off ? 'ausgeblendet' : '', p.builtin ? (p.edited ? 'mitgeliefert, geändert' : 'mitgeliefert') : 'eigenes', autoSummary(p)].filter(Boolean).join(' · ')));
      return h('div', { class: 'ap-item' + (off ? ' off' : ''), 'data-id': p.id }, grip(p), head, h('div', { class: 'ap-tools' },
        act('Bearbeiten', 'Alle Werte dieses Profils ändern', 'ap-t-edit', () => form(p)),
        act('Umbenennen', 'Namen ändern', 'ap-t-rename', () => list(p.id)),
        act('Klonen', 'Kopie als eigenes Profil anlegen', 'ap-t-clone', async () => {
          const rec = putAutoProfile(p, null, { value: unusedName(p.name), focus() {} });
          if (!rec) return;
          const ids = allAutoProfiles().map((q) => q.id).filter((x) => x !== rec.id);
          ids.splice(ids.indexOf(p.id) + 1, 0, rec.id); // right below the one it was made from
          S.autoPresets.order = ids;
          list(rec.id); // (name it right away)
          await store();
        }),
        act(off ? 'Einblenden' : 'Ausblenden', off ? 'Wieder zur Auswahl anbieten' : 'In den Auswahllisten nicht mehr anbieten', 'ap-t-hide', async () => {
          if (!off && shownAutoProfiles().length < 2) { toast('Mindestens ein Profil bleibt sichtbar.', { ms: 2500 }); return; }
          S.autoPresets.hidden = off ? S.autoPresets.hidden.filter((x) => x !== p.id) : [...(S.autoPresets.hidden || []), p.id];
          list();
          await store();
        }),
        p.builtin ? (p.edited ? act('Zurücksetzen', 'Auf die mitgelieferte Fassung zurücksetzen', 'ap-t-reset', async () => {
          if (!confirm(`„${p.name}“ auf die mitgelieferte Fassung „${BUILTIN_AUTO.find((b) => b.id === p.id).name}“ zurücksetzen?`)) return;
          await dropAutoProfile(p); list(); changed();
        }) : null) : act('Löschen', 'Dieses eigene Profil löschen', 'ap-t-del', async () => {
          if (!confirm(`Auto-Profil „${p.name}“ löschen?`)) return;
          await dropAutoProfile(p); list(); changed();
        })));
    });
    box.replaceChildren(h('h4', {}, 'Profile'),
      h('div', { class: 'hint' }, 'Am Griff ⠿ ziehen sortiert die Profile – so stehen sie auch in den Auswahllisten. Ausgeblendete fehlen dort, bleiben aber erhalten. Mit Vorschau am Foto bearbeitest du ein Profil im Editor über den Pfeil neben „Auto verbessern“.'),
      h('div', { class: 'ap-list' }, ...rows), h('button', { class: 'small', id: 'ap-new', onclick: () => form(null) }, '＋ Neues Profil'), ' ',
      h('button', { class: 'small', id: 'ap-order-reset', title: 'Mitgelieferte Profile zuerst, eigene danach', onclick: async () => { S.autoPresets.order = []; list(); await store(); } }, 'Reihenfolge zurücksetzen'));
    reset();
    const inp = box.querySelector('.ap-rename-in');
    if (inp) { setTimeout(() => { inp.focus(); inp.select(); }); }
  }
  function form(p) {
    closeAutoMenu(); // (the same fields there)
    const draft = fullProfile(p || {});
    const { name, els } = autoProfileForm(draft, p ? p.name : '');
    const save = h('button', { class: 'primary', id: 'ap-save', onclick: async () => {
      const rec = putAutoProfile(draft, p, name);
      if (!rec) return;
      list();
      await store();
      toast(`Auto-Profil „${rec.name}“ gespeichert.`, { ms: 1800 });
    } }, 'Speichern');
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') save.click(); });
    box.replaceChildren(h('h4', {}, p ? `Profil „${p.name}“ bearbeiten` : 'Neues Profil'),
      h('div', { class: 'ap-form' }, ...els, h('div', { class: 'ap-buttons' }, h('button', { onclick: () => list() }, 'Abbrechen'), save)));
    box.scrollIntoView({ block: 'start' });
    if (!p) name.focus();
  }
  list();
  // (profiles changed on another device meanwhile)
  const asked = JSON.stringify(S.autoPresets);
  api('/api/auto-presets').then((d) => {
    if (JSON.stringify(S.autoPresets) !== asked) return; // changed here meanwhile: this is newer
    if (JSON.stringify([d.presets, d.hidden, d.order]) === JSON.stringify([S.autoPresets.presets, S.autoPresets.hidden || [], S.autoPresets.order || []]) || box.querySelector('.ap-form, .ap-rename-in')) return;
    S.autoPresets.presets = d.presets; S.autoPresets.hidden = d.hidden; S.autoPresets.order = d.order;
    list(); changed(); updateAutoButtons();
  }).catch(() => {});
  return box;
}

/** settings: push notifications on this device (app/notify.py): when all background tasks are
 *  done, or for each one; needs HTTPS and the browser's permission */
const urlB64 = (s) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function notifySettingsBox() {
  const box = h('div', { id: 'notify-settings' }, h('div', { class: 'hint' }, 'Wird geladen …'));
  const sel = h('select', { id: 'notify-mode' }, h('option', { value: '' }, 'Aus'), h('option', { value: 'all' }, 'Wenn alle Aufgaben fertig sind'),
    h('option', { value: 'each' }, 'Bei jeder fertigen Aufgabe'));
  const test = h('button', { class: 'small', id: 'notify-test' }, 'Test-Benachrichtigung');
  const status = h('div', { class: 'hint', id: 'notify-status' });
  const why = (t) => box.replaceChildren(h('div', { class: 'hint', id: 'notify-status' }, t));
  (async () => {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      why(!window.isSecureContext ? 'Benachrichtigungen gehen nur, wenn Darkroom über HTTPS aufgerufen wird (z. B. über deinen Reverse-Proxy), nicht über http://IP:Port.'
        : /iPhone|iPad/.test(navigator.userAgent) ? 'Auf iPhone/iPad gehen Benachrichtigungen nur in der installierten App (Teilen → „Zum Home-Bildschirm“, ab iOS 16.4).'
          : 'Dieser Browser kann keine Push-Benachrichtigungen.');
      return;
    }
    let reg, sub, info;
    try {
      reg = await navigator.serviceWorker.ready;
      sub = await reg.pushManager.getSubscription();
      info = await api(`/api/push${sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : ''}`);
    } catch (e) { why('Nicht verfügbar: ' + e.message); return; }
    if (!info.available) { why(`Nicht verfügbar: ${info.reason}`); return; }
    sel.value = sub && info.mode ? info.mode : '';
    let perm = Notification.permission;
    const show = () => {
      test.classList.toggle('hidden', !sel.value);
      status.textContent = perm === 'denied' ? 'Der Browser blockiert Benachrichtigungen für Darkroom – in den Website-Einstellungen des Browsers erlauben.'
        : sel.value ? 'Dieses Gerät bekommt eine Nachricht, auch wenn die App geschlossen ist. Gilt nur für dieses Gerät; jedes Gerät stellt es selbst ein.'
          : 'Eine Nachricht auf diesem Gerät, wenn Darkroom im Hintergrund fertig ist (Speichern, Auto verbessern, Entrauschen, HDR, Import …).';
    };
    sel.addEventListener('change', async () => {
      sel.disabled = true;
      try {
        if (!sel.value) {
          if (sub) { await api('/api/push/unsubscribe', { method: 'POST', json: { endpoint: sub.endpoint } }); await sub.unsubscribe(); sub = null; }
        } else {
          if (perm !== 'granted') perm = await Notification.requestPermission();
          if (perm !== 'granted') throw new Error('Benachrichtigungen nicht erlaubt');
          sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(info.publicKey) });
          await api('/api/push/subscribe', { method: 'POST', json: { subscription: sub.toJSON(), mode: sel.value, device: navigator.userAgentData?.platform || navigator.platform || '' } });
          toast('Benachrichtigungen eingeschaltet.', { ms: 2000 });
        }
      } catch (e) { toast('Benachrichtigungen: ' + e.message, { error: true }); sel.value = sub && info.mode ? info.mode : ''; }
      info.mode = sub ? sel.value : null;
      sel.disabled = false;
      show();
    });
    test.addEventListener('click', async () => {
      try { await api('/api/push/test', { method: 'POST', json: { endpoint: sub?.endpoint } }); toast('Test-Benachrichtigung gesendet.', { ms: 2000 }); }
      catch (e) { toast('Test: ' + e.message, { error: true }); }
    });
    box.replaceChildren(h('div', { class: 'field' }, h('span', {}, 'Benachrichtigen'), sel), h('div', { class: 'field' }, h('span', {}), test), status);
    show();
  })();
  return box;
}

/** settings: address of Immich's machine learning service (for the KI-Automatik profile) */
function mlSettingsBox() {
  const title = () => h('h4', {}, 'KI-Automatik (Immich-KI)');
  const box = h('div', { id: 'ml-settings' }, title(), h('div', { class: 'hint' }, 'Wird geladen …'));
  const fill = (c) => {
    box.innerHTML = '';
    const url = h('input', { type: 'text', id: 'set-ml-url', value: c.mlUrl || '', placeholder: 'http://192.168.1.20:3003', spellcheck: 'false', autocomplete: 'off' });
    const st = h('div', { class: 'hint', id: 'ml-status' });
    const test = h('button', { class: 'small', id: 'ml-test' }, 'Testen');
    const show = (r) => {
      st.textContent = r.ok ? `✓ ${r.message} – Modell ${r.model}${r.modelFrom ? ` (${r.modelFrom})` : ''}` : `✕ ${r.message}`;
      st.classList.toggle('ok', !!r.ok); st.classList.toggle('err', !r.ok);
    };
    const run = async () => {
      if (!url.value.trim()) { st.textContent = 'Ohne Adresse erkennt die KI-Automatik nur Gesichter (aus Immich) und Nachtaufnahmen.'; st.className = 'hint'; return; }
      st.textContent = 'Wird geprüft …'; st.className = 'hint';
      try { show(await api('/api/scene/test', { method: 'POST', json: { url: url.value.trim() } })); } catch (e) { show({ ok: false, message: e.message }); }
    };
    test.addEventListener('click', run);
    url.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') url.blur(); });
    url.addEventListener('change', async () => {
      try {
        await api('/api/server/settings', { method: 'PUT', json: { mlUrl: url.value.trim() } });
        sceneCache.clear();
        toast(url.value.trim() ? 'Adresse der Immich-KI gespeichert.' : 'Immich-KI abgeschaltet.', { ms: 1800 });
        run();
      } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
    });
    box.append(title(), h('div', { class: 'field' }, h('span', {}, 'Adresse'), h('div', { class: 'ml-url' }, url, test)), st,
      h('div', { class: 'hint' }, 'Das Auto-Profil „KI-Automatik“ erkennt, was ein Foto zeigt (Porträt, Landschaft, Sonnenuntergang, Nacht, Essen …), und stellt die Automatik darauf ein. Dafür fragt es den Dienst für maschinelles Lernen von Immich – mit dem Modell, das Immich für die Smart Search nutzt; heruntergeladen wird nichts. Dazu kommen die Gesichter, die Immich gefunden hat. Die Adresse steht in Immich unter Administration → Einstellungen → Maschinelles Lernen (Port 3003); der Dienst muss für Darkroom erreichbar sein.'));
    if (c.mlUrl) run();
  };
  api('/api/server/settings').then(fill).catch((e) => { box.querySelector('.hint').textContent = 'Nicht verfügbar: ' + e.message; });
  return box;
}

/** settings: backups of what only Darkroom keeps (the rest is in Immich) */
function backupSettingsBox() {
  const box = h('div', { id: 'backup-settings' }, h('div', { class: 'hint' }, 'Wird geladen …'));
  const when = (t) => new Date(t * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fileIn = h('input', { type: 'file', accept: '.zip,application/zip', style: 'display:none' });
  // restore: from a file or a backup on the server; what is there now is saved first
  const restore = async (label, send, hasClient) => {
    const mode = h('select', {}, h('option', { value: 'merge' }, 'zusammenführen (gleiches Foto: aus der Sicherung)'), h('option', { value: 'replace' }, 'ersetzen (heutige Entwürfe ohne Gegenstück entfallen)'));
    const cl = h('input', { type: 'checkbox', checked: hasClient !== false });
    const go = h('button', { class: 'primary' }, 'Wiederherstellen');
    const cancel = h('button', { onclick: () => { modal(null); openSettings(); } }, 'Abbrechen');
    go.addEventListener('click', async () => {
      go.disabled = cancel.disabled = true; go.textContent = 'Stellt wieder her …';
      try {
        const r = await send(mode.value);
        const n = r.restored;
        toast(`Wiederhergestellt: ${n.drafts} ${n.drafts === 1 ? 'Entwurf' : 'Entwürfe'}${n.files.length ? ', ' + n.files.map((f) => ({ 'presets.json': 'Vorgaben', 'auto-presets.json': 'Auto-Profile', 'server_settings.json': 'Servereinstellungen', 'ai_settings.json': 'KI-Einstellungen', 'shared_settings.json': 'geteilte Einstellungen', 'client_settings.json': 'Geräte-Einstellungen', 'start_presets.json': 'XMP/AAE-Kennzeichen' }[f] || f)).join(', ') : ''}. Der Stand davor ist als „${r.before}“ gesichert.`, { ms: 9000 });
        if (cl.checked && r.client && typeof r.client === 'object') {
          localStorage.setItem('darkroom-settings', JSON.stringify(r.client));
        }
        if ((cl.checked && r.client && typeof r.client === 'object') || n.files.includes('shared_settings.json')) {
          localStorage.removeItem(SYNC_KEY); // the restored shared settings count
          setTimeout(() => location.reload(), 1500);
          return;
        }
        modal(null); openSettings();
      } catch (e) { toast('Wiederherstellen fehlgeschlagen: ' + e.message, { error: true, ms: 8000 }); go.disabled = cancel.disabled = false; go.textContent = 'Wiederherstellen'; }
    });
    modal([h('h3', {}, 'Sicherung wiederherstellen?'), h('p', {}, label),
      h('ul', { class: 'hint' },
        h('li', {}, 'Vorgaben, Auto-Profile, Server- und KI-Einstellungen werden durch die aus der Sicherung ersetzt.'),
        h('li', {}, 'Vorher wird der heutige Stand automatisch gesichert („vor-import“) – du kannst also zurück.'),
        h('li', {}, 'Fotos, Versionen und Bearbeitungsschritte liegen in Immich und bleiben unberührt.')),
      h('div', { class: 'field' }, h('span', {}, 'Entwürfe'), mode),
      h('label', { class: 'check' }, cl, h('span', {}, h('b', {}, 'Geräte-Einstellungen übernehmen'), h('br'), h('span', { class: 'muted' }, 'Ansicht, Effekte, Speichern … aus der Sicherung für dieses Gerät (die Seite lädt neu).'))),
      h('div', { class: 'actions' }, cancel, go)]);
  };
  fileIn.addEventListener('change', () => {
    const f = fileIn.files[0];
    fileIn.value = '';
    if (!f) return;
    restore(`Datei „${f.name}“ (${fmtBytes(f.size)})`, async (mode) => {
      const r = await fetch(`/api/backup/import?drafts=${mode}`, { method: 'POST', headers: { 'content-type': 'application/zip' }, body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || r.statusText);
      return j;
    });
  });
  const fill = (d) => {
    const c = d.settings;
    box.replaceChildren();
    const on = h('input', { type: 'checkbox', id: 'bk-on', checked: c.enabled });
    const days = h('input', { type: 'number', id: 'bk-days', min: 1, max: 365, value: c.days, style: 'width:70px' });
    const keep = h('input', { type: 'number', id: 'bk-keep', min: 1, max: 100, value: c.keep, style: 'width:70px' });
    const save = async () => {
      const body = { enabled: on.checked, days: Math.round(+days.value), keep: Math.round(+keep.value) };
      try { fill(await api('/api/backup/settings', { method: 'PUT', json: body })); toast('Sicherung: Einstellungen gespeichert', { ms: 1500 }); } catch (e) { toast('Sicherung: ' + e.message, { error: true }); fill(d); }
    };
    [on, days, keep].forEach((x) => x.addEventListener('change', save));
    days.disabled = keep.disabled = !c.enabled;
    const now = h('button', { id: 'bk-now' }, 'Jetzt sichern');
    now.addEventListener('click', async () => {
      now.disabled = true;
      try { const r = await api('/api/backup', { method: 'POST' }); fill(r); toast(`Gesichert: ${r.made.drafts} ${r.made.drafts === 1 ? 'Entwurf' : 'Entwürfe'} und ${r.made.files.length} Einstellungsdateien.`, { ms: 4000 }); } catch (e) { toast('Sichern fehlgeschlagen: ' + e.message, { error: true }); now.disabled = false; }
    });
    const exp = h('a', { class: 'btn', id: 'bk-export', href: '/api/backup/export', download: '' }, 'Exportieren');
    const imp = h('button', { id: 'bk-import', onclick: () => fileIn.click() }, 'Importieren …');
    const list = h('div', { class: 'bk-list' });
    for (const b of d.backups) {
      const kind = b.auto ? 'automatisch' : b.label === 'vor-import' ? 'vor Wiederherstellen' : 'von Hand';
      const del = h('button', { class: 'small', title: 'Löschen' }, '🗑');
      del.addEventListener('click', async () => {
        if (!confirm(`Sicherung vom ${when(b.time)} löschen?`)) return;
        try { fill(await api(`/api/backup/file/${encodeURIComponent(b.name)}`, { method: 'DELETE' })); } catch (e) { toast(e.message, { error: true }); }
      });
      const rs = h('button', { class: 'small' }, 'Wiederherstellen');
      rs.addEventListener('click', () => restore(`Sicherung vom ${when(b.time)} (${kind})`, (mode) => api(`/api/backup/restore/${encodeURIComponent(b.name)}?drafts=${mode}`, { method: 'POST' })));
      list.append(h('div', { class: 'bk-item', 'data-name': b.name },
        h('span', { class: 'bk-when' }, when(b.time)), h('span', { class: 'muted small-text' }, `${kind} · ${fmtBytes(b.size)}`), h('span', { class: 'grow' }),
        h('a', { class: 'btn small', href: `/api/backup/file/${encodeURIComponent(b.name)}`, download: b.name, title: 'Herunterladen' }, '⇩'), rs, del));
    }
    if (!d.backups.length) list.append(h('div', { class: 'hint' }, 'Noch keine Sicherung.'));
    box.append(
      h('div', { class: 'hint' }, 'Fotos, Versionen und ihre Bearbeitungsschritte liegen in Immich (dessen Datenbank-Sicherung deckt sie ab). Nur in Darkroom liegen: Entwürfe (nicht gespeicherte Bearbeitungen), eigene Vorgaben und Auto-Profile, Server-, KI- und Geräte-Einstellungen – das sichert diese Funktion.'),
      h('label', { class: 'check' }, on, h('span', {}, h('b', {}, 'Automatisch sichern'), h('br'), h('span', { class: 'muted' }, `Ablage: ${d.dir}`))),
      h('div', { class: 'field' }, h('span', {}, 'Alle'), h('span', { class: 'row gap' }, days, 'Tage')),
      h('div', { class: 'field' }, h('span', {}, 'Behalten'), h('span', { class: 'row gap' }, keep, 'automatische Sicherungen')),
      h('div', { class: 'hint' }, c.lastError ? `Letzte automatische Sicherung fehlgeschlagen: ${c.lastError}` : c.last ? `Letzte automatische Sicherung: ${when(c.last)} · nächste ab ${when(c.last + c.days * 86400)}` : 'Die erste automatische Sicherung folgt kurz nach dem Start des Servers.'),
      h('div', { class: 'row gap bk-actions' }, now, exp, imp, fileIn),
      h('div', { class: 'hint small-text' }, 'Von Hand gemachte Sicherungen und die vor einem Wiederherstellen bleiben, bis du sie löschst. Exportieren lädt eine frische Sicherung herunter; Importieren stellt eine solche Datei wieder her.'),
      list);
  };
  api('/api/backup').then(fill).catch((e) => { box.querySelector('.hint').textContent = 'Nicht verfügbar: ' + e.message; });
  return box;
}

/** settings: "Auto verbessern" for a selection step by step */
function stepsSettingsBox() {
  const box = h('div', { id: 'steps-settings' });
  const fill = (c) => {
    const p = c.auto;
    const save = async (d) => {
      try { fill(await api('/api/server/settings', { method: 'PUT', json: { auto: { ...p, ...d } } })); } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); fill(c); }
    };
    const on = h('input', { type: 'checkbox', id: 'set-steps', checked: p.steps, onchange: () => save({ steps: on.checked }) });
    const n = h('select', { id: 'set-steps-block', disabled: !p.steps, onchange: () => save({ block: +n.value }) },
      ...c.autoBlocks.map((v) => h('option', { value: String(v) }, `${v} Fotos${v === 25 ? ' (Standard)' : ''}`)));
    n.value = String(p.block);
    box.replaceChildren(h('h4', {}, 'Auto verbessern (Auswahl)'),
      h('label', { class: 'check autosave' }, on, h('span', {}, h('b', {}, 'In Schritten arbeiten'), h('br'),
        h('span', { class: 'muted' }, 'Erst alle Fotos prüfen, dann alle entrauschen, dann alle KI-Masken, zuletzt die Regler. So verdrängen sich die KI-Modelle nicht gegenseitig – gut bei wenig Grafikspeicher. Aus: jedes Foto für sich, mehrere gleichzeitig.'))),
      h('div', { class: 'field' }, h('span', {}, 'Fotos je Block'), n),
      h('div', { class: 'hint' }, 'Nach jedem Block sind dessen Fotos fertig. Kleinere Blöcke liefern früher Ergebnisse, größere wechseln seltener die Modelle. Gilt ab dem nächsten Auftrag.'));
  };
  api('/api/server/settings').then(fill).catch(() => {});
  return box;
}

/** settings: another computer that lends its graphics card */
function helperSettingsBox() {
  const box = h('div', { id: 'helper-settings' });
  const fill = (c) => {
    const say = h('div', { class: 'hint', id: 'helper-state' }, !c.on ? 'Aus: Darkroom rechnet auf dem Server.'
      : c.ready ? `Bereit: ${c.ready.name} (${c.ready.gpu})` : `Gerade nicht nutzbar: ${c.error}. Darkroom rechnet solange auf dem Server.`);
    const url = h('input', { type: 'text', id: 'helper-url', placeholder: '192.168.1.50:8790', value: c.url, spellcheck: false, autocomplete: 'off' });
    const key = h('input', { type: 'password', id: 'helper-key', autocomplete: 'new-password', disabled: c.keyEnv,
      placeholder: c.keyEnv ? 'über HELPER_KEY gesetzt' : c.hasKey ? 'gespeichert' : 'aus dem Fenster des Helfers' });
    const on = h('input', { type: 'checkbox', id: 'helper-on', checked: c.on, onchange: async () => {
      try { fill(await api('/api/helper', { method: 'PUT', json: { on: on.checked } })); } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); fill(c); }
    } });
    const go = h('button', { class: 'small', id: 'helper-test', onclick: async () => {
      go.disabled = true;
      say.textContent = 'Verbinde und messe … (beim ersten Mal wird das KI-Modell übertragen)';
      try {
        const r = await api('/api/helper/test', { method: 'POST', json: { url: url.value, key: key.value } });
        if (!r.ok) { say.textContent = `Klappt noch nicht: ${r.error}`; return; }
        fill(await api('/api/helper', { method: 'PUT', json: { url: url.value, key: key.value, on: true } }));
        box.querySelector('#helper-state').textContent = `Verbunden: ${r.name} (${r.gpu})` + (r.seconds != null ? ` – entrauscht ein 24-Megapixel-Foto in etwa ${r.seconds < 10 ? r.seconds.toLocaleString('de-DE') : Math.round(r.seconds)} Sekunden` : '') + '. Gespeichert.';
      } catch (e) { say.textContent = 'Fehler: ' + e.message; } finally { go.disabled = false; }
    } }, 'Testen und speichern');
    const jobs = c.tasks.map((t) => {
      const i = h('input', { type: 'checkbox', 'data-helper-task': t.id, checked: t.on, disabled: !c.on, onchange: async () => {
        const tasks = [...box.querySelectorAll('[data-helper-task]')].filter((x) => x.checked).map((x) => x.dataset.helperTask);
        try { await api('/api/helper', { method: 'PUT', json: { tasks } }); } catch (e) { i.checked = !i.checked; toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
      } });
      return h('label', { class: 'check' }, i, h('span', {}, t.label, t.id === 'erase' && c.ready?.old ? h('span', { class: 'muted', id: 'helper-old' }, ' – braucht die neue Version des Helfers (unten herunterladen)') : null));
    });
    box.replaceChildren(h('h4', {}, 'Rechen-Helfer (anderer PC)'),
      h('label', { class: 'check' }, on, h('span', {}, 'KI auf einem PC im Heimnetz rechnen', h('br'),
        h('span', { class: 'muted' }, 'Leiht sich die NVIDIA-Grafikkarte eines Windows-PCs. Ist er aus oder pausiert, rechnet der Server.'))),
      h('div', { class: 'field' }, h('span', {}, 'Adresse'), url), h('div', { class: 'field' }, h('span', {}, 'Schlüssel'), key),
      h('div', { class: 'field' }, h('span', {}, ''), go), say,
      h('div', { class: 'hint' }, 'Das übernimmt der Helfer:'), h('div', { id: 'helper-tasks' }, ...jobs),
      h('div', { class: 'hint' }, h('a', { href: 'https://github.com/schgucke87/darkroom-for-immich/releases/tag/windows-helfer', target: '_blank', rel: 'noopener' }, 'Helfer für Windows herunterladen'), ' – entpacken, starten, Adresse und Schlüssel hier eintragen.'));
  };
  api('/api/helper').then(fill).catch(() => {});
  return box;
}

/** settings: how the DNGs of the KI-Entrauschen are packed */
function dngSettingsBox() {
  const box = h('div', { id: 'dng-settings' });
  const HINT = {
    compact: '12 Bit mit Tonwertkurve, verlustfrei gepackt. Im fertigen Bild kein sichtbarer Unterschied, auch bei stark aufgehellten Schatten.',
    lossless: '16 Bit, Pixel für Pixel identisch mit dem Ergebnis der KI. Größer, ohne sichtbaren Vorteil.',
    small: 'Mit JPEG komprimiert, kleiner als das Kamera-RAW. Leichter Verlust: feine Strukturen und stark aufgehellte Schatten sind etwas ungenauer.',
  };
  const fill = (c) => {
    const sel = h('select', { id: 'set-dng', onchange: async () => {
      try { fill(await api('/api/server/settings', { method: 'PUT', json: { dng: sel.value } })); } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); fill(c); }
    } }, h('option', { value: 'compact' }, 'Kompakt (Standard)'), h('option', { value: 'lossless' }, 'Verlustfrei'), h('option', { value: 'small' }, 'Klein'));
    sel.value = c.dng;
    box.replaceChildren(h('h4', {}, 'Entrauschte DNGs'),
      h('div', { class: 'field' }, h('span', {}, 'Dateigröße'), sel),
      h('div', { class: 'hint' }, `${HINT[c.dng]} Bei 32 Megapixeln etwa: Kompakt 100 MB, Verlustfrei 140 MB, Klein 20 MB. Gilt für neu entrauschte Fotos.`),
      h('div', { class: 'hint' }, h('a', { href: '#/tools/dngsize', id: 'dng-tool', onclick: () => modal(null) }, 'Vorhandene DNGs umwandeln …')));
  };
  api('/api/server/settings').then(fill).catch(() => {});
  return box;
}

/** settings: Immich's queues paused while Darkroom computes */
function pauseSettingsBox() {
  const box = h('div', { id: 'pause-settings' });
  const fill = (c) => {
    const p = c.pause, st = c.pauseState;
    const save = async (d) => {
      try { fill(await api('/api/server/settings', { method: 'PUT', json: { pause: { ...p, ...d } } })); } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); fill(c); }
    };
    const on = h('input', { type: 'checkbox', id: 'set-pause', checked: p.on, onchange: () => save({ on: on.checked }) });
    const when = h('select', { id: 'set-pause-when', disabled: !p.on, onchange: () => save({ when: when.value }) },
      h('option', { value: 'denoise' }, 'Nur beim KI-Entrauschen'), h('option', { value: 'all' }, 'Auch bei Auto verbessern (Auswahl), HDR, Panorama'));
    when.value = p.when;
    const qs = c.pauseQueues.map((q) => {
      const i = h('input', { type: 'checkbox', 'data-q': q.id, disabled: !p.on, checked: p.queues.includes(q.id),
        onchange: () => save({ queues: i.checked ? [...p.queues, q.id] : p.queues.filter((x) => x !== q.id) }) });
      return h('label', { class: 'check' }, i, h('span', {}, q.label));
    });
    box.replaceChildren(h('h4', {}, 'Immich währenddessen anhalten'),
      h('label', { class: 'check autosave' }, on, h('span', {}, h('b', {}, 'Immichs Aufgaben anhalten, solange Darkroom rechnet'), h('br'),
        h('span', { class: 'muted' }, 'Macht Grafikkarte, Prozessor und Speicher frei. Danach geht es in Immich von selbst weiter; was du selbst angehalten hast, bleibt angehalten.'))),
      !p.on ? '' : h('div', { class: 'hint ' + (st.error ? 'err' : 'ok'), id: 'pause-status' }, st.error ? `✕ ${st.error}` : st.paused.length ? `⏸ Gerade angehalten: ${st.paused.join(', ')}` : '✓ Bereit'),
      h('div', { class: 'field' }, h('span', {}, 'Wann'), when),
      h('div', { class: 'pause-qs' }, ...qs),
      h('div', { class: 'hint' }, 'Miniaturen besser weiterlaufen lassen: Ohne Immichs Vorschaubild erkennt die KI-Automatik bei frisch importierten Fotos nicht, was darauf ist. Laufende Aufgaben beendet Immich noch, und seine KI-Modelle bleiben danach meist noch etwa 5 Minuten auf der Grafikkarte. Der API-Key braucht die Berechtigung „queue.update“ und muss einem Admin gehören.'));
  };
  api('/api/server/settings').then(fill).catch(() => {});
  return box;
}

/** settings: how many developed photos the server keeps in memory */
function serverSettingsBox() {
  const title = () => h('h4', {}, 'Arbeitsspeicher (Server)');
  const box = h('div', { id: 'server-settings' }, title(), h('div', { class: 'hint' }, 'Wird geladen …'));
  const fill = (c) => {
    box.innerHTML = '';
    const sel = h('select', { id: 'set-mem-images' });
    for (let n = 1; n <= c.memMax; n++) {
      sel.append(h('option', { value: String(n) }, `${n} ${n === 1 ? 'Foto' : 'Fotos'}${n === c.memDefault ? ' (Standard)' : ''}`));
    }
    sel.value = String(c.memImages);
    const now = h('div', { class: 'hint', id: 'mem-now' });
    const showNow = (r) => {
      const mp = r.megapixels || [];
      now.textContent = `Gerade im Speicher: ${mp.length ? mp.map((m) => `${String(m).replace('.', ',')} MP`).join(', ') : 'keine Fotos'}`
        + (r.rssMb ? ` · Darkroom belegt insgesamt ca. ${(r.rssMb / 1024).toFixed(1).replace('.', ',')} GB` : '');
    };
    showNow(c);
    sel.addEventListener('change', async () => {
      try {
        const r = await api('/api/server/settings', { method: 'PUT', json: { memImages: +sel.value } });
        showNow(r);
        toast(`Arbeitsspeicher: ${r.memImages} ${r.memImages === 1 ? 'Foto' : 'Fotos'} bereithalten`, { ms: 2000 });
      } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); sel.value = String(c.memImages); }
    });
    box.append(title(), h('div', { class: 'field' }, h('span', {}, 'Entwickelte Fotos bereithalten'), sel),
      h('div', { class: 'hint' }, 'So viele zuletzt geöffnete Fotos bleiben fertig entwickelt im Arbeitsspeicher des Servers – zurückblättern, Zoomen und Speichern gehen dann ohne neue RAW-Entwicklung. Pro Foto etwa 13 Byte je Pixel: 24 MP ≈ 0,3 GB, 32 MP ≈ 0,42 GB, dazu kurzzeitig gut 1 GB beim Speichern. Weniger spart Speicher, kostet aber beim Zurückblättern ein paar Sekunden.'),
      now);
  };
  api('/api/server/settings').then(fill).catch((e) => { box.querySelector('.hint').textContent = 'Nicht verfügbar: ' + e.message; });
  return box;
}

/** settings: graphics card or processor per AI task (stored on the server) */
function aiSettingsBox() {
  const box = h('div', { id: 'ai-settings' }, h('h4', {}, 'KI-Berechnung (Server)'), h('div', { class: 'hint' }, 'Wird geladen …'));
  const fill = (a) => {
    box.innerHTML = '';
    box.append(h('h4', {}, 'KI-Berechnung (Server)'));
    box.append(h('div', { class: 'hint' }, a.gpu
      ? 'Grafikkarte (NVIDIA, CUDA) gefunden. Pro Aufgabe wählbar, wo gerechnet wird.'
      : 'Keine Grafikkarte nutzbar – gerechnet wird auf dem Prozessor. Für eine NVIDIA-Karte das Image :latest-cuda verwenden (siehe Anleitung).'));
    if (a.gpu) {
      const kname = (k) => (k === 0 ? 'Bis zum Neustart behalten' : k < 60 ? `Gleich nach der Berechnung (${k} s)` : `Nach ${k / 60} ${k === 60 ? 'Minute' : 'Minuten'} ohne Nutzung`);
      const keepSel = h('select', { id: 'set-gpu-keep' }, ...a.gpuKeepChoices.map((k) => h('option', { value: String(k) }, kname(k) + (k === 60 ? ' (Standard)' : ''))));
      keepSel.value = String(a.gpuKeep);
      const onGpu = h('span', { class: 'muted', id: 'gpu-models' });
      const showOn = (r) => { onGpu.textContent = `Gerade im Grafikspeicher: ${r.onGpu.length ? r.onGpu.join(', ') : 'nichts'}`; };
      showOn(a);
      keepSel.addEventListener('change', async () => {
        try {
          const r = await api('/api/ai/settings', { method: 'PUT', json: { gpuKeep: +keepSel.value } });
          S.aiAccel = r; showOn(r);
          toast(`Grafikspeicher freigeben: ${kname(r.gpuKeep)}`, { ms: 2000 });
        } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
      });
      const rel = h('button', { class: 'small', id: 'gpu-release', onclick: async () => {
        try {
          const r = await api('/api/ai/release', { method: 'POST' });
          showOn(r);
          toast(r.released ? `${r.released} ${r.released === 1 ? 'Modell' : 'Modelle'} aus dem Grafikspeicher entfernt` : 'Nichts freizugeben', { ms: 2500 });
          srvLoad.tick();
        } catch (e) { toast('Freigeben fehlgeschlagen: ' + e.message, { error: true }); }
      } }, 'Jetzt freigeben');
      box.append(h('div', { class: 'field' }, h('span', {}, 'Grafikspeicher freigeben'), keepSel),
        h('div', { class: 'hint' }, 'Die KI-Modelle bleiben nach einer Berechnung im Grafikspeicher, damit die nächste sofort startet. Nach dieser Zeit ohne Nutzung gibt Darkroom den Speicher wieder frei – wichtig bei kleinen Karten und wenn Immich die Karte mitbenutzt. Den Arbeitsspeicher einer Berechnung gibt Darkroom immer gleich danach zurück; passt ein Modell nicht mehr hinein, werden erst die gerade unbenutzten entfernt.'),
        h('div', { class: 'gpu-now' }, onGpu, rel));
    }
    for (const t of a.tasks) {
      const dev = h('select', { 'data-task': t.id },
        h('option', { value: 'auto' }, 'Automatisch (Grafikkarte, wenn vorhanden)'),
        h('option', { value: 'gpu' }, 'Grafikkarte'),
        h('option', { value: 'cpu' }, 'Prozessor'));
      dev.value = t.device;
      const fb = h('input', { type: 'checkbox', 'data-task': t.id, checked: t.fallback });
      const st = t.status || {};
      const used = st.device ? `Zuletzt: ${st.device === 'helper' ? 'Helfer im Netzwerk' : st.device === 'gpu' ? 'Grafikkarte' : 'Prozessor'}${st.fellBack ? ' (Grafikkarte fehlgeschlagen)' : ''}` : '';
      const save = async () => {
        try {
          const r = await api('/api/ai/settings', { method: 'PUT', json: { tasks: { [t.id]: { device: dev.value, fallback: fb.checked } } } });
          S.aiAccel = r;
          toast(`${t.label}: ${dev.value === 'cpu' ? 'Prozessor' : dev.value === 'gpu' ? 'Grafikkarte' : 'automatisch'}${fb.checked ? '' : ', ohne Rückfall'}`, { ms: 2000 });
        } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
      };
      dev.addEventListener('change', save); fb.addEventListener('change', save);
      box.append(h('div', { class: 'field' }, h('span', {}, t.label), dev),
        h('label', { class: 'check ai-fb' }, fb, h('span', {}, 'Bei einem Fehler der Grafikkarte auf dem Prozessor weiterrechnen',
          h('br'), h('span', { class: 'muted' }, used || 'Langsamer, aber das Ergebnis ist dasselbe.'),
          st.error ? h('span', { class: 'muted', title: st.error }, ` – ${st.error.slice(0, 90)}`) : null)));
    }
  };
  api('/api/ai/settings').then(fill).catch((e) => { box.querySelector('.hint').textContent = 'Nicht verfügbar: ' + e.message; });
  return box;
}

// ---------------------------------------------------------------- save (split button)
function saveChoices() {
  const cur = targetVersion();
  const n = nextVersionNo();
  const stackTxt = (on) => (on ? 'gestapelt' : 'eigenständig');
  const main = cur
    ? { mode: 'replace', stack: cur.stacked !== false, label: 'Speichern', sub: `${cur.name} aktualisieren (${stackTxt(cur.stacked !== false)})` }
    : { mode: 'duplicate', stack: settings.stack, label: 'Speichern', sub: `${S.info?.versions?.length ? `Als Version ${n}` : 'Bearbeitung'} speichern (${stackTxt(settings.stack)})` };
  const list = [main];
  if (cur) list.push({ mode: 'duplicate', stack: settings.stack, label: 'Als Duplikat speichern', sub: `Neue Version ${n} (${stackTxt(settings.stack)}), ${cur.name} bleibt erhalten` });
  list.push(settings.stack
    ? { mode: 'duplicate', stack: false, label: cur ? 'Duplikat als eigenständiges Foto' : 'Als eigenständiges Foto speichern', sub: 'Nicht stapeln – zweites Foto neben dem Original' }
    : { mode: 'duplicate', stack: true, label: cur ? 'Duplikat im Stapel speichern' : 'Mit dem Original stapeln', sub: 'Bearbeitung oben, Original darunter' });
  return list;
}
function closeSaveMenu() { $('#save-menu').classList.add('hidden'); }
function openSaveMenu() {
  if (!S.recipe || S.saving) return;
  const menu = $('#save-menu');
  menu.innerHTML = '';
  for (const c of saveChoices()) menu.append(h('button', { role: 'menuitem', onclick: () => doSave(c) }, c.label, h('small', {}, c.sub)));
  menu.append(h('hr'), replaceOriginalItem());
  menu.append(h('hr'), h('button', { role: 'menuitem', onclick: () => { closeSaveMenu(); exportDialog([S.id], { current: true }); } }, 'Exportieren / Herunterladen …',
    h('small', {}, 'Als Datei auf dieses Gerät (Strg+Umschalt+E)')),
    h('button', { role: 'menuitem', onclick: () => { closeSaveMenu(); printCurrent(); } }, 'Drucken …', h('small', {}, 'Mit den Einstellungen, wie sie jetzt sind (Strg+P)')));
  menu.append(h('button', { role: 'menuitem', onclick: openSettings }, 'Einstellungen …', h('small', {}, `${settings.format === 'tiff' ? 'TIFF 16 Bit' : `JPEG, Qualität ${settings.quality}`}`)));
  menu.classList.remove('hidden');
  const r = $('#save-split').getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.querySelector('button').focus();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#save-menu, #btn-save-more')) closeSaveMenu(); });
$('#btn-save-more').addEventListener('click', () => ($('#save-menu').classList.contains('hidden') ? openSaveMenu() : closeSaveMenu()));
$('#btn-save').addEventListener('click', () => doSave(saveChoices()[0]));
function updateSaveButton() {
  if (!S.info) return;
  $('#btn-save').title = `${saveChoices()[0].sub} (Strg+S)`;
}

// ---- replace the original (e.g. only rotated): lossless when only rotated / mirrored
function rotationOnly() {
  const r = S.recipe;
  return JSON.stringify({ ...r, geometry: { ...r.geometry, rot: 0, flip: false } }) === JSON.stringify(defaultRecipe(S.mode))
    && (r.geometry.rot % 4 !== 0 || !!r.geometry.flip);
}
function replaceOriginalItem() {
  const nVers = (S.info?.versions || []).filter((v) => v.editId !== S.id).length;
  const changed = JSON.stringify(S.recipe) !== JSON.stringify(defaultRecipe(S.mode));
  const why = nVers ? `Nicht möglich: ${nVers === 1 ? 'eine gespeicherte Version' : `${nVers} gespeicherte Versionen`} – vorher löschen`
    : !changed ? 'Nichts geändert' : '';
  const sub = why || (rotationOnly() ? 'Nur gedreht/gespiegelt: verlustfrei (JPEG, TIFF, DNG) – altes Original in den Papierkorb'
    : 'Neu berechnet in voller Auflösung – altes Original in den Papierkorb');
  return h('button', { role: 'menuitem', id: 'btn-replace-original', class: 'warn-item', disabled: !!why, onclick: replaceOriginal }, 'Original ersetzen', h('small', {}, sub));
}
async function replaceOriginal() {
  if (!S.recipe || S.saving || !S.px) return;
  closeSaveMenu();
  const id = S.id, lossless = rotationOnly();
  const name = S.info?.asset?.originalFileName || S.info?.asset?.name || 'das Foto';
  if (!confirm(`Original „${name}“ ersetzen?\n\n${lossless
    ? 'Es wurde nur gedreht/gespiegelt: Bei JPEG, TIFF und DNG bleibt die Datei Bit für Bit erhalten, nur die Ausrichtung ändert sich (andere Formate werden neu berechnet).'
    : `Das Foto wird mit allen Änderungen in voller Auflösung neu berechnet (${settings.format === 'tiff' ? 'TIFF 16 Bit' : `JPEG, Qualität ${settings.quality}`}). Bei RAW-Dateien geht die RAW-Datei damit verloren.`}\n\nAlben, Favorit, Stichwörter, Bewertung, Beschreibung und Ort werden übernommen. Personen erkennt Immich neu. Das alte Original kommt in den Papierkorb von Immich und lässt sich dort wiederherstellen.`)) return;
  if (S.tool === 'crop') setTool(null);
  S.saving = true;
  const btns = [$('#btn-save'), $('#btn-save-more')];
  btns.forEach((b) => { b.disabled = true; });
  toast(`<span class="spinner"></span> Original wird ersetzt…`, { html: true, ms: 600000 });
  try {
    const res = await api(`/api/replace-original/${id}`, { method: 'POST', json: { recipe: S.recipe, format: settings.format, quality: settings.quality } });
    S.lib.stale = true;
    pre.delete(id);
    markDrafts([id], false);
    toast(`Original ersetzt${res.lossless ? ' – verlustfrei, nur die Ausrichtung geändert' : ''}. Das alte liegt im Papierkorb von Immich.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 8000 });
    if (S.id === id) {
      replaceHash(`#/edit/${res.id}`); // the new original (its settings start from scratch); "back" shows it in the viewer
    }
  } catch (e) {
    toast('Original ersetzen fehlgeschlagen: ' + e.message, { error: true, ms: 10000 });
  } finally {
    S.saving = false;
    btns.forEach((b) => { b.disabled = false; });
    updateSaveButton();
  }
}
async function doSave({ mode, stack }) {
  if (!S.recipe || S.saving || !S.px) return;
  closeSaveMenu();
  if (S.tool === 'crop') setTool(null);
  S.saving = true;
  const btns = [$('#btn-save'), $('#btn-save-more')];
  btns.forEach((b) => { b.disabled = true; });
  $('#btn-save').classList.add('busy');
  $('#btn-save .lbl').textContent = 'Speichert…';
  toast('<span class="spinner"></span> Wird in voller Auflösung entwickelt und hochgeladen…', { html: true, ms: 600000 });
  const id = S.id, tile = S.openedVia || S.id;
  savingNow.add(id);
  captureLook([tile], id);
  try {
    const res = await api(`/api/export/${id}`, { method: 'POST', json: { recipe: S.recipe, format: settings.format, quality: settings.quality, mode, editId: S.target, stack } });
    S.lib.stale = true;
    pre.delete(id);
    // the new version will be the tile: the same picture until Immich has one
    const lk = savingLook.get(tile);
    if (lk && res.editId && res.editId !== tile) savingLook.set(res.editId, { ...lk });
    if (S.id === id) {
      S.info.versions = res.versions; S.info.editId = res.editId; S.target = res.editId; S.info.draft = null;
      renderVersions();
    }
    const link = S.status?.publicUrl ? ` · <a href="${S.status.publicUrl}/photos/${res.editId}" target="_blank" rel="noopener">In Immich öffnen</a>` : '';
    toast(`Version ${res.version} gespeichert${stack ? '' : ' (eigenständig)'} – ${res.width}×${res.height}, ${res.seconds}s${link}${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 9000 });
    api(`/api/draft/${id}`, { method: 'PUT', json: { recipe: null } }).catch(() => {});
    markDrafts([id, S.openedVia].filter(Boolean), false);
  } catch (e) {
    toast('Speichern fehlgeschlagen: ' + e.message, { error: true, ms: 10000 });
  } finally {
    savingNow.delete(id);
    syncSavingCells();
    refreshTiles([id]);
    S.saving = false;
    btns.forEach((b) => { b.disabled = false; });
    $('#btn-save').classList.remove('busy');
    $('#btn-save .lbl').textContent = 'Speichern';
    updateSaveButton();
  }
}
$('#btn-logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

// ====================================================================== keyboard
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' && document.activeElement.type !== 'range' || tag === 'SELECT' || tag === 'TEXTAREA';
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') {
    if (!$('#save-menu').classList.contains('hidden')) { closeSaveMenu(); return; }
    if (!$('#modal').classList.contains('hidden')) { modal(null); return; }
    if (S.tool === 'crop') { cancelCrop(); return; }
    if (S.tool) { setTool(null); return; }
  }
  if (S.view === 'library' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && $('#modal').classList.contains('hidden')) {
    const ids = S.sel.size ? [...S.sel] : S.hoverId ? [S.hoverId] : [];
    const cur = S.lib.items.find((a) => a.id === ids[0]);
    if (ids.length && flagKey(e, ids, cur)) { e.preventDefault(); return; }
    if ((e.key === 'c' || e.key === 'C') && S.sel.size >= 2 && S.sel.size <= 4) { e.preventDefault(); compareView([...S.sel]); return; }
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p' && $('#modal').classList.contains('hidden') && printCurrent()) { e.preventDefault(); return; }
  if (S.view === 'viewer' && !typing && !mod && !e.altKey && $('#modal').classList.contains('hidden')) {
    if (S.vAsset && flagKey(e, [S.vid], S.vAsset)) { e.preventDefault(); return; }
    const k = e.key;
    if (k === ' ' && (vIsVideo() || S.vAsset?.live)) { e.preventDefault(); if (vIsVideo()) vTogglePlay(); else vLivePlay(false); return; }
    if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); vGo(k === 'ArrowRight' ? 1 : -1); }
    else if (k === 'e' || k === 'E' || k === 'Enter') { e.preventDefault(); editFromViewer(); }
    else if (k === 'I') showExif(S.vid);
    else if (k === 'd' || k === 'D') downloadShown();
    else if (k === 'i') togglePhotoInfo();
    else if ((k === 'z' || k === 'Z') && !vIsVideo()) vToggleZoom();
    else if (k === 'f' || k === 'F') filmstrip.toggle();
    else if (k === 'Escape' || k === 'g' || k === 'G') backToLibrary();
    return;
  }
  if (S.view === 'vedit' && !typing && $('#modal').classList.contains('hidden')) { if (vedit.key(e)) return; }
  if (S.view !== 'develop' || typing) return;
  if (e.key === 'Tab' && !mod && !e.altKey) { e.preventDefault(); togglePanels(); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); gotoHistory(S.hIndex + (e.shiftKey ? 1 : -1)); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); gotoHistory(S.hIndex + 1); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); const c = saveChoices(); doSave(e.shiftKey && c.length > 2 ? c[1] : c[0]); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); copySettings(); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); exportDialog([S.id], { current: true }); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteSettings(); return; }
  if (mod) return;
  if (local.key(e)) { e.preventDefault(); return; }
  if ((e.key === 'q' || e.key === 'Q')) { setTool(S.tool === 'heal' ? null : 'heal'); return; }
  if ((e.key === 'm' || e.key === 'M')) { setTool(S.tool === 'mask' ? null : 'mask'); return; }
  if (!e.altKey && S.info && flagKey(e, [S.id], S.info.asset)) return;
  if (e.key === 'j' || e.key === 'J') { toggleClip(3); return; }
  if (e.key === '\\') { S.before = !S.before; updateToolButtons(); draw(); }
  else if (e.key === 'r' || e.key === 'R') setTool(S.tool === 'crop' ? null : 'crop');
  else if (e.key === 'Enter' && S.tool === 'crop') setTool(null);
  else if (e.key === 'w' || e.key === 'W') setTool(S.tool === 'wb' ? null : 'wb');
  else if (e.key === 'z' || e.key === 'Z') toggleZoom();
  else if (e.key === 'g' || e.key === 'G') location.hash = libHash();
  else if (e.key === 'I') showExif(S.id);
  else if (e.key === 'i') togglePhotoInfo();
  else if (e.key === 'f' || e.key === 'F') filmstrip.toggle();
  else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && tag !== 'INPUT') neighbour(e.key === 'ArrowRight' ? 1 : -1);
});

// ====================================================================== mobile layout
// Phones (also with "desktop site" switched on) and small tablets in portrait.
const mobileQuery = matchMedia('(max-width: 760px), (pointer: coarse) and (hover: none) and (max-width: 1100px), (pointer: coarse) and (max-height: 520px)');
function applyMobile() {
  S.mobile = mobileQuery.matches;
  document.body.classList.toggle('mobile', S.mobile);
  // search and collections: on the phone above the photos, on the computer in the bar over them
  const search = $('#search'), coll = $('#collections');
  if (S.mobile) { $('#library .side').prepend(search); $('#library .chips').append(coll); } else $('#library .lib-bar').prepend(search, coll);
  $$('#develop details.panel').forEach((d) => { d.open = S.mobile || !d.dataset.pid || panelDefaultOpen(d.dataset.pid); });
  if (S.mobile && S.mcat === undefined) setCat(settings.mSheet === 'closed' ? '' : 'light');
  layout(); draw();
}
/** show the controls of one category in the bottom sheet ('' = sheet closed) */
function setCat(cat) {
  if (cat === S.mcat) cat = '';
  if (cat === 'crop' && S.tool !== 'crop') { S.prevCat = S.mcat || 'light'; setTool('crop'); }
  else if (cat !== 'crop' && S.tool === 'crop') setTool(null);
  if (cat === 'heal') setTool('heal');
  else if (cat === 'masks') setTool('mask');
  else if (S.tool === 'heal' || S.tool === 'mask') setTool(null);
  S.mcat = cat;
  const dev = $('#develop');
  dev.dataset.cat = cat;
  dev.classList.toggle('sheet-left', cat === 'presets');
  dev.classList.toggle('sheet-right', !!cat && cat !== 'presets');
  $$('#develop [data-m]').forEach((el) => el.classList.toggle('m-hide', !!cat && !el.dataset.m.split(' ').includes(cat)));
  $$('#m-bar [data-cat]').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  $$('#develop > .side').forEach((x) => { x.scrollTop = 0; });
}
$$('#m-bar [data-cat]').forEach((b) => b.addEventListener('click', () => setCat(b.dataset.cat)));
{ // tap: auto with the active profile; hold (or right click): choose / create profiles
  const b = $('#m-bar [data-act=auto]');
  let lp = 0, held = false;
  b.addEventListener('pointerdown', () => { held = false; clearTimeout(lp); lp = setTimeout(() => { held = true; openAutoMenu(b); }, 550); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, () => clearTimeout(lp)));
  b.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(lp); if (!held) { held = true; openAutoMenu(b); } });
  $('#m-bar [data-act=auto-more]').addEventListener('click', () => openAutoMenu(b));
  b.addEventListener('click', () => {
    if (held) { held = false; return; }
    if (!S.recipe) return;
    const prof = activeAutoProfile();
    toast(autoTone() === 'undone' ? 'Automatik zurückgenommen.' : `Automatik angewendet${prof.id === 'std' ? '' : ` („${prof.name}“)`}.`, { ms: 1500 });
  });
}
$('#m-back').addEventListener('click', () => {
  if (S.view === 'viewer') { backToLibrary(); return; }
  if (S.view === 'vedit') {
    const id = vedit.state.id;
    if (vedit.dirty() && !confirm('Ungespeicherte Änderungen am Video verwerfen?')) return;
    if (S.fromViewer && S.fromViewer === id) history.back(); else location.hash = `#/view/${id}`;
    return;
  }
  if (S.view !== 'develop') { location.hash = libHash(); return; }
  // editor -> viewer: show the saved result if there is one
  const v = targetVersion();
  const live = (x) => x === S.id || (S.info?.versions || []).some((y) => y.editId === x);
  const to = v ? v.editId : S.openedVia && live(S.openedVia) ? S.openedVia : S.id; // (a deleted version: its original)
  if (S.fromViewer && (S.fromViewer === S.id || S.fromViewer === S.openedVia)) {
    // came from the viewer: step back to it instead of a new history entry (else "back" in the viewer
    // would lead into the editor again); a saved version replaces the photo shown there
    const gone = !live(S.fromViewer); // e.g. all versions deleted
    if ((v && to !== S.fromViewer) || gone) S.backReplace = { from: S.fromViewer, to };
    history.back();
    return;
  }
  location.hash = `#/view/${to}`;
});

// ====================================================================== install as app
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installEvt = null;
function showInstall(on) { $('#btn-install').classList.toggle('hidden', !on || isStandalone()); }
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; showInstall(true); });
window.addEventListener('appinstalled', () => { installEvt = null; showInstall(false); toast('Darkroom wurde als App installiert.'); });
$('#btn-install').addEventListener('click', async () => {
  if (installEvt) {
    installEvt.prompt();
    const choice = await installEvt.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') { installEvt = null; showInstall(false); }
    return;
  }
  modal([
    h('h3', {}, 'Darkroom als App installieren'),
    isIOS
      ? h('ol', { class: 'hint' }, h('li', {}, 'In Safari unten auf „Teilen“ tippen (Quadrat mit Pfeil).'), h('li', {}, '„Zum Home-Bildschirm“ wählen und „Hinzufügen“ tippen.'))
      : h('ol', { class: 'hint' }, h('li', {}, 'Im Browser-Menü (⋮) „App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.'), h('li', {}, 'Funktioniert nur über HTTPS (z. B. über deinen Reverse-Proxy).')),
    h('div', { class: 'hint' }, 'Die App aktualisiert sich danach automatisch, sobald eine neue Version auf dem Server läuft.'),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'OK')),
  ]);
});
if (isIOS) showInstall(true);

// ====================================================================== automatic updates
// The server reports a version fingerprint; when it changes (new container
// image), the app reloads itself – right away when nothing is being edited,
// otherwise when the app goes to the background, the user leaves the editor,
// or taps "Jetzt aktualisieren". The current edit is kept as a draft.
let upload = null; // the import (library → Import)
const importing = () => upload?.state.phase === 'run';
const updates = {
  version: document.querySelector('meta[name=app-version]')?.content,
  ready: false,
  async check() {
    try {
      const r = await fetch('/version.json', { cache: 'no-store' });
      const { version } = await r.json();
      if (version && updates.version && version !== updates.version) updates.found();
    } catch { /* offline: try again later */ }
  },
  found() {
    if (updates.ready) return;
    updates.ready = true;
    navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
    const busy = (S.view === 'develop' && document.visibilityState === 'visible') || S.saving || importing() || !$('#modal').classList.contains('hidden');
    if (busy) $('#update-bar').classList.remove('hidden'); else updates.apply();
  },
  async apply() {
    if (S.saving || importing()) { setTimeout(updates.apply, 2000); return; } // an import is not interrupted
    $('#update-bar').classList.add('hidden');
    toast('Neue Version wird geladen…');
    await saveDraftNow();
    location.reload();
  },
};
$('#btn-update').addEventListener('click', () => updates.apply());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') updates.check();
  else if (updates.ready && !S.saving && !importing()) updates.apply();
});
setInterval(() => updates.check(), 5 * 60 * 1000);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
  // a tapped notification: the app comes to the front with the task list open
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data?.openTasks) return;
    tasks.refresh();
    if (S.view === 'library' && !jobs.popOpen && !$('#jobs').classList.contains('hidden')) jobs.togglePop(true);
  });
}

// ====================================================================== init
function init() {
  try { R = new Renderer(canvas); }
  catch (e) { document.body.innerHTML = `<p style="padding:40px">${e.message}</p>`; return; }
  local = initLocal({
    S, R, h, $, toast, draw, commit: (l) => commit(l), refreshControls, slider, check, eventToOut, outToSrc, srcToOut,
    displayGeo, stage, canvas, setTool, viewRect: () => viewRect, aiInfo: () => S.aiInfo, aiState: (k) => S.ai?.[k], eraseBusy: () => !!S.eraseBusy, erasePending: () => (S.eraseBusy && S.erasePending) || [], eraseT0: () => S.eraseT0,
    samplePx: (u, v) => {
      const px = S.px; if (!px) return null;
      const x = Math.round(u * px.w - 0.5), y = Math.round(v * px.h - 0.5);
      if (x < 0 || y < 0 || x >= px.w || y >= px.h) return null;
      const i = (y * px.w + x) * 3;
      return [H2F[px.rgb[i]], H2F[px.rgb[i + 1]], H2F[px.rgb[i + 2]]];
    },
  });
  buildPanels();
  applyMobile();
  albumPane.apply();
  mobileQuery.addEventListener('change', () => { applyMobile(); albumPane.apply(); });
  tools = initTools({ $, h, api, toast, toastAction: actionToast, modal, changed: () => { S.lib.stale = true; loadAlbums(); } });
  upload = initUpload({
    $, h, api, toast, modal, albums: () => S.albums || [],
    reload: () => { S.lib.stale = true; loadAlbums(); if (S.view === 'library') loadGrid(true); },
    openEdit: (id) => { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${id}`; },
    openAlbum: (id) => { location.hash = `#/album/${id}`; },
  });
  $('#btn-import').addEventListener('click', upload.open);
  vedit = initVideoEditor({ $, h, api, toast, fmtDur, onSaved: () => { S.lib.stale = true; } });
  // keep crop valid when the angle slider moves
  const angleCtl = controlsByPath['geometry.angle'];
  const origRefresh = angleCtl.refresh;
  angleCtl.refresh = () => { angleWatcher(); origRefresh(); if (S.tool === 'crop') { if (S.cropFill) { layout(); draw(); } else drawCropOverlay(); } };
  new ResizeObserver(() => { layout(); draw(); }).observe(stage);
  checkStatus();
  srvLoad.start();
  api('/api/ai').then((a) => { S.aiInfo = a; local.renderMasks(); local.renderSpots(); }).catch(() => {});
  loadAlbums();
  loadPresets();
  loadAutoPresets();
  route();
  if (!location.hash.startsWith('#/edit/')) loadGrid(true);
}
init();
