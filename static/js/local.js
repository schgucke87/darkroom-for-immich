// Local adjustments: masks (linear / radial gradient, brush) and spot removal.
// The maths of the brush raster mirrors app/engine.py (brush_layer); the
// shader evaluates masks and spots per pixel (see shader.js).

export const MASK_ADJ = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'saturation', 'clarity', 'dehaze', 'texture'];
export const MAX_MASKS = 8;
export const MAX_SPOTS = 32;
export const MAX_ERASE = 24;
const AI_MASK = { sky: 'Himmel', subject: 'Motiv' };
export const BRUSH_RES = 1024;

export function newMask(type, n) {
  return {
    id: Math.random().toString(36).slice(2, 10), name: `Maske ${n}`, type, on: true, invert: false, geo: null, strokes: [],
    range: { on: false, lo: 0, hi: 100, smooth: 20 }, adj: Object.fromEntries(MASK_ADJ.map((k) => [k, 0])),
  };
}

export function brushSize(W, H) {
  const L = Math.max(W, H);
  return [Math.max(1, Math.round((BRUSH_RES * W) / L)), Math.max(1, Math.round((BRUSH_RES * H) / L))];
}

function gaussKernel(sig) {
  const rad = Math.max(1, Math.ceil(3 * sig));
  const k = new Float32Array(2 * rad + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) { k[i + rad] = Math.exp((-i * i) / (2 * sig * sig)); sum += k[i + rad]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** one stroke -> soft layer in its bounding box: { x0, y0, w, h, data } */
export function strokeLayer(st, bw, bh, ax, ay) {
  const pts = st.pts || [];
  if (pts.length < 2) return null;
  const sx = bw / ax, sy = bh / ay;
  const P = [];
  for (let i = 0; i < pts.length; i += 2) P.push([pts[i] * sx - 0.5, pts[i + 1] * sy - 0.5]);
  const rpx = (st.r ?? 0.02) * sx, f = (st.feather ?? 50) / 100;
  const core = rpx * (1 - 0.5 * f), sig = Math.max(0.5, 0.35 * rpx * f);
  const pad = core + 3 * sig + 2;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of P) { minx = Math.min(minx, x); miny = Math.min(miny, y); maxx = Math.max(maxx, x); maxy = Math.max(maxy, y); }
  const x0 = Math.max(0, Math.floor(minx - pad)), y0 = Math.max(0, Math.floor(miny - pad));
  const x1 = Math.min(bw, Math.ceil(maxx + pad) + 1), y1 = Math.min(bh, Math.ceil(maxy + pad) + 1);
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x1 - x0, h = y1 - y0;
  const lay = new Float32Array(w * h);
  // hard stroke with a 1px soft edge: distance to the polyline
  for (let j = 0; j < h; j++) {
    const yy = y0 + j;
    for (let i = 0; i < w; i++) {
      const xx = x0 + i;
      let d = Infinity;
      if (P.length === 1) d = Math.hypot(xx - P[0][0], yy - P[0][1]);
      for (let s = 0; s < P.length - 1; s++) {
        const [ax0, ay0] = P[s], [ax1, ay1] = P[s + 1];
        const dx = ax1 - ax0, dy = ay1 - ay0, ll = dx * dx + dy * dy;
        const t = ll > 1e-12 ? Math.min(1, Math.max(0, ((xx - ax0) * dx + (yy - ay0) * dy) / ll)) : 0;
        const e = Math.hypot(xx - (ax0 + t * dx), yy - (ay0 + t * dy));
        if (e < d) d = e;
      }
      lay[j * w + i] = Math.min(1, Math.max(0, core - d + 0.5));
    }
  }
  // separable gaussian (zero outside the box, like cv2.BORDER_CONSTANT)
  const k = gaussKernel(sig), rad = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let a = 0;
    for (let q = -rad; q <= rad; q++) { const ii = i + q; if (ii >= 0 && ii < w) a += lay[j * w + ii] * k[q + rad]; }
    tmp[j * w + i] = a;
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let a = 0;
    for (let q = -rad; q <= rad; q++) { const jj = j + q; if (jj >= 0 && jj < h) a += tmp[jj * w + i] * k[q + rad]; }
    lay[j * w + i] = a;
  }
  return { x0, y0, w, h, data: lay };
}

/** accumulate a layer into add / erase buffers (in place) */
export function accumulate(acc, era, bw, layer, st) {
  if (!layer) return;
  const tgt = st.erase ? era : acc, flow = (st.flow ?? 100) / 100;
  for (let j = 0; j < layer.h; j++) for (let i = 0; i < layer.w; i++) {
    const o = (layer.y0 + j) * bw + layer.x0 + i, v = layer.data[j * layer.w + i];
    tgt[o] = tgt[o] + flow * v * (1 - tgt[o]);
  }
}

/** all strokes of a mask -> { acc, era } float buffers */
export function rasterStrokes(strokes, bw, bh, ax, ay) {
  const acc = new Float32Array(bw * bh), era = new Float32Array(bw * bh);
  for (const st of strokes || []) accumulate(acc, era, bw, strokeLayer(st, bw, bh, ax, ay), st);
  return { acc, era };
}

/** pack the brush values of up to 8 masks into two RGBA8 images */
export function packBrushes(rasters, bw, bh) {
  const a = new Uint8Array(bw * bh * 4).fill(128), b = new Uint8Array(bw * bh * 4).fill(128);
  rasters.forEach((r, mi) => {
    if (!r || mi >= 8) return;
    const tgt = mi < 4 ? a : b, ch = mi % 4;
    for (let p = 0; p < bw * bh; p++) {
      const e = Math.max(-1, Math.min(1, r.acc[p] - r.era[p]));
      tgt[p * 4 + ch] = Math.round((e + 1) * 127.5);
    }
  });
  return [a, b];
}

