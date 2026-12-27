// Printing: paper, layout, preview; the server makes finished pages (300 dpi), which go to the
// system's print dialog (also on Android and iOS) or are saved / shared as PDF.
let C = null;
export function initPrint(ctx) { C = ctx; }

const PAPERS = [['a4', 'A4 (21 × 29,7 cm)', 210, 297], ['a3', 'A3 (29,7 × 42 cm)', 297, 420], ['a5', 'A5 (14,8 × 21 cm)', 148, 210], ['a6', 'A6 / Postkarte (10,5 × 14,8 cm)', 105, 148],
  ['10x15', 'Fotopapier 10 × 15 cm', 100, 150], ['selphy', 'Canon SELPHY Postkarte (10 × 14,8 cm)', 100, 148], ['13x18', 'Fotopapier 13 × 18 cm', 130, 180], ['20x30', 'Fotopapier 20 × 30 cm', 200, 300], ['letter', 'Letter (8,5 × 11 Zoll)', 215.9, 279.4]];
// n: photos per page (columns x rows upright); size: fixed photo size in mm
const LAYOUTS = [['1', '1 Foto pro Seite', { grid: [1, 1] }], ['2', '2 Fotos pro Seite', { grid: [1, 2] }], ['4', '4 Fotos pro Seite', { grid: [2, 2] }], ['6', '6 Fotos pro Seite', { grid: [2, 3] }],
  ['9', '9 Fotos pro Seite', { grid: [3, 3] }], ['20', 'Kontaktabzug (20 pro Seite)', { grid: [4, 5] }],
  ['s9x13', 'Feste Größe 9 × 13 cm', { size: [90, 130] }], ['s10x15', 'Feste Größe 10 × 15 cm', { size: [100, 150] }], ['s13x18', 'Feste Größe 13 × 18 cm', { size: [130, 180] }], ['s35x45', 'Passbild 3,5 × 4,5 cm', { size: [35, 45] }]];
const DEF = { paper: 'a4', land: false, layout: '1', margin: 5, fill: false, rotate: true, caption: '', marks: true, copies: 1, drafts: false };
const KEY = 'darkroom-print';
const stored = () => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}'), copies: 1 }; } catch { return { ...DEF }; } };
const MAX_PAGES = 100;
const RANDLOS = ' Für randlose Drucke muss auch der Druckertreiber auf „Randlos“ stehen (Druckeinstellungen des Systems).';

/** where the photos go on a page, in mm: { paper: [w, h], cells: [[x, y, w, h]] } (no cells: does not fit) */
export function layoutOf(o) {
  const p = PAPERS.find((x) => x[0] === o.paper) || PAPERS[0], l = (LAYOUTS.find((x) => x[0] === o.layout) || LAYOUTS[0])[2];
  const [W, H] = o.land ? [p[3], p[2]] : [p[2], p[3]], m = +o.margin, cells = [];
  if (l.grid) {
    const [c, r] = o.land ? [l.grid[1], l.grid[0]] : l.grid, gap = c * r === 1 ? 0 : c * r > 9 ? 4 : 5;
    const w = (W - 2 * m - (c - 1) * gap) / c, h = (H - 2 * m - (r - 1) * gap) / r;
    for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) cells.push([m + x * (w + gap), m + y * (h + gap), w, h]);
  } else {
    // as many as fit, upright or lying; closer together / nearer to the edge if that makes one fit
    let best = null;
    for (const [w, h] of [l.size, [l.size[1], l.size[0]]]) for (const [mm, gap] of [[m, 4], [m, 0], [0, 0]]) {
      const c = Math.floor((W - 2 * mm + gap + .01) / (w + gap)), r = Math.floor((H - 2 * mm + gap + .01) / (h + gap));
      if (c * r > 0 && (!best || (c * r > best.c * best.r && best.mm === mm && best.gap === gap))) best = { w, h, c, r, gap, mm };
    }
    if (best) {
      const { w, h, c, r, gap } = best, x0 = (W - c * w - (c - 1) * gap) / 2, y0 = (H - r * h - (r - 1) * gap) / 2;
      for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) cells.push([Math.max(0, x0 + x * (w + gap)), Math.max(0, y0 + y * (h + gap)), w, h]);
    }
  }
  return { paper: [W, H], cells, fixed: !!l.size };
}

