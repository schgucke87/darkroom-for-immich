// Import from the phone or the computer: photos and videos chosen in the browser (a memory card in
// a USB reader, a folder, files dropped on the dialog) go in pieces to Darkroom and from there into
// Immich. Resumable (the server keeps the pieces; choosing the same files again goes on where it
// stopped), RAW+JPEG of one shot become a stack (JPEG on top, the RAW as its original), optionally
// into an album. While it runs the screen stays on.
import { albumState, setAlbumBadge, albumSummary } from './albumcombo.js';

const RAW = ['cr3', 'cr2', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'erf', 'mef', 'mos', 'kdc', 'dcr', 'raw', 'rwl'];
const IMG = ['jpg', 'jpeg', 'heic', 'heif', 'tif', 'tiff', 'png', 'webp', 'avif'];
const VID = ['mp4', 'mov', 'm4v', 'avi', 'mts', 'm2ts', '3gp', 'mkv', 'webm'];
// sidecars: XMP (raw converters, Photos exports) and AAE (edits from Apple Photos) - with their photo
const SIDE = ['xmp', 'aae'];
// by extension, not "image/*": Android does not know CR3 as an image and would hide it
const ACCEPT = [...RAW, ...IMG, ...VID, ...SIDE].map((e) => '.' + e).join(',');
const extOf = (n) => (n.includes('.') ? n.slice(n.lastIndexOf('.') + 1).toLowerCase() : '');
const kindOf = (n) => { const e = extOf(n); return RAW.includes(e) ? 'raw' : IMG.includes(e) ? 'img' : VID.includes(e) ? 'vid' : null; };
const stemOf = (n) => n.replace(/\.[^.]*$/, '').toLowerCase();
const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' kB');
const fmtEta = (s) => (s < 60 ? 'unter 1 Min.' : s < 3600 ? `${Math.round(s / 60)} Min.` : `${Math.floor(s / 3600)} Std. ${Math.round((s % 3600) / 60)} Min.`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function initUpload(ctx) {
  const { $, h, api, toast, modal } = ctx;
  const st = {
    items: [],        // { file, name, size, mtime, kind, path, pair (index of the JPEG), key, offset, done, skip, error, res }
    phase: 'pick',    // pick | run | done
    mode: 'stack',    // RAW+JPEG: stack | raw (only the RAW) | both
    album: '',
    albumMode: 'one', // or 'folders': one album per folder without subfolders
    folderAlbums: {}, // path -> { on, name }
    root: null, sent: 0, total: 0, cur: -1, stop: false, wait: '', rate: 0, t0: 0, albumRes: null, notes: [],
    sides: [],        // { file, name, path }: XMP / AAE files chosen with the photos
    sideMeta: true,   // XMP: rating, keywords, description
    sideDev: true,    // XMP / AAE: develop settings as start settings
  };
  let wake = null;

  // ------------------------------------------------------------------ choosing
  const input = (folder) => {
    const el = h('input', { type: 'file', multiple: true, accept: folder ? null : ACCEPT, style: 'display:none' });
    if (folder) el.webkitdirectory = true;
    el.addEventListener('change', () => { add([...el.files]); el.remove(); });
    document.body.append(el);
    return el;
  };
  const canFolder = () => 'webkitdirectory' in document.createElement('input') && !matchMedia('(pointer: coarse)').matches;

  function add(files) {
    if (st.phase !== 'pick') return;
    let other = 0;
    const seen = new Set(st.items.map((it) => `${it.path}/${it.name}/${it.size}`));
    for (const f of files) {
      const name = f.name, path = (f.webkitRelativePath || f._path || '').split('/').slice(0, -1).join('/');
      if (!name.startsWith('.') && SIDE.includes(extOf(name)) && f.size <= 4 << 20) {
        if (!st.sides.some((s) => s.path === path && s.name === name)) st.sides.push({ file: f, name, path });
        continue;
      }
      if (name.startsWith('.') || !kindOf(name)) { other++; continue; } // ._IMG (Mac), CTG, THM …
      const k = `${path}/${name}/${f.size}`;
      if (seen.has(k)) continue;
      seen.add(k);
      st.items.push({ file: f, name, size: f.size, mtime: f.lastModified || 0, kind: kindOf(name), path });
    }
    if (other) st.notes = [`${other} ${other === 1 ? 'Datei' : 'Dateien'} ohne Foto/Video (z. B. Kamera-Verwaltungsdateien) ${other === 1 ? 'wird' : 'werden'} nicht importiert.`];
    st.items.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
    render();
  }

  // drag & drop: files and whole folders
  async function readEntry(entry, path, out) {
    if (entry.isFile) {
      await new Promise((res) => entry.file((f) => { f._path = path + '/' + f.name; out.push(f); res(); }, res));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
        if (!batch.length) break;
        for (const e of batch) await readEntry(e, path + '/' + entry.name, out);
      }
    }
  }
  async function onDrop(e) {
    e.preventDefault();
    st.root?.classList.remove('drag');
    const entries = [...(e.dataTransfer?.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.length) { add([...(e.dataTransfer?.files || [])]); return; }
    const out = [];
    for (const en of entries) await readEntry(en, '', out);
    add(out);
  }

  /** the XMP / AAE of each photo: IMG_1.CR2.xmp to that file; IMG_1.xmp / IMG_1.AAE / IMG_O1.AAE to the
   *  RAW of the shot if there is one, else to its JPEG/HEIC (or video) */
  function sides(byStem) {
    const idx = new Map(st.sides.map((s) => [`${s.path}/${s.name.toLowerCase()}`, s]));
    const used = new Set();
    for (const g of byStem.values()) {
      const raw = g.find((x) => x.kind === 'raw');
      for (const it of g) {
        const p = it.path + '/', stem = stemOf(it.name), main = !raw || it === raw;
        const pick = (...names) => { for (const n of names) { const s = n && idx.get(p + n); if (s) { used.add(s); return s; } } return null; };
        it.xmpF = pick(it.name.toLowerCase() + '.xmp', main && stem + '.xmp');
        it.aaeF = main ? pick(stem + '.aae', /^img_\d/.test(stem) ? 'img_o' + stem.slice(4) + '.aae' : null) : null;
      }
    }
    return { xmp: st.items.filter((it) => it.xmpF && !it.drop).length, aae: st.items.filter((it) => it.aaeF && !it.drop).length,
      unused: st.sides.filter((s) => !used.has(s)).length };
  }

  /** RAW and JPEG of one shot (same folder, same name): the JPEG first, the RAW points to it */
  function plan() {
    for (const it of st.items) { delete it.pair; it.drop = false; }
    const byStem = new Map();
    for (const it of st.items) {
      const k = it.path + '/' + stemOf(it.name);
      if (!byStem.has(k)) byStem.set(k, []);
      byStem.get(k).push(it);
    }
    let pairs = 0;
    for (const g of byStem.values()) {
      const raw = g.find((x) => x.kind === 'raw'), img = g.find((x) => x.kind === 'img');
      if (!raw || !img) continue;
      pairs++;
      if (st.mode === 'raw') img.drop = true;
      else if (st.mode === 'stack') raw.pair = img;
    }
    const side = sides(byStem);
    // a JPEG before its RAW
    const order = st.items.filter((it) => !it.drop);
    order.sort((a, b) => (a.pair === b ? 1 : b.pair === a ? -1 : 0) || a.mtime - b.mtime || a.name.localeCompare(b.name));
    return { order, pairs, side };
  }
  const counts = () => {
    const c = { raw: 0, img: 0, vid: 0, bytes: 0 };
    for (const it of st.items) { c[it.kind]++; c.bytes += it.size; }
    return c;
  };

  // ------------------------------------------------------------------ uploading
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !wake && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { /* not allowed */ }
  }
  document.addEventListener('visibilitychange', () => { if (st.phase === 'run') keepAwake(); });
  window.addEventListener('beforeunload', (e) => { if (st.phase === 'run') { e.preventDefault(); e.returnValue = ''; } });

  /** a request that waits out a lost connection (phone out of Wi-Fi, server restarted) */
  async function net(fn, what) {
    for (let n = 0; ; n++) {
      if (st.stop) throw new Error('stop');
      try {
        const r = await fn();
        if (r.status >= 500 && n < 60) throw new TypeError('server ' + r.status);
        st.wait = '';
        return r;
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
        const ms = Math.min(30000, 1000 * 2 ** Math.min(n, 5));
        st.wait = `Verbindung unterbrochen (${what}) – neuer Versuch in ${Math.round(ms / 1000)} s …`;
        render();
        await Promise.race([sleep(ms), new Promise((r) => window.addEventListener('online', r, { once: true }))]);
      }
    }
  }

  async function start() {
    const { order } = plan();
    if (!order.length) return;
    st.phase = 'run'; st.stop = false; st.cur = -1; st.albumRes = null;
    st.run = order;
    st.total = order.reduce((a, it) => a + it.size, 0);
    st.sent = 0; st.t0 = performance.now(); st.rate = 0;
    keepAwake();
    render();
    st.chunk = 8 << 20;
    try {
      const r = await net(() => fetch('/api/upload/start', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: order.map((it) => ({ name: it.name, size: it.size, mtime: it.mtime })) }) }), 'Start');
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
      const j = await r.json();
      st.chunk = Math.min(st.chunk, j.chunk || st.chunk);
      j.files.forEach((f, i) => Object.assign(order[i], { key: f.key, offset: f.offset || 0, done: f.done || null, skip: f.skip || null }));
      st.sent = order.reduce((a, it) => a + (it.done || it.skip ? it.size : it.offset || 0), 0);
      st.resumed = order.filter((it) => !it.done && it.offset > 0).length;
      st.already = order.filter((it) => it.done).length;
      for (let i = 0; i < order.length && !st.stop; i++) {
        const it = order[i];
        st.cur = i;
        if (it.done || it.skip) { it.res = it.done; continue; }
        try {
          await one(it);
        } catch (e) {
          if (e.message === 'stop') break;
          it.error = e.message || String(e);
        }
        render();
      }
      const landed = (list) => [...new Set(list.filter((it) => it.res && !it.res.trashed && !(it.pair && order.includes(it.pair))).map((it) => it.res.top || it.res.id))];
      if (!st.stop && st.albumMode === 'folders' && folderInfo().leafs.length) {
        // one album per folder (the same name twice: one album)
        const groups = new Map();
        for (const f of folderInfo().leafs) {
          const c = st.folderAlbums[f.path];
          if (!c?.on || !c.name.trim()) continue;
          const k = c.name.trim().toLowerCase();
          if (!groups.has(k)) groups.set(k, { name: c.name.trim(), items: [] });
          groups.get(k).items.push(...order.filter((it) => it.path === f.path || (it.pair && it.pair.path === f.path)));
        }
        st.albumRes = [];
        for (const g of groups.values()) {
          const ids = landed(g.items);
          if (!ids.length) continue;
          try { st.albumRes.push(await api('/api/upload/album', { method: 'POST', json: { album: g.name, ids } })); } catch (e) { st.albumRes.push({ name: g.name, error: e.message }); }
        }
      } else if (!st.stop && st.album.trim()) {
        const ids = landed(order);
        if (ids.length) {
          try { st.albumRes = [await api('/api/upload/album', { method: 'POST', json: { album: st.album.trim(), ids } })]; } catch (e) { st.albumRes = [{ name: st.album.trim(), error: e.message }]; }
        }
      }
    } catch (e) {
      if (e.message !== 'stop') toast('Import: ' + e.message, { error: true, ms: 8000 });
    }
    st.phase = st.stop ? 'pick' : 'done';
    st.wait = '';
    try { await wake?.release(); } catch { /* */ }
    wake = null;
    ctx.reload?.();
    render();
    if (!st.root?.isConnected) toast(st.stop ? 'Import angehalten' : summary(), { ms: 8000 });
  }

  // the folders of the chosen files: those without subfolders can each become an album
  function folderInfo() {
    const paths = [...new Set(st.items.map((it) => it.path))];
    const hasSub = (p) => paths.some((x) => x !== p && (p === '' || x.startsWith(p + '/')));
    const count = (p) => st.items.filter((it) => it.path === p).length;
    const leafs = paths.filter((p) => p && !hasSub(p)).sort((a, b) => a.localeCompare(b, 'de')).map((p) => ({ path: p, n: count(p) }));
    const parents = paths.filter((p) => hasSub(p) || !p).map((p) => ({ path: p, n: count(p) })).filter((x) => x.n);
    return { leafs, parents };
  }

  async function one(it) {
    let off = it.offset || 0;
    for (;;) {
      while (off < it.size) {
        if (st.stop) throw new Error('stop');
        const end = Math.min(it.size, off + st.chunk), t = performance.now();
        const r = await net(() => fetch(`/api/upload/${it.key}?offset=${off}`, { method: 'PUT', body: it.file.slice(off, end) }), it.name);
        if (r.status === 409) { const j = await r.json(); st.sent += j.offset - off; off = j.offset; continue; }
        // a reverse proxy in front of Darkroom that takes less per request (nginx: 1 MB): smaller pieces
        if (r.status === 413 && st.chunk > 128 << 10) { st.chunk = Math.max(128 << 10, st.chunk >> 1); continue; }
        if (r.status === 401) { location.reload(); throw new Error('stop'); }
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
        const dt = (performance.now() - t) / 1000, n = end - off;
        st.rate = st.rate ? st.rate * 0.7 + (n / Math.max(dt, 0.05)) * 0.3 : n / Math.max(dt, 0.05);
        st.sent += n; off = end; it.offset = off;
        render();
      }
      const side = await sideBody(it);
      const r = await net(() => fetch(`/api/upload/${it.key}/finish`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pair: it.pair?.key || null, ...side }) }), it.name);
      if (r.status === 409) { const j = await r.json(); st.sent -= off - j.offset; off = j.offset; continue; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || j.error || r.statusText);
      it.res = j;
      return;
    }
  }

  /** the sidecars of a photo for the server, as far as wanted */
  async function sideBody(it) {
    const out = { sideMeta: st.sideMeta, sideDevelop: st.sideDev };
    try {
      if (it.xmpF && (st.sideMeta || st.sideDev)) out.xmp = await it.xmpF.file.text();
      if (it.aaeF && st.sideDev) {
        const b = new Uint8Array(await it.aaeF.file.arrayBuffer());
        let s = '';
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        out.aae = btoa(s);
      }
    } catch { /* unreadable: the photo goes without */ }
    return out;
  }

  function summary() {
    const run = st.run || [];
    const fresh = run.filter((it) => it.res && !it.res.duplicate && !it.done).length;
    const dup = run.filter((it) => it.res && (it.res.duplicate || it.done)).length;
    const err = run.filter((it) => it.error || it.skip).length;
    const pre = run.filter((it) => it.res?.preset).length;
    return [`${fresh} neu in Immich`, dup ? `${dup} schon vorhanden` : '', err ? `${err} nicht importiert` : '',
      pre ? `${pre} mit Voreinstellungen aus XMP/AAE` : ''].filter(Boolean).join(' · ');
  }

  // ------------------------------------------------------------------ dialog
  function pill() {
    let p = $('#up-pill');
    if (!p) {
      p = h('button', { id: 'up-pill', class: 'jobs up-pill hidden', title: 'Import anzeigen', onclick: open });
      $('#conn')?.before(p);
    }
    const on = st.phase === 'run' && !st.root?.isConnected;
    p.classList.toggle('hidden', !on);
    if (on) p.textContent = `⇪ Import ${st.total ? Math.floor((st.sent / st.total) * 100) : 0} %`;
  }

  function render() {
    pill();
    if (!st.root?.isConnected) return;
    const r = st.root;
    r.innerHTML = '';
    if (st.phase === 'pick') renderPick(r);
    else renderRun(r);
  }

  function renderPick(r) {
    const c = counts();
    const { order, pairs, side } = plan();
    const phone = matchMedia('(pointer: coarse)').matches;
    r.append(h('h3', {}, 'Fotos importieren'));
    const pickBtns = h('div', { class: 'up-pick' },
      h('button', { class: st.items.length ? '' : 'primary', id: 'up-files', onclick: () => input(false).click() }, st.items.length ? 'Weitere Dateien …' : 'Dateien wählen …'),
      canFolder() ? h('button', { id: 'up-folder', onclick: () => input(true).click() }, 'Ordner wählen …') : null);
    const drop = h('div', { class: 'up-drop' },
      phone
        ? h('div', { class: 'hint' }, 'Speicherkarte per USB-Kartenleser anstecken, dann „Dateien wählen“: links im Menü die Karte (z. B. „EOS_DIGITAL“) öffnen, in DCIM den Kameraordner, ein Foto lange drücken und im ⋮-Menü „Alle auswählen“.')
        : h('div', { class: 'hint' }, 'Dateien oder einen Ordner (z. B. DCIM der Speicherkarte) wählen oder hierher ziehen. Unterordner werden mitgenommen.'),
      pickBtns);
    r.append(drop);
    if (st.items.length) {
      const parts = [c.raw && `${c.raw} RAW`, c.img && `${c.img} JPEG/Bilder`, c.vid && `${c.vid} Videos`].filter(Boolean).join(', ');
      r.append(h('div', { class: 'up-sum', id: 'up-sum' }, h('b', {}, `${st.items.length} ${st.items.length === 1 ? 'Datei' : 'Dateien'}`), ` · ${fmtBytes(c.bytes)} · ${parts}`,
        side.xmp || side.aae ? ` · ${[side.xmp && `${side.xmp} XMP`, side.aae && `${side.aae} AAE`].filter(Boolean).join(', ')}` : '',
        h('button', { class: 'small link', onclick: () => { st.items = []; st.sides = []; st.notes = []; st.folderAlbums = {}; render(); } }, 'Leeren')));
      if (pairs) {
        const sel = h('select', { id: 'up-mode', onchange: () => { st.mode = sel.value; render(); } },
          h('option', { value: 'stack' }, 'Stapeln – JPEG oben, RAW als Original darunter'),
          h('option', { value: 'raw' }, 'Nur die RAW-Dateien importieren'),
          h('option', { value: 'both' }, 'Beide einzeln importieren'));
        sel.value = st.mode;
        r.append(h('label', { class: 'up-row' }, h('span', {}, `${pairs} × RAW+JPEG`), sel));
      }
      if (side.xmp || side.aae) {
        const cm = h('input', { type: 'checkbox', id: 'up-side-meta', checked: st.sideMeta, onchange: () => { st.sideMeta = cm.checked; } });
        const cd = h('input', { type: 'checkbox', id: 'up-side-dev', checked: st.sideDev, onchange: () => { st.sideDev = cd.checked; } });
        r.append(h('div', { class: 'up-side' },
          h('div', { class: 'small-text muted' }, `Begleitdateien: ${[side.xmp && `${side.xmp} XMP`, side.aae && `${side.aae} AAE (Apple Fotos)`].filter(Boolean).join(', ')}`),
          side.xmp ? h('label', { class: 'check' }, cm, h('span', {}, 'XMP-Metadaten übernehmen (Bewertung, Stichwörter, Beschreibung, Ort)')) : null,
          h('label', { class: 'check' }, cd, h('span', {}, 'Entwicklung als Voreinstellung übernehmen (Zuschnitt, Regler – gilt beim Öffnen im Editor)'))));
      }
      if (side.unused) r.append(h('div', { class: 'hint small-text' }, `${side.unused} XMP/AAE ohne passendes Foto ${side.unused === 1 ? 'bleibt' : 'bleiben'} unberücksichtigt.`));
      const known = ctx.albums?.() || [];
      const alBadge = h('span', { class: 'alb-badge', id: 'up-album-badge' });
      const al = h('input', { id: 'up-album', type: 'text', list: 'up-albums', placeholder: 'kein Album', value: st.album, maxlength: 200,
        oninput: () => { st.album = al.value; alUpd(); } });
      // an empty name here means: no album (nothing to warn about)
      const alUpd = () => { const v = al.value.trim(); setAlbumBadge(alBadge, albumState(v, known, !!v), al); };
      queueMicrotask(alUpd);
      const dl = h('datalist', { id: 'up-albums' }, ...known.map((a) => h('option', { value: a.name })));
      const fi = folderInfo();
      const folders = fi.leafs.length > 0;
      if (!folders && st.albumMode === 'folders') st.albumMode = 'one';
      if (folders) {
        const ms = h('select', { id: 'up-album-mode', onchange: () => { st.albumMode = ms.value; render(); } },
          h('option', { value: 'one' }, 'Ein Album für alle'),
          h('option', { value: 'folders' }, fi.leafs.length > 1 ? `Ein Album je Unterordner (${fi.leafs.length})` : 'Album aus dem Ordner'));
        ms.value = st.albumMode;
        r.append(h('label', { class: 'up-row' }, h('span', {}, 'Alben'), ms));
      }
      if (st.albumMode === 'folders' && folders) {
        const rows = fi.leafs.map((f) => {
          const c = st.folderAlbums[f.path] || (st.folderAlbums[f.path] = { on: true, name: f.path.split('/').pop() });
          const cb = h('input', { type: 'checkbox', checked: c.on });
          const nm = h('input', { type: 'text', value: c.name, list: 'up-albums', maxlength: 200, placeholder: 'Albumname', disabled: !c.on });
          const note = h('span', { class: 'alb-badge' });
          const row = h('div', { class: 'imp-falb' + (c.on ? '' : ' off'), 'data-path': f.path }, cb, h('div', { class: 'imp-falb-main' }, h('div', { class: 'alb-one' }, nm, note),
            h('div', { class: 'muted small-text', title: f.path }, `${f.path} · ${f.n} ${f.n === 1 ? 'Datei' : 'Dateien'}`)));
          const upd = () => {
            c.on = cb.checked; c.name = nm.value; nm.disabled = !c.on; row.classList.toggle('off', !c.on);
            setAlbumBadge(note, albumState(nm.value, known, c.on), nm);
            const sum = st.root?.querySelector('#up-alb-sum');
            if (sum) sum.textContent = albumSummary(fi.leafs.map((x) => albumState(st.folderAlbums[x.path]?.name, known, st.folderAlbums[x.path]?.on)));
            const go = st.root?.querySelector('#up-go');
            if (go) go.disabled = !plan().order.length || fi.leafs.some((x) => st.folderAlbums[x.path].on && !st.folderAlbums[x.path].name.trim());
          };
          cb.addEventListener('change', upd); nm.addEventListener('input', upd);
          queueMicrotask(upd);
          return row;
        });
        r.append(dl, h('div', { class: 'imp-falbs up-falbs' }, h('div', { class: 'alb-sum', id: 'up-alb-sum' }), h('div', { class: 'imp-falb-list' }, ...rows),
          fi.parents.length ? h('div', { class: 'hint small-text' }, `Kein Album für ${fi.parents.map((p) => p.path ? p.path : 'einzeln gewählte Dateien').join(', ')} (${fi.parents.some((p) => p.path) ? 'Ordner mit Unterordnern' : 'ohne Ordner'}).`) : null));
      } else r.append(h('label', { class: 'up-row' }, h('span', {}, 'Album'), h('span', { class: 'alb-one up-alb-one' }, al, alBadge), dl));
      r.append(h('div', { class: 'hint small-text' }, 'Ein neuer Name legt das Album an, ein vorhandener ergänzt es. Was schon in Immich ist, wird übersprungen; ein abgebrochener Import geht weiter, wenn du dieselben Dateien wieder wählst.'));
    }
    for (const n of st.notes) r.append(h('div', { class: 'hint small-text' }, n));
    r.append(h('div', { class: 'actions' },
      h('button', { onclick: () => modal(null) }, 'Schließen'),
      h('button', { class: 'primary', id: 'up-go', disabled: !order.length, onclick: start }, order.length ? `${order.length} importieren` : 'Importieren')));
  }

  function renderRun(r) {
    const run = st.run || [];
    const pct = st.total ? Math.min(100, (st.sent / st.total) * 100) : 0;
    const done = st.phase === 'done';
    r.append(h('h3', {}, done ? 'Import fertig' : 'Import läuft …'));
    r.append(h('div', { class: 'up-bar' }, h('i', { style: `width:${done ? 100 : pct.toFixed(1)}%` })));
    if (!done) {
      const it = run[st.cur];
      const left = st.rate > 0 ? (st.total - st.sent) / st.rate : 0;
      r.append(h('div', { class: 'up-now', id: 'up-now' },
        `Datei ${Math.max(1, st.cur + 1)} von ${run.length}`, it ? ` · ${it.name}` : '',
        h('br'), `${fmtBytes(st.sent)} von ${fmtBytes(st.total)}`, st.rate ? ` · ${fmtBytes(st.rate)}/s · noch ${fmtEta(left)}` : ''));
      if (st.already || st.resumed) r.append(h('div', { class: 'hint small-text' }, [st.already ? `${st.already} schon importiert – übersprungen` : '', st.resumed ? `${st.resumed} ${st.resumed === 1 ? 'wird' : 'werden'} fortgesetzt` : ''].filter(Boolean).join(' · ')));
      if (st.wait) r.append(h('div', { class: 'up-wait' }, st.wait));
      r.append(h('div', { class: 'hint small-text' }, 'Darkroom bitte geöffnet lassen – der Bildschirm bleibt an. Das Fenster kannst du schließen, der Import läuft oben weiter.'));
      r.append(h('div', { class: 'actions' },
        h('button', { id: 'up-bg', onclick: () => { modal(null); render(); } }, 'Im Hintergrund'),
        h('button', { id: 'up-stop', onclick: () => { st.stop = true; render(); } }, st.stop ? 'Wird angehalten …' : 'Anhalten')));
      return;
    }
    r.append(h('div', { class: 'up-sum', id: 'up-result' }, summary()));
    for (const a of st.albumRes || []) r.append(h('div', { class: 'hint up-albres' }, a.error ? `Album „${a.name}“: ${a.error}` : `Album „${a.name}“ ${a.created ? 'angelegt' : 'ergänzt'}`));
    const bad = run.filter((it) => it.error || it.skip || it.res?.trashed);
    if (bad.length) {
      r.append(h('ul', { class: 'up-errs' }, ...bad.slice(0, 50).map((it) => h('li', {}, h('b', {}, it.name), ': ',
        it.res?.trashed ? 'liegt in Immich im Papierkorb' : it.error || it.skip))));
    }
    const first = run.find((it) => it.res && !it.res.trashed);
    r.append(h('div', { class: 'actions' },
      h('button', { onclick: () => { st.phase = 'pick'; st.items = []; st.sides = []; st.notes = []; st.folderAlbums = {}; st.run = null; render(); } }, 'Weitere importieren'),
      st.albumRes?.length === 1 && st.albumRes[0].id ? h('button', { onclick: () => { modal(null); ctx.openAlbum?.(st.albumRes[0].id); } }, 'Album öffnen') : null,
      first ? h('button', { class: 'primary', id: 'up-edit', onclick: () => { modal(null); ctx.openEdit?.(first.res.top || first.res.id); } }, 'Bearbeiten') : null));
  }

  function open() {
    st.root = h('div', { class: 'up-dlg', id: 'up-dlg' });
    st.root.addEventListener('dragover', (e) => { e.preventDefault(); st.root.classList.add('drag'); });
    st.root.addEventListener('dragleave', (e) => { if (e.target === st.root) st.root.classList.remove('drag'); });
    st.root.addEventListener('drop', onDrop);
    modal([st.root], { size: 'wide' });
    render();
  }

  return { open, state: st };
}