/** convenience for a whole recipe (used by the parity test) */
export function brushTextures(recipe, W, H) {
  const [bw, bh] = brushSize(W, H);
  const L = Math.max(W, H);
  const rasters = (recipe.masks || []).slice(0, MAX_MASKS).map((m) => ((m.strokes || []).length ? rasterStrokes(m.strokes, bw, bh, W / L, H / L) : null));
  const [a, b] = packBrushes(rasters, bw, bh);
  return { a, b, bw, bh };
}

// ====================================================================== UI
// ctx: { S, R, h, $, toast, draw, commit, refreshControls, slider, check, eventToOut,
//        outToSrc, srcToOut, displayGeo, stage, canvas, samplePx, setTool, viewRect }
export function initLocal(ctx) {
  const { S, h, $, toast } = ctx;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = $('#local-overlay');
  const el = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  S.maskSel = -1; S.maskShow = false;
  S.brush = { size: 0.04, feather: 60, flow: 80, erase: false, paint: false };
  // removing with the AI is the default tool (plain healing when its model is missing)
  S.spotOpts = { size: 0.015, feather: 50, opacity: 100, mode: 'erase' };
  S.spotSel = -1;
  S.eraseSize = 0.03;
  const aiOk = (k) => ctx.aiInfo?.()?.[k]?.available !== false;
  const aiWhy = (k) => ctx.aiInfo?.()?.[k]?.reason || '';

  // ---------------------------------------------------------------- coordinates
  const asp = () => { const L = Math.max(S.px.w, S.px.h); return [S.px.w / L, S.px.h / L]; };
  const fromEvent = (e) => {
    const [U, V] = ctx.eventToOut(e);
    const [u, v] = ctx.outToSrc([U, V], ctx.displayGeo(), S.px.w, S.px.h);
    const [ax, ay] = asp();
    return [u * ax, v * ay];
  };
  const toScreen = ([x, y]) => {
    const [ax, ay] = asp();
    const [U, V] = ctx.srcToOut([x / ax, y / ay], ctx.displayGeo(), S.px.w, S.px.h);
    const vr = ctx.viewRect(), sr = ctx.stage.getBoundingClientRect(), cr = ctx.canvas.getBoundingClientRect();
    return [cr.left - sr.left + ((U - vr[0]) / (vr[2] - vr[0])) * cr.width, cr.top - sr.top + ((V - vr[1]) / (vr[3] - vr[1])) * cr.height];
  };
  /** screen pixels per P unit near a point (for radii) */
  const scale = (p) => { const a = toScreen(p), b = toScreen([p[0] + 0.01, p[1]]); return Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.01; };
  const poly = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');

  // ---------------------------------------------------------------- brush rasters (cached per mask)
  const cache = new Map(); // mask id -> { key, r }
  let live = null; // { mi, st, hard, bbox, base }
  function sizes() { const [bw, bh] = brushSize(S.px.w, S.px.h); const [ax, ay] = asp(); return { bw, bh, ax, ay }; }
  function syncBrush(force) {
    if (!S.px || !S.recipe) return;
    const { bw, bh, ax, ay } = sizes();
    const masks = (S.recipe.masks || []).slice(0, MAX_MASKS);
    let changed = force || S.brushDims !== `${bw}x${bh}`;
    const rasters = masks.map((m, i) => {
      if (live && live.mi === i) { changed = true; return live.cur; }
      if (!(m.strokes || []).length) return null;
      const key = `${bw}x${bh}:` + JSON.stringify(m.strokes);
      const c = cache.get(m.id);
      if (c && c.key === key) return c.r;
      changed = true;
      const r = rasterStrokes(m.strokes, bw, bh, ax, ay);
      cache.set(m.id, { key, r });
      return r;
    });
    const sig = masks.map((m) => m.id + ':' + (m.strokes || []).length).join(',');
    if (sig !== S.brushSig) changed = true;
    if (!changed) return;
    S.brushSig = sig; S.brushDims = `${bw}x${bh}`;
    const [a, b] = packBrushes(rasters, bw, bh);
    ctx.R.setBrush(a, b, bw, bh);
  }

  // incremental stroke: hard layer kept for the whole raster, blur over its box
  function liveStart(mi, st) {
    const { bw, bh } = sizes();
    const m = S.recipe.masks[mi];
    const prev = rasterStrokes(m.strokes.slice(0, -1), bw, bh, ...Object.values(sizes()).slice(2));
    live = { mi, st, base: prev, cur: { acc: prev.acc.slice(), era: prev.era.slice() } };
    liveUpdate();
  }
  function liveUpdate() {
    if (!live) return;
    const { bw, bh, ax, ay } = sizes();
    const lay = strokeLayer(live.st, bw, bh, ax, ay);
    const cur = { acc: live.base.acc.slice(), era: live.base.era.slice() };
    accumulate(cur.acc, cur.era, bw, lay, live.st);
    live.cur = cur;
    syncBrush(true);
  }
  function liveEnd() {
    if (!live) return;
    const m = S.recipe.masks[live.mi];
    const { bw, bh } = sizes();
    cache.set(m.id, { key: `${bw}x${bh}:` + JSON.stringify(m.strokes), r: live.cur });
    live = null;
  }

  // ---------------------------------------------------------------- panels
  const masksBox = h('div', { class: 'masks' });
  const spotsBox = h('div', { class: 'spots' });
  let detailCtls = [];

  function selMask() { return S.recipe?.masks?.[S.maskSel] || null; }
  function addMask(type) {
    if (!S.recipe) return;
    S.recipe.masks = S.recipe.masks || [];
    if (S.recipe.masks.length >= MAX_MASKS) { toast(`Höchstens ${MAX_MASKS} Masken`, { error: true }); return; }
    const m = newMask(type, S.recipe.masks.length + 1);
    m.name = { linear: 'Linearer Verlauf', radial: 'Radialer Verlauf', brush: 'Pinsel', ...AI_MASK }[type] + ` ${S.recipe.masks.length + 1}`;
    if (type === 'brush') S.brush.paint = true;
    else S.brush.paint = false;
    S.recipe.masks.push(m);
    S.maskSel = S.recipe.masks.length - 1;
    ctx.commit(`Maske hinzugefügt: ${m.name}`);
    ctx.setTool('mask');
    renderMasks();
    if (AI_MASK[type]) { ctx.draw(); return; }
    toast(type === 'brush' ? 'Auf dem Foto malen' : type === 'linear' ? 'Auf dem Foto ziehen: Verlauf von voller zu keiner Wirkung' : 'Auf dem Foto ziehen: Mitte nach außen', { ms: 2500 });
  }
  function renderMasks() {
    masksBox.innerHTML = '';
    detailCtls.forEach((c) => c.dispose?.());
    detailCtls = [];
    if (!S.recipe) return;
    const masks = S.recipe.masks || [];
    masksBox.append(h('div', { class: 'btnrow wrap' },
      h('button', { class: 'small', onclick: () => addMask('linear') }, '+ Linear'),
      h('button', { class: 'small', onclick: () => addMask('radial') }, '+ Radial'),
      h('button', { class: 'small', onclick: () => addMask('brush') }, '+ Pinsel'),
      ...Object.entries(AI_MASK).map(([k, label]) => h('button', {
        class: 'small', 'data-ai': k, disabled: !aiOk(k), onclick: () => addMask(k),
        title: aiOk(k) ? (k === 'sky' ? 'Himmel automatisch erkennen (KI)' : 'Hauptmotiv automatisch erkennen (KI)') : aiWhy(k),
      }, `+ ${label}`))));
    if (!masks.length) {
      masksBox.append(h('div', { class: 'hint' }, 'Masken wirken nur auf einen Teil des Fotos – z. B. den Himmel abdunkeln oder ein Gesicht aufhellen.'));
      return;
    }
    const ul = h('ul', { class: 'list mask-list' });
    masks.forEach((m, i) => {
      const eye = h('button', { class: 'eye' + (m.on === false ? ' off' : ''), title: 'Ein/aus' }, m.on === false ? '○' : '●');
      eye.addEventListener('click', (e) => { e.stopPropagation(); m.on = m.on === false; ctx.commit(`${m.name}: ${m.on ? 'an' : 'aus'}`); renderMasks(); ctx.draw(); });
      const li = h('li', { class: i === S.maskSel ? 'current' : '' }, eye, h('span', { class: 'grow' }, m.name));
      const st = AI_MASK[m.type] && ctx.aiState?.(m.type);
      if (st === 'loading') li.append(h('span', { class: 'muted' }, 'wird erkannt…'));
      else if (st === 'error') li.append(h('span', { class: 'muted' }, 'Fehler'));
      li.addEventListener('click', () => { S.maskSel = i === S.maskSel ? -1 : i; S.brush.paint = m.type === 'brush'; ctx.setTool(S.maskSel >= 0 ? 'mask' : null); renderMasks(); });
      ul.append(li);
    });
    masksBox.append(ul);
    const m = selMask();
    if (!m) { masksBox.append(h('div', { class: 'hint' }, 'Maske antippen, um sie zu bearbeiten.')); return; }
    const i = S.maskSel;
    const path = (p) => `masks.${i}.${p}`;
    const ctlRow = (row) => { detailCtls.push(row.__ctl || {}); return row; };
    const sl = (p, label, min, max, step = 1, o = {}) => ctlRow(ctx.slider(path(p), label, min, max, step, { def: o.def ?? 0, signed: o.signed, local: true, track: o.track }));
    const ck = (p, label, after) => ctlRow(ctx.check(path(p), label, after, true));
    const brushBtn = (erase) => {
      const b = h('button', { class: 'small' + (S.brush.paint && S.brush.erase === erase ? ' active' : '') }, erase ? 'Radieren' : 'Malen');
      b.addEventListener('click', () => { S.brush.paint = !(S.brush.paint && S.brush.erase === erase); S.brush.erase = erase; ctx.setTool('mask'); renderMasks(); });
      return b;
    };
    const ui = (k, label, min, max, step) => {
      const r = h('input', { type: 'range', min, max, step, value: S.brush[k] });
      r.addEventListener('input', () => { S.brush[k] = +r.value; drawOverlay(); });
      return h('div', { class: 'slider' }, h('label', {}, label), r, h('span', { class: 'val' }));
    };
    masksBox.append(h('div', { class: 'mask-detail' },
      h('div', { class: 'row gap wrap' },
        ck('invert', 'Umkehren'),
        (() => { const c = h('input', { type: 'checkbox', checked: S.maskShow }); c.addEventListener('change', () => { S.maskShow = c.checked; ctx.draw(); }); return h('label', { class: 'check-row', title: 'O' }, c, h('span', {}, 'Überlagerung')); })(),
        h('span', { class: 'grow' }),
        h('button', { class: 'small', title: 'Maske löschen (Entf)', onclick: () => deleteMask(i) }, 'Löschen')),
      h('div', { class: 'sub' }, m.type === 'brush' ? 'Pinsel' : 'Mit Pinsel verfeinern', h('span', { class: 'row gap' }, brushBtn(false), brushBtn(true))),
      ui('size', 'Größe', 0.005, 0.25, 0.001),
      ui('feather', 'Weiche Kante', 0, 100, 1),
      ui('flow', 'Fluss', 5, 100, 1),
      m.type === 'radial' ? sl('geo.feather', 'Weiche Kante (Verlauf)', 0, 100, 1, { def: 50, signed: false }) : null,
      h('div', { class: 'sub' }, 'Luminanzbereich'),
      ck('range.on', 'Nur bestimmte Helligkeiten'),
      sl('range.lo', 'Untergrenze', 0, 100, 1, { def: 0, signed: false }),
      sl('range.hi', 'Obergrenze', 0, 100, 1, { def: 100, signed: false }),
      sl('range.smooth', 'Glättung', 1, 50, 1, { def: 20, signed: false }),
      h('div', { class: 'sub' }, 'Anpassungen', h('button', { class: 'small', onclick: () => { for (const k of MASK_ADJ) m.adj[k] = 0; ctx.refreshControls(); ctx.draw(); ctx.commit(`${m.name}: Regler zurückgesetzt`); } }, '↺')),
      sl('adj.temp', 'Temperatur', -100, 100, 1, { track: 'linear-gradient(90deg,#3d6fe0,#bbb,#e6b63a)' }),
      sl('adj.tint', 'Tönung', -100, 100, 1, { track: 'linear-gradient(90deg,#3fbf50,#bbb,#d64fb0)' }),
      sl('adj.exposure', 'Belichtung', -4, 4, 0.01),
      sl('adj.contrast', 'Kontrast', -100, 100),
      sl('adj.highlights', 'Lichter', -100, 100),
      sl('adj.shadows', 'Tiefen', -100, 100),
      sl('adj.whites', 'Weiß', -100, 100),
      sl('adj.blacks', 'Schwarz', -100, 100),
      sl('adj.texture', 'Struktur', -100, 100),
      sl('adj.clarity', 'Klarheit', -100, 100),
      sl('adj.dehaze', 'Dunst entf.', -100, 100),
      sl('adj.saturation', 'Sättigung', -100, 100)));
    ctx.refreshControls();
  }
  function deleteMask(i) {
    const m = S.recipe.masks[i];
    S.recipe.masks.splice(i, 1);
    S.maskSel = -1;
    ctx.commit(`Maske gelöscht: ${m.name}`);
    renderMasks(); ctx.draw(); drawOverlay();
  }

  function renderSpots() {
    spotsBox.innerHTML = '';
    if (!S.recipe) return;
    const o = S.spotOpts, n = (S.recipe.spots || []).length;
    if (o.mode === 'erase' && !aiOk('erase')) o.mode = 'heal';
    const mode = h('select', {}, h('option', { value: 'heal' }, 'Reparieren'), h('option', { value: 'clone' }, 'Kopieren (Stempel)'),
      h('option', { value: 'erase', disabled: !aiOk('erase'), title: aiWhy('erase') }, 'Entfernen (KI)'));
    mode.value = o.mode;
    const apply = () => {
      const sp = S.recipe.spots?.[S.spotSel];
      if (sp) { sp.r = o.size; sp.feather = o.feather; sp.opacity = o.opacity; sp.mode = o.mode; updateGain(sp); ctx.draw(); drawOverlay(); }
    };
    mode.addEventListener('change', () => {
      const was = o.mode;
      o.mode = mode.value;
      if (o.mode === 'erase') { S.spotSel = -1; renderSpots(); drawOverlay(); if (S.tool !== 'heal') ctx.setTool('heal'); return; }
      if (was === 'erase') { renderSpots(); drawOverlay(); return; }
      apply(); if (S.spotSel >= 0) ctx.commit('Reparieren: Modus');
    });
    const ui = (k, label, min, max, step) => {
      const r = h('input', { type: 'range', min, max, step, value: o[k] });
      r.addEventListener('input', () => { o[k] = +r.value; apply(); drawOverlay(); });
      r.addEventListener('change', () => { if (S.spotSel >= 0) ctx.commit('Reparieren: ' + label); });
      return h('div', { class: 'slider' }, h('label', {}, label), r, h('span', { class: 'val' }));
    };
    const tool = h('button', { class: 'small' + (S.tool === 'heal' ? ' active' : '') }, S.tool === 'heal' ? 'Werkzeug aktiv' : 'Werkzeug (Q)');
    tool.addEventListener('click', () => ctx.setTool(S.tool === 'heal' ? null : 'heal'));
    if (o.mode === 'erase') {
      const ops = S.recipe.erase || [];
      const r = h('input', { type: 'range', min: 0.005, max: 0.2, step: 0.001, value: S.eraseSize });
      r.addEventListener('input', () => { S.eraseSize = +r.value; drawOverlay(); });
      spotsBox.append(
        h('div', { class: 'row gap' }, tool, h('span', { class: 'grow' }), mode),
        h('div', { class: 'slider' }, h('label', {}, 'Pinselgröße'), r, h('span', { class: 'val' })),
        h('div', { class: 'row gap' }, h('span', { class: 'muted grow', id: 'erase-count' }, `${ops.length} ${ops.length === 1 ? 'Entfernung' : 'Entfernungen'}`),
          ops.length ? h('button', { class: 'small', onclick: () => { S.recipe.erase = ops.slice(0, -1); ctx.commit('Entfernen: letzte zurückgenommen'); renderSpots(); ctx.draw(); } }, 'Letzte zurücknehmen') : null,
          ops.length ? h('button', { class: 'small', onclick: () => { S.recipe.erase = []; ctx.commit('Entfernen: alle zurückgenommen'); renderSpots(); ctx.draw(); } }, 'Alle') : null),
        h('div', { class: 'hint' }, 'Über das störende Objekt malen (ganz bedecken, gern etwas großzügiger). Die KI füllt die Stelle passend zur Umgebung. Jede Entfernung baut auf den vorigen auf; das Original bleibt erhalten.'));
      return;
    }
    spotsBox.append(
      h('div', { class: 'row gap' }, tool, h('span', { class: 'grow' }), mode),
      ui('size', 'Größe', 0.003, 0.12, 0.001),
      ui('feather', 'Weiche Kante', 0, 100, 1),
      ui('opacity', 'Deckkraft', 10, 100, 1),
      h('div', { class: 'row gap' }, h('span', { class: 'muted grow' }, `${n} ${n === 1 ? 'Stelle' : 'Stellen'}`),
        S.spotSel >= 0 ? h('button', { class: 'small', onclick: () => deleteSpot(S.spotSel) }, 'Stelle löschen') : null,
        n ? h('button', { class: 'small', onclick: () => { S.recipe.spots = []; S.spotSel = -1; ctx.commit('Reparieren: alle entfernt'); renderSpots(); ctx.draw(); drawOverlay(); } }, 'Alle entfernen') : null),
      h('div', { class: 'hint' }, 'Auf einen Fleck tippen: Darkroom sucht automatisch eine passende Quelle. Kreise verschieben: Ziel oder Quelle ändern. Entf löscht die gewählte Stelle.'));
  }
  function deleteSpot(i) {
    S.recipe.spots.splice(i, 1); S.spotSel = -1;
    ctx.commit('Reparieren: Stelle gelöscht'); renderSpots(); ctx.draw(); drawOverlay();
  }

  // ---------------------------------------------------------------- spot helpers (proxy samples)
  function ringMean(cx, cy, r0, r1) {
    const [ax, ay] = asp(), acc = [0, 0, 0]; let n = 0;
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      for (const rr of [r0, (r0 + r1) / 2, r1]) {
        const c = ctx.samplePx((cx + Math.cos(a) * rr) / ax, (cy + Math.sin(a) * rr) / ay);
        if (c) { acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++; }
      }
    }
    return n ? acc.map((x) => x / n) : null;
  }
  function updateGain(sp) {
    if (sp.mode === 'clone') { sp.g = [1, 1, 1]; return; }
    const d = ringMean(sp.x, sp.y, sp.r, sp.r * 1.35), s = ringMean(sp.sx, sp.sy, sp.r, sp.r * 1.35);
    sp.g = d && s ? d.map((v, k) => Math.min(2, Math.max(0.5, (v + 1e-4) / (s[k] + 1e-4)))) : [1, 1, 1];
    sp.g = sp.g.map((x) => Math.round(x * 1000) / 1000);
  }
  function lumAt(x, y) { const [ax, ay] = asp(); const c = ctx.samplePx(x / ax, y / ay); return c ? Math.log2(Math.max(1e-5, 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2])) : null; }
  /** pick the source circle whose surroundings match the destination best */
  function findSource(x, y, r) {
    const [ax, ay] = asp();
    const ring = [];
    for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2; ring.push([Math.cos(a), Math.sin(a)]); }
    const dRing = ring.map(([c, s]) => lumAt(x + c * r * 1.25, y + s * r * 1.25));
    let best = null;
    for (const dist of [2.2, 2.8, 3.6]) for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, sx = x + Math.cos(a) * r * dist, sy = y + Math.sin(a) * r * dist;
      if (sx - r < 0 || sy - r < 0 || sx + r > ax || sy + r > ay) continue;
      let cost = 0, n = 0;
      ring.forEach(([c, s], q) => { const v = lumAt(sx + c * r * 1.25, sy + s * r * 1.25); if (v != null && dRing[q] != null) { cost += (v - dRing[q]) ** 2; n++; } });
      // the inside should be calm (no other blemish)
      const inner = [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].map(([c, s]) => lumAt(sx + c * r, sy + s * r)).filter((v) => v != null);
      const mean = inner.reduce((p, v) => p + v, 0) / Math.max(1, inner.length);
      cost = cost / Math.max(1, n) + inner.reduce((p, v) => p + (v - mean) ** 2, 0) / Math.max(1, inner.length) + dist * 0.002;
      if (!best || cost < best.cost) best = { cost, sx, sy };
    }
    return best ? [best.sx, best.sy] : [x + r * 2.5, y];
  }

  // ---------------------------------------------------------------- overlay
  /** painted removal strokes as screen paths: [{ d, w }] and their bounding box */
  function strokePaths(strokes) {
    const out = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const st of strokes) {
      const pts = [];
      for (let k = 0; k < st.pts.length; k += 2) pts.push(toScreen([st.pts[k], st.pts[k + 1]]));
      if (pts.length === 1) pts.push([pts[0][0] + 0.01, pts[0][1]]);
      const w = 2 * st.r * scale([st.pts[0], st.pts[1]]);
      for (const [x, y] of pts) { x0 = Math.min(x0, x - w / 2); y0 = Math.min(y0, y - w / 2); x1 = Math.max(x1, x + w / 2); y1 = Math.max(y1, y + w / 2); }
      out.push({ d: poly(pts), w });
    }
    return { paths: out, box: [x0, y0, x1, y1] };
  }
  // while painting: a soft, glowing selection with a light rim
  function drawSelection(strokes) {
    const { paths } = strokePaths(strokes);
    const g = el('g', { class: 'erase-sel' });
    for (const p of paths) g.append(el('path', { d: p.d, class: 'rim', 'stroke-width': p.w + 3 }));
    for (const p of paths) g.append(el('path', { d: p.d, class: 'fill', 'stroke-width': p.w }));
    svg.append(g);
  }
  // while the server computes: the lens blur's scan effect, only inside the painted area
  let busyTick = 0;
  function drawBusy(strokes) {
    const { paths, box } = strokePaths(strokes);
    if (!paths.length || !(box[2] > box[0])) return;
    const [x0, y0, x1, y1] = box, w = x1 - x0, hgt = y1 - y0;
    const id = 'erase-m';
    const defs = el('defs', {});
    const mask = el('mask', { id, maskUnits: 'userSpaceOnUse', x: x0 - 4, y: y0 - 4, width: w + 8, height: hgt + 8 });
    for (const p of paths) mask.append(el('path', { d: p.d, fill: 'none', stroke: '#fff', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': p.w }));
    const grad = el('linearGradient', { id: 'erase-sweep', x1: 0, y1: 0, x2: 0, y2: 1 });
    for (const [o, c, a] of [[0, '#78c8ff', 0], [0.7, '#78c8ff', 0.12], [0.98, '#96dcff', 0.5], [1, '#ffffff', 0.85]]) grad.append(el('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }));
    defs.append(mask, grad);
    svg.append(defs);
    const g = el('g', { mask: `url(#${id})`, class: 'erase-busy' });
    g.append(el('rect', { x: x0, y: y0, width: w, height: hgt, class: 'tint' }));
    const band = Math.max(24, hgt * 0.45);
    const sweep = el('rect', { x: x0, y: y0 - band, width: w, height: band, fill: 'url(#erase-sweep)' });
    // timed against the document: the phase stays the same when the overlay is redrawn
    sweep.append(el('animateTransform', { attributeName: 'transform', type: 'translate', from: '0 0', to: `0 ${hgt + band}`, dur: '1.8s', begin: '0s', repeatCount: 'indefinite' }));
    g.append(sweep);
    for (const p of paths) svg.append(el('path', { d: p.d, class: 'erase-edge', 'stroke-width': p.w + 2.5 })); // a thin light rim
    svg.append(g);
    const sec = Math.floor((performance.now() - (ctx.eraseT0?.() || performance.now())) / 1000);
    const label = `Wird entfernt …${sec >= 2 ? ` ${sec} s` : ''}`;
    const cx = (x0 + x1) / 2, cy = Math.min(y1 + 22, (svg.clientHeight || 1e4) - 18);
    const lw = 128 + (sec >= 2 ? 30 : 0);
    const lg = el('g', { class: 'erase-label' });
    lg.append(el('rect', { x: cx - lw / 2, y: cy - 14, width: lw, height: 28, rx: 14 }));
    const sp = el('circle', { cx: cx - lw / 2 + 17, cy, r: 6, class: 'spin' });
    sp.append(el('animateTransform', { attributeName: 'transform', type: 'rotate', from: `0 ${cx - lw / 2 + 17} ${cy}`, to: `360 ${cx - lw / 2 + 17} ${cy}`, dur: '0.9s', begin: '0s', repeatCount: 'indefinite' }));
    lg.append(sp);
    const tx = el('text', { x: cx - lw / 2 + 30, y: cy + 4.5 });
    tx.textContent = label;
    lg.append(tx);
    svg.append(lg);
    clearTimeout(busyTick);
    busyTick = setTimeout(() => { if (ctx.eraseBusy?.()) drawOverlay(); }, 1000);
  }

  function drawOverlay() {
    svg.innerHTML = '';
    const pending = ctx.erasePending?.() || [];
    const tool = S.px && S.recipe && (S.tool === 'mask' || S.tool === 'heal');
    const on = tool || (S.px && pending.length && !S.before);
    svg.classList.toggle('hidden', !on);
    svg.classList.toggle('passive', !tool); // only the progress effect: no tool, the photo stays pannable
    if (!on) return;
    if (pending.length && !S.before) drawBusy(pending.flatMap((o) => o.strokes || []));
    if (!tool) return;
    if (S.tool === 'heal' && S.spotOpts.mode === 'erase') {
      if (eraseLive) drawSelection([eraseLive]);
      const cur = S.cursor;
      if (cur && !eraseLive) svg.append(el('circle', { cx: cur[0], cy: cur[1], r: S.eraseSize * scale(cur[2]), class: 'brush erase' }));
      return;
    }
    if (S.tool === 'heal') {
      (S.recipe.spots || []).forEach((sp, i) => {
        const sel = i === S.spotSel;
        const d = toScreen([sp.x, sp.y]), s = toScreen([sp.sx, sp.sy]), rr = sp.r * scale([sp.x, sp.y]);
        if (sel) {
          svg.append(el('line', { x1: d[0], y1: d[1], x2: s[0], y2: s[1], class: 'lk' }));
          svg.append(el('circle', { cx: s[0], cy: s[1], r: rr, class: 'src', 'data-spot': i, 'data-part': 'src' }));
        }
        svg.append(el('circle', { cx: d[0], cy: d[1], r: rr, class: 'dst' + (sel ? ' sel' : ''), 'data-spot': i, 'data-part': 'dst' }));
      });
      return;
    }
    const m = selMask();
    if (!m) return;
    if (m.type === 'linear' && m.geo) {
      const g = m.geo, A = [g.ax, g.ay], B = [g.bx, g.by];
      const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy) || 1e-6;
      const nx = -dy / len, ny = dx / len;
      const lineAt = (C, cls) => {
        const pts = [];
        for (let t = -1.5; t <= 1.5; t += 0.1) pts.push(toScreen([C[0] + nx * t, C[1] + ny * t]));
        svg.append(el('path', { d: poly(pts), class: cls }));
      };
      lineAt(A, 'gl'); lineAt([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], 'gl mid'); lineAt(B, 'gl');
      const [a, b] = [toScreen(A), toScreen(B)], c = toScreen([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]);
      svg.append(el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'lk' }));
      for (const [p, part] of [[a, 'a'], [b, 'b'], [c, 'mid']]) svg.append(el('circle', { cx: p[0], cy: p[1], r: part === 'mid' ? 7 : 6, class: 'hd', 'data-part': part }));
    } else if (m.type === 'radial' && m.geo) {
      const g = m.geo, an = ((g.angle || 0) * Math.PI) / 180, c = Math.cos(an), s = Math.sin(an);
      const ell = (k) => { const pts = []; for (let t = 0; t <= 64; t++) { const a = (t / 64) * Math.PI * 2, x = Math.cos(a) * g.rx * k, y = Math.sin(a) * g.ry * k; pts.push(toScreen([g.cx + c * x - s * y, g.cy + s * x + c * y])); } return poly(pts); };
      svg.append(el('path', { d: ell(1), class: 'gl' }));
      svg.append(el('path', { d: ell(Math.max(0.02, 1 - (g.feather ?? 50) / 100)), class: 'gl mid' }));
      const at = (x, y) => toScreen([g.cx + c * x - s * y, g.cy + s * x + c * y]);
      svg.append(el('circle', { cx: at(0, 0)[0], cy: at(0, 0)[1], r: 7, class: 'hd', 'data-part': 'c' }));
      for (const [p, part] of [[at(g.rx, 0), 'rx'], [at(-g.rx, 0), 'rx-'], [at(0, g.ry), 'ry'], [at(0, -g.ry), 'ry-']]) svg.append(el('circle', { cx: p[0], cy: p[1], r: 6, class: 'hd', 'data-part': part }));
      const rot = at(0, -g.ry * 1.25);
      svg.append(el('circle', { cx: rot[0], cy: rot[1], r: 5, class: 'hd rot', 'data-part': 'rot' }));
    }
    if (S.brush.paint || m.type === 'brush') {
      const cur = S.cursor;
      if (cur) svg.append(el('circle', { cx: cur[0], cy: cur[1], r: S.brush.size * scale(cur[2]), class: 'brush' + (S.brush.erase ? ' erase' : '') }));
    }
  }

  // ---------------------------------------------------------------- pointer
  let drag = null, eraseLive = null;
  svg.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (!S.px || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (drag) return; // second finger: ignore
    const P = fromEvent(e);
    const part = e.target.dataset?.part;
    try { svg.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (S.tool === 'heal' && S.spotOpts.mode === 'erase' && !aiOk('erase')) { S.spotOpts.mode = 'heal'; renderSpots(); }
    if (S.tool === 'heal' && S.spotOpts.mode === 'erase') {
      if ((S.recipe.erase || []).length >= MAX_ERASE) { toast(`Höchstens ${MAX_ERASE} Entfernungen`, { error: true }); return; }
      eraseLive = { pts: [+P[0].toFixed(5), +P[1].toFixed(5)], r: +S.eraseSize.toFixed(4) };
      drag = { kind: 'erase', id: e.pointerId, last: P };
      drawOverlay();
      return;
    }
    if (S.tool === 'heal') {
      const sp = S.recipe.spots || (S.recipe.spots = []);
      if (part) {
        S.spotSel = +e.target.dataset.spot;
        const s = sp[S.spotSel];
        Object.assign(S.spotOpts, { size: s.r, feather: s.feather, opacity: s.opacity, mode: s.mode });
        drag = { kind: 'spot', part, id: e.pointerId, start: P, orig: { ...s } };
        renderSpots(); drawOverlay();
        return;
      }
      if (sp.length >= MAX_SPOTS) { toast(`Höchstens ${MAX_SPOTS} Stellen`, { error: true }); return; }
      const o = S.spotOpts;
      const [sx, sy] = findSource(P[0], P[1], o.size);
      const s = { x: P[0], y: P[1], sx, sy, r: o.size, feather: o.feather, opacity: o.opacity, mode: o.mode };
      updateGain(s);
      sp.push(s); S.spotSel = sp.length - 1;
      ctx.commit('Reparieren: Stelle'); renderSpots(); ctx.draw(); drawOverlay();
      return;
    }
    const m = selMask();
    if (!m) return;
    const paint = S.brush.paint || m.type === 'brush';
    if (paint && !part) {
      const st = { erase: S.brush.erase || e.altKey, r: S.brush.size, feather: S.brush.feather, flow: S.brush.flow, pts: [P[0], P[1], P[0] + 1e-4, P[1]] };
      m.strokes = m.strokes || [];
      m.strokes.push(st);
      drag = { kind: 'paint', id: e.pointerId, st, last: P };
      liveStart(S.maskSel, st);
      ctx.draw();
      return;
    }
    drag = { kind: 'geo', part: part || 'new', id: e.pointerId, start: P, orig: m.geo ? { ...m.geo } : null, moved: false };
  });
  svg.addEventListener('pointermove', (e) => {
    const erasing = S.tool === 'heal' && S.spotOpts.mode === 'erase';
    if (S.px && (S.tool === 'mask' || erasing)) { const P = fromEvent(e); const sr = ctx.stage.getBoundingClientRect(); S.cursor = [e.clientX - sr.left, e.clientY - sr.top, P]; }
    if (!drag || e.pointerId !== drag.id) { if (S.tool === 'mask' || erasing) drawOverlay(); return; }
    const P = fromEvent(e);
    if (drag.kind === 'erase') {
      if (Math.hypot(P[0] - drag.last[0], P[1] - drag.last[1]) >= eraseLive.r * 0.25 && eraseLive.pts.length < 8000) {
        eraseLive.pts.push(+P[0].toFixed(5), +P[1].toFixed(5));
        drag.last = P;
      }
      drawOverlay();
      return;
    }
    if (drag.kind === 'spot') {
      const s = S.recipe.spots[S.spotSel], dx = P[0] - drag.start[0], dy = P[1] - drag.start[1];
      if (drag.part === 'src') { s.sx = drag.orig.sx + dx; s.sy = drag.orig.sy + dy; }
      else { s.x = drag.orig.x + dx; s.y = drag.orig.y + dy; }
      drag.moved = true;
      updateGain(s); ctx.draw(); drawOverlay();
      return;
    }
    if (drag.kind === 'paint') {
      const d = Math.hypot(P[0] - drag.last[0], P[1] - drag.last[1]);
      if (d < S.brush.size * 0.25) { drawOverlay(); return; }
      if (drag.st.pts.length === 4 && drag.st.pts[2] - drag.st.pts[0] < 2e-4) drag.st.pts.length = 2;
      drag.st.pts.push(+P[0].toFixed(5), +P[1].toFixed(5));
      drag.last = P;
      if (!drag.pending) { drag.pending = true; requestAnimationFrame(() => { if (drag) drag.pending = false; liveUpdate(); ctx.draw(); drawOverlay(); }); }
      return;
    }
    const m = selMask();
    const dx = P[0] - drag.start[0], dy = P[1] - drag.start[1];
    if (!drag.moved && Math.hypot(dx, dy) * scale(P) < 4) return;
    drag.moved = true;
    const o = drag.orig;
    if (m.type === 'linear') {
      if (drag.part === 'new' || !o) m.geo = { ax: drag.start[0], ay: drag.start[1], bx: P[0], by: P[1] };
      else if (drag.part === 'a') m.geo = { ...o, ax: o.ax + dx, ay: o.ay + dy };
      else if (drag.part === 'b') m.geo = { ...o, bx: o.bx + dx, by: o.by + dy };
      else m.geo = { ax: o.ax + dx, ay: o.ay + dy, bx: o.bx + dx, by: o.by + dy };
    } else if (m.type === 'radial') {
      if (drag.part === 'new' || !o) {
        m.geo = { cx: drag.start[0], cy: drag.start[1], rx: Math.max(0.005, Math.abs(dx) || 0.005), ry: Math.max(0.005, Math.abs(dy) || 0.005), angle: 0, feather: o?.feather ?? 50 };
        if (e.shiftKey) m.geo.ry = m.geo.rx;
      } else if (drag.part === 'c') m.geo = { ...o, cx: o.cx + dx, cy: o.cy + dy };
      else if (drag.part === 'rot') {
        m.geo = { ...o, angle: +((Math.atan2(P[1] - o.cy, P[0] - o.cx) * 180) / Math.PI + 90).toFixed(1) };
      } else {
        const an = ((o.angle || 0) * Math.PI) / 180, qx = Math.cos(an) * (P[0] - o.cx) + Math.sin(an) * (P[1] - o.cy), qy = -Math.sin(an) * (P[0] - o.cx) + Math.cos(an) * (P[1] - o.cy);
        if (drag.part.startsWith('rx')) m.geo = { ...o, rx: Math.max(0.005, Math.abs(qx)) };
        else m.geo = { ...o, ry: Math.max(0.005, Math.abs(qy)) };
      }
    }
    ctx.draw(); drawOverlay();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    if (d.kind === 'erase') {
      const st = eraseLive; eraseLive = null;
      if (e.type === 'pointercancel' || !st) { drawOverlay(); return; }
      S.recipe.erase = [...(S.recipe.erase || []), { id: Math.random().toString(36).slice(2, 10), strokes: [st] }];
      ctx.commit('Entfernen'); renderSpots(); ctx.draw(); drawOverlay();
      return;
    }
    if (d.kind === 'paint') { liveEnd(); ctx.commit('Maske: Pinsel'); return; }
    if (d.kind === 'spot') { if (d.moved) ctx.commit('Reparieren: verschoben'); return; }
    if (d.moved) ctx.commit(`Maske: ${selMask()?.name || ''}`);
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('pointerleave', () => { S.cursor = null; if (S.tool === 'mask' || S.tool === 'heal') drawOverlay(); });

  function key(e) {
    if (S.tool === 'heal' && (e.key === 'Delete' || e.key === 'Backspace') && S.spotSel >= 0) { deleteSpot(S.spotSel); return true; }
    if (S.tool === 'mask' && (e.key === 'Delete' || e.key === 'Backspace') && S.maskSel >= 0) { deleteMask(S.maskSel); return true; }
    if ((e.key === 'o' || e.key === 'O') && S.tool === 'mask') { S.maskShow = !S.maskShow; renderMasks(); ctx.draw(); return true; }
    if ((e.key === '[' || e.key === ']') && (S.tool === 'mask' || S.tool === 'heal')) {
      const f = e.key === ']' ? 1.2 : 1 / 1.2;
      if (S.tool === 'mask') S.brush.size = Math.min(0.25, Math.max(0.005, S.brush.size * f));
      else if (S.spotOpts.mode === 'erase') { S.eraseSize = Math.min(0.2, Math.max(0.005, S.eraseSize * f)); renderSpots(); } else { S.spotOpts.size = Math.min(0.12, Math.max(0.003, S.spotOpts.size * f)); renderSpots(); }
      drawOverlay(); return true;
    }
    return false;
  }

  return {
    masksBox, spotsBox, renderMasks, renderSpots, drawOverlay, syncBrush, key,
    reset() { S.maskSel = -1; S.spotSel = -1; cache.clear(); S.brushSig = null; live = null; drag = null; },
    showMask() { return S.tool === 'mask' && (S.maskShow || S.maskReveal) && S.maskSel >= 0 ? S.maskSel : -1; },
  };
}