/** @page size of the finished pages and the system's dialog; the pages stay until the next print
    (Android reads them only after print() has returned) */
export async function printPages(urls, [w, h], { full = false } = {}) {
  let root = document.querySelector('#print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.append(root); }
  root.replaceChildren();
  const css = document.createElement('style');
  css.textContent = `@page { size: ${w}mm ${h}mm; margin: 0 }`;
  root.append(css);
  const imgs = urls.map((u) => { const i = new Image(); i.src = u; i.alt = ''; const d = document.createElement('div'); d.append(i); root.append(d); return i; });
  // borderless: a slightly different paper in the system's dialog is filled, not given white strips
  root.className = full ? `full ${w > h ? 'land' : 'port'}` : '';
  await Promise.all(imgs.map((i) => (i.complete && i.naturalWidth ? null : new Promise((ok, bad) => { i.onload = ok; i.onerror = () => bad(new Error('Seite konnte nicht geladen werden')); }))));
  document.body.classList.add('printing');
  window.print();
}
export function printCleanup() {
  document.body.classList.remove('printing');
  document.querySelector('#print-root')?.remove();
}

/** ids: photos; current: the photo in the editor as it is now; snapshot: canvas of it for the preview */
export function printDialog(ids, { current = false, snapshot = null } = {}) {
  const { h } = C;
  const o = stored();
  printCleanup();
  const select = (list, v) => { const s = h('select', {}, ...list.map(([k, t]) => h('option', { value: k }, t))); s.value = String(v); if (s.selectedIndex < 0) s.selectedIndex = 0; return s; };
  const paper = select(PAPERS, o.paper), lay = select(LAYOUTS, o.layout), ori = select([['0', 'Hochformat'], ['1', 'Querformat']], o.land ? 1 : 0);
  const margin = select([['0', 'Randlos'], ['3', '3 mm'], ['5', '5 mm'], ['10', '10 mm'], ['15', '15 mm'], ['20', '20 mm']], o.margin);
  const mode = select([['0', 'Ganzes Foto zeigen'], ['1', 'Fläche füllen (beschneidet)']], o.fill ? 1 : 0);
  const cap = select([['', 'Keine'], ['name', 'Dateiname'], ['date', 'Aufnahmedatum'], ['text', 'Beschreibung']], o.caption);
  const copies = h('input', { type: 'number', min: 1, max: 50, value: 1, class: 'num-in' });
  const rot = h('input', { type: 'checkbox', checked: o.rotate }), marks = h('input', { type: 'checkbox', checked: o.marks }), dr = h('input', { type: 'checkbox', checked: o.drafts });
  paper.id = 'pr-paper'; lay.id = 'pr-layout'; ori.id = 'pr-ori'; margin.id = 'pr-margin'; mode.id = 'pr-mode'; cap.id = 'pr-caption'; copies.id = 'pr-copies';
  const marksRow = h('label', { class: 'check' }, marks, h('span', {}, 'Schnittmarken'));
  const cv = h('canvas', { class: 'pr-page', id: 'pr-page' }), pageLbl = h('span', { class: 'muted' });
  const prev = h('button', { class: 'small', 'aria-label': 'Vorherige Seite' }, '‹'), next = h('button', { class: 'small', 'aria-label': 'Nächste Seite' }, '›');
  const nav = h('div', { class: 'pr-nav' }, prev, pageLbl, next);
  const status = h('div', { class: 'hint', id: 'pr-status' });
  const prog = h('div', { class: 'progress hidden' }, h('div', { class: 'bar' }));
  const go = h('button', { class: 'primary', id: 'pr-go' }, 'Drucken'), close = h('button', {}, 'Abbrechen');
  const pdfBtn = h('button', { id: 'pr-pdf' }, 'Als PDF'), share = h('button', { id: 'pr-share', class: 'hidden' }, 'Teilen …');
  const canShare = (() => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] }); } catch { return false; } })();
  if (canShare) share.classList.remove('hidden');
  let page = 0, job = null, jobKey = '', busy = false, open = true, pdfFile = null;
  const imgs = new Map();
  const pic = (id) => {
    if (snapshot && current) return snapshot;
    let i = imgs.get(id);
    if (!i) { i = new Image(); i.src = C.thumb(id); i.onload = () => open && draw(); i.onerror = () => { i.onerror = null; i.src = `/api/thumb/${id}`; }; imgs.set(id, i); }
    return i.complete && i.naturalWidth ? i : null;
  };
  const read = () => {
    Object.assign(o, { paper: paper.value, land: ori.value === '1', layout: lay.value, margin: +margin.value, fill: mode.value === '1', rotate: rot.checked, caption: cap.value, marks: marks.checked, drafts: dr.checked,
      copies: Math.max(1, Math.min(50, Math.round(+copies.value) || 1)) });
    return layoutOf(o);
  };
  const borderless = () => o.margin === 0 && o.fill && !layoutOf(o).fixed;
  const pageCount = (L) => (L.cells.length ? Math.ceil((ids.length * o.copies) / L.cells.length) : 0);
  function draw() {
    const L = read(), n = pageCount(L), [W, H] = L.paper, side = document.body.classList.contains('mobile') ? 220 : 300, k = Math.min(side / W, side / H), dpr = Math.min(2, window.devicePixelRatio || 1);
    page = Math.max(0, Math.min(page, n - 1));
    cv.width = Math.round(W * k * dpr); cv.height = Math.round(H * k * dpr);
    cv.style.width = `${Math.round(W * k)}px`;
    const x = cv.getContext('2d');
    x.scale(k * dpr, k * dpr);
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    L.cells.forEach((c, i) => {
      const id = ids[Math.floor((page * L.cells.length + i) / o.copies)];
      if (!id) return;
      let [cx, cy, w, ht] = c;
      const im = pic(id);
      if (!im) { x.fillStyle = '#e4e7ec'; x.fillRect(cx, cy, w, ht); return; }
      const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
      x.save();
      if (o.rotate && iw !== ih && w !== ht && (iw > ih) !== (w > ht)) { x.translate(cx, cy + ht); x.rotate(-Math.PI / 2); [cx, cy, w, ht] = [0, 0, ht, w]; }
      const ch = o.caption ? Math.min(5, ht / 6) : 0, bh = ht - ch, s = (o.fill ? Math.max : Math.min)(w / iw, bh / ih), dw = Math.min(w, iw * s), dh = Math.min(bh, ih * s);
      const y = cy + (bh - dh) / 2;
      x.drawImage(im, (iw - dw / s) / 2, (ih - dh / s) / 2, dw / s, dh / s, cx + (w - dw) / 2, y, dw, dh);
      if (ch) { x.fillStyle = '#9aa1ac'; x.fillRect(cx + w * .3, y + dh + ch * .45, w * .4, ch * .22); }
      x.restore();
      if (L.fixed && o.marks) { x.strokeStyle = '#b8bec8'; x.lineWidth = .3; x.strokeRect(...c); }
    });
    marksRow.classList.toggle('hidden', !L.fixed);
    nav.classList.toggle('hidden', n < 2);
    pageLbl.textContent = `Seite ${page + 1} von ${n}`;
    prev.disabled = page <= 0; next.disabled = page >= n - 1;
    const bad = !L.cells.length ? 'Diese Fotogröße passt nicht auf das Papier.' : n > MAX_PAGES ? `Das sind ${n} Seiten – höchstens ${MAX_PAGES} auf einmal.` : '';
    if (!busy) {
      go.disabled = pdfBtn.disabled = share.disabled = !!bad;
      status.textContent = bad || (jobKey && jobKey === key(L) ? readyText() : `${n} ${n === 1 ? 'Seite' : 'Seiten'} mit 300 dpi. Im Druckdialog dasselbe Papier wählen.${o.margin === 0 ? RANDLOS : ''}`);
    }
    return L;
  }
  const spec = (L) => ({ ids, paper: L.paper, cells: L.cells, fill: o.fill, rotate: o.rotate, marks: L.fixed && o.marks, caption: o.caption, copies: o.copies, drafts: current || o.drafts, current });
  const key = (L) => JSON.stringify(spec(L));
  const readyText = () => {
    const bad = job.errors.length;
    return `Fertig: ${job.pages} ${job.pages === 1 ? 'Seite' : 'Seiten'}${bad ? ` · ${bad} ${bad === 1 ? 'Foto' : 'Fotos'} nicht möglich` : ''}. Im Druckdialog dasselbe Papier wählen, ohne Ränder.${o.margin === 0 ? RANDLOS : ''}`;
  };
  /** the finished pages of the present settings (made once, then for print, PDF and sharing) */
  async function prepare() {
    const L = draw();
    if (job && jobKey === key(L)) return true;
    pdfFile = null; jobKey = ''; busy = true;
    const { copies: _, ...keep } = o;
    localStorage.setItem(KEY, JSON.stringify(keep));
    const all = [paper, lay, ori, margin, mode, cap, copies, rot, marks, dr, go, pdfBtn, share];
    all.forEach((e) => { e.disabled = true; });
    prog.classList.remove('hidden');
    prog.firstChild.style.width = '0';
    try {
      if (current) await C.saveDraft?.();
      const want = key(L);
      job = await C.api('/api/print', { method: 'POST', json: spec(L) });
      while (open && (job.state === 'queued' || job.state === 'running')) {
        prog.firstChild.style.width = `${Math.round((job.done / Math.max(1, job.total)) * 100)}%`;
        status.textContent = job.done < job.total ? `Foto ${job.done + 1} von ${job.total} wird entwickelt …` : 'Seiten werden zusammengestellt …';
        await new Promise((r) => setTimeout(r, 500));
        job = await C.api(`/api/download/${job.id}`);
      }
      if (!open) return false;
      if (job.state !== 'done') throw new Error(job.errors.map((e) => e.error).join('; ') || 'Seiten konnten nicht erstellt werden');
      jobKey = want;
      return true;
    } catch (e) { job = null; C.toast(e.message, { error: true }); return false; } finally {
      busy = false;
      all.forEach((e) => { e.disabled = false; });
      prog.classList.add('hidden');
      if (open) draw();
    }
  }
  go.addEventListener('click', async () => {
    if (!(await prepare())) return;
    try { await printPages(Array.from({ length: job.pages }, (_, i) => `/api/print/${job.id}/page/${i}`), layoutOf(o).paper, { full: borderless() }); } catch (e) { C.toast(`${e.message} – versuche „Als PDF“`, { error: true }); }
  });
  pdfBtn.addEventListener('click', async () => {
    if (await prepare()) h('a', { href: `/api/download/${job.id}/file`, download: job.name }).click();
  });
  share.addEventListener('click', async () => {
    if (!pdfFile) {
      if (!(await prepare())) return;
      try { pdfFile = new File([await (await C.api(`/api/download/${job.id}/file`)).blob()], job.name, { type: 'application/pdf' }); } catch (e) { C.toast(e.message, { error: true }); return; }
    }
    // the tap may be too long ago for the browser: then once more
    try { await navigator.share({ files: [pdfFile] }); } catch (e) { if (e.name === 'NotAllowedError') status.textContent = 'PDF ist fertig – noch einmal auf „Teilen …“ tippen.'; else if (e.name !== 'AbortError') C.toast(e.message, { error: true }); }
  });
  const quit = () => { open = false; if (job && !['done', 'failed'].includes(job.state)) C.api(`/api/download/${job.id}`, { method: 'DELETE' }).catch(() => {}); };
  close.addEventListener('click', () => { quit(); C.modal(null); });
  prev.addEventListener('click', () => { page--; draw(); }); next.addEventListener('click', () => { page++; draw(); });
  const changed = () => { pdfFile = null; draw(); };
  [paper, lay, ori, margin, mode, cap, rot, marks, dr].forEach((e) => e.addEventListener('change', changed));
  copies.addEventListener('input', changed);
  copies.addEventListener('keydown', (e) => e.stopPropagation());
  const field = (t, ...e) => h('div', { class: 'field' }, h('span', {}, t), ...e);
  C.modal([h('div', { class: 'export-dialog print-dialog settings' },
    h('h3', {}, `Drucken · ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'}`),
    h('div', { class: 'pr-cols' },
      h('div', { class: 'pr-view' }, cv, nav),
      h('div', { class: 'pr-opts' },
        field('Papier', paper), field('Ausrichtung', ori), field('Aufteilung', lay), field('Rand', margin), field('Foto', mode), field('Beschriftung', cap),
        field(ids.length > 1 ? 'Je Foto' : 'Exemplare', copies),
        h('label', { class: 'check' }, rot, h('span', {}, 'Fotos passend zum Papier drehen')), marksRow,
        current ? null : h('label', { class: 'check' }, dr, h('span', {}, 'Ungespeicherte Entwürfe verwenden')))),
    prog, status,
    h('div', { class: 'actions' }, close, share, pdfBtn, go))]);
  draw();
}
