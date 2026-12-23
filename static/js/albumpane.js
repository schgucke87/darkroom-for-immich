// Computer: the albums as a second pane beside the photos. Photos are dragged with the mouse (a
// ticked one takes all ticked ones along) onto an album there, or onto one in the list at the left.
// Own dragging with pointer events: the wheel still scrolls the albums while something is held.
import { initAlbumFilter } from './albumfilter.js';
import { initAlbumList } from './albumlist.js';

const MIN_W = 260, DEF_W = 380;
const byName = (a, b) => (a.name || '').localeCompare(b.name || '', 'de', { numeric: true, sensitivity: 'base' });
const latest = (k) => (a, b) => (b[k] || '').localeCompare(a[k] || '') || byName(a, b);
export const SORTS = { name: byName, updated: latest('updated'), newest: latest('end'),
  most: (a, b) => (b.count || 0) - (a.count || 0) || byName(a, b), least: (a, b) => (a.count || 0) - (b.count || 0) || byName(a, b) };

export function initAlbumPane(ctx) {
  const { $, h, api, toast, toastAction, modal, S } = ctx;
  const pane = $('#album-pane'), grid = $('#pane-albums');
  const on = () => !!ctx.settings().albumPane && !S.mobile;
  const nPhotos = (n) => `${n.toLocaleString('de-DE')} ${n === 1 ? 'Foto' : 'Fotos'}`;
  const nameOf = (a) => a.name || '(ohne Name)';
  const byId = (id) => (S.albums || []).find((a) => a.id === id);
  const locked = (a) => a.role === 'viewer'; // shared with me to look at only

  const filter = initAlbumFilter({ $, h, albums: () => S.albums, changed: () => render(), id: 'pane-filter', pre: 'pf' });

  const plus = (a) => {
    if (locked(a) || S.lib.albumId === a.id) return null;
    const label = `Ausgewählte Fotos zu „${nameOf(a)}“ hinzufügen`;
    const b = h('button', { class: 'small pt-add', title: label, 'aria-label': label }, '+');
    b.addEventListener('click', (e) => { e.stopPropagation(); put(a, [...S.sel]); });
    return b;
  };
  // as a list: the same as in the Alben tab (sorting, ticks, rename, share, merge, delete)
  const list = initAlbumList({ ...ctx.listActs, grid: '#pane-albums', pre: 'pal', sortKey: 'darkroom-pane-sort', extra: plus });
  const asList = () => ctx.settings().albumPaneView === 'list';

  // ---------------------------------------------------------------- the pane
  function width(w) {
    const max = Math.max(MIN_W, Math.round(innerWidth * 0.6));
    document.body.style.setProperty('--pane-w', `${Math.min(max, Math.max(MIN_W, Math.round(w)))}px`);
  }
  function apply() {
    document.body.classList.toggle('album-pane', on());
    const b = $('#pane-toggle');
    b.classList.toggle('active', on());
    b.setAttribute('aria-pressed', String(on()));
    width(ctx.settings().albumPaneW || DEF_W);
    const so = ctx.settings().albumPaneSort;
    $('#pane-sort').value = so in SORTS ? so : 'name';
    const size = +ctx.settings().albumPaneSize || 100;
    $('#pane-size').value = size;
    grid.style.setProperty('--ps', size / 100);
    document.querySelectorAll('#pane-view-switch button').forEach((x) => x.classList.toggle('active', (x.dataset.pview === 'list') === asList()));
    grid.classList.toggle('list', asList());
    $('#pane-sort').classList.toggle('hidden', asList());
    $('#pane-size-ctl').classList.toggle('hidden', asList());
    render();
  }
  function tile(a) {
    const here = S.lib.albumId === a.id;
    const open = h('button', { class: 'pt-open', title: `„${nameOf(a)}“ öffnen` },
      h('span', { class: 'pt-cover' }, a.thumb ? h('img', { src: `/api/thumb/${a.thumb}`, alt: '', loading: 'lazy', draggable: 'false' }) : null, ctx.badge(a)),
      h('span', { class: 'pt-name' }, nameOf(a)),
      h('span', { class: 'pt-count muted' }, nPhotos(a.count ?? 0)));
    open.addEventListener('click', () => ctx.open(a.id));
    return h('div', { class: 'pane-tile' + (here ? ' here' : '') + (locked(a) ? ' locked' : ''), 'data-album': a.id, title: locked(a) ? 'Dieses Album darfst du nur ansehen' : null }, open, plus(a));
  }
  function render() {
    if (!on()) return;
    const q = $('#pane-search').value.trim().toLowerCase();
    const all = S.albums || [];
    const found = filter.apply(all.filter((a) => !q || (a.name || '').toLowerCase().includes(q)));
    $('#pane-count').textContent = found.length < all.length ? `${found.length} von ${all.length}` : '';
    if (!asList()) found.sort(SORTS[$('#pane-sort').value] || SORTS.name);
    const top = grid.scrollTop;
    if (asList() && found.length) list.render(found);
    else grid.replaceChildren(...(found.length ? found.map(tile) : [h('div', { class: 'muted pane-none' }, all.length ? 'Kein Album gefunden' : 'Noch keine Alben', filter.count() ? h('div', {}, h('button', { class: 'small', onclick: filter.reset }, 'Filter zurücksetzen')) : null)]));
    grid.scrollTop = top;
    if (drag?.live) hover(drag.x, drag.y);
  }
  /** the "in keinem Album" filter, also when it was set in the photos' filter */
  function sync() {
    $('#pane-unsorted').checked = !!S.lib.filters.notInAlbum;
    $('#pane-unsorted').disabled = !!S.lib.albumId;
  }

  // ---------------------------------------------------------------- photos into an album
  async function put(a, ids) {
    if (!ids.length || locked(a)) return;
    const n = ids.length;
    mark(a.id, 'busy');
    const slow = setTimeout(() => toast(`${nPhotos(n)}: wird zu „${nameOf(a)}“ hinzugefügt …`, { ms: 60000 }), 700); // e.g. behind many thumbnails
    try {
      const r = await api('/api/albums/add', { method: 'POST', json: { ids, albumId: a.id } });
      clearTimeout(slow);
      done(ids, r.refused);
      flash(a.id);
      if (r.refused?.length) { toast(`${nPhotos(r.refused.length)} nahm Immich nicht in „${nameOf(a)}“ auf (${nPhotos(r.count)} hinzugefügt).`, { error: true, ms: 9000 }); return; }
      if (!r.count) { toast(n === 1 ? `Das Foto war schon in „${nameOf(a)}“.` : `Alle ${n} Fotos waren schon in „${nameOf(a)}“.`); return; }
      const gone = sorted(ids);
      toastAction(`${nPhotos(r.count)} in „${nameOf(a)}“${r.already ? ` (${r.already} ${r.already === 1 ? 'war' : 'waren'} schon drin)` : ''}.`, 'Rückgängig', async () => {
        try {
          await api('/api/albums/remove', { method: 'POST', json: { albumId: a.id, ids: r.added } });
          gone?.();
          toast(`${nPhotos(r.count)} wieder aus „${nameOf(a)}“ genommen.`, { ms: 3000 });
        } catch (e) { toast('Rückgängig: ' + e.message, { error: true, ms: 9000 }); }
      });
    } catch (e) {
      toast(`Nicht zu „${nameOf(a)}“ hinzugefügt: ${e.message}`, { error: true, ms: 9000 });
    } finally { clearTimeout(slow); mark(a.id, 'busy', false); }
  }
  const mark = (id, cls, yes = true) => document.querySelectorAll(`[data-album="${id}"]`).forEach((e) => { if (e.matches('.pane-tile, #pane-albums .al-row, #albums li')) e.classList.toggle(cls, yes); });
  function flash(id) { mark(id, 'got'); setTimeout(() => mark(id, 'got', false), 900); }
  /** the photos are placed: no longer ticked (the selection mode stays for the next ones) */
  function done(ids, refused = []) {
    const no = new Set(refused);
    let any = false;
    for (const i of ids) if (!no.has(i)) any = S.sel.delete(i) || any;
    if (any) ctx.syncPicked();
  }
  /** "Nur Fotos ohne Album": placed ones leave the overview, without loading it anew */
  const sorted = (ids) => (S.lib.filters.notInAlbum && !S.lib.albumId ? ctx.takeOut(ids) : null);

  function create(ids) {
    if (!ids.length) { toast('Zieh Fotos hierher oder markiere zuerst welche.'); return; }
    const inp = h('input', { type: 'text', id: 'pane-new-name', maxlength: 200, placeholder: 'Name des Albums', 'aria-label': 'Name des neuen Albums' });
    const hint = h('div', { class: 'hint' });
    const ok = h('button', { class: 'primary', disabled: true }, 'Album anlegen');
    const cancel = h('button', {}, 'Abbrechen');
    cancel.addEventListener('click', () => modal(null));
    const go = async () => {
      const name = inp.value.trim();
      if (!name || ok.disabled) return;
      ok.disabled = true;
      try {
        await api('/api/albums/add', { method: 'POST', json: { ids, albumName: name } });
        modal(null);
        done(ids); sorted(ids);
        toast(`Album „${name}“ mit ${nPhotos(ids.length)} angelegt.`);
      } catch (e) { ok.disabled = false; toast(e.message, { error: true, ms: 9000 }); }
    };
    inp.addEventListener('input', () => {
      const n = inp.value.trim().toLocaleLowerCase('de');
      ok.disabled = !n;
      hint.textContent = n && (S.albums || []).some((a) => (a.name || '').trim().toLocaleLowerCase('de') === n) ? 'Ein Album mit diesem Namen gibt es schon – das hier wird ein zweites.' : '';
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    ok.addEventListener('click', go);
    modal([h('h3', {}, `Neues Album mit ${nPhotos(ids.length)}`), inp, hint, h('div', { class: 'actions' }, cancel, ok)]);
    inp.focus();
  }

  // ---------------------------------------------------------------- dragging
  let drag = null; // { id, x0, y0, x, y, live, ids, ghost, target }
  const TARGET = '.pane-tile, #pane-albums .al-row, #pane-new, #albums li[data-album]';
  function hover(x, y) {
    const t = document.elementFromPoint(x, y)?.closest(TARGET) || null;
    const a = t?.dataset.album ? byId(t.dataset.album) : null;
    const good = t && (t.id === 'pane-new' || (a && !locked(a) && a.id !== S.lib.albumId)) ? t : null;
    if (drag.target !== good) { drag.target?.classList.remove('drop'); good?.classList.add('drop'); drag.target = good; }
    drag.ghost.classList.toggle('no', !good);
    drag.label.textContent = good ? (a ? `→ ${nameOf(a)}` : '→ Neues Album') : nPhotos(drag.ids.length);
  }
  function start() {
    drag.live = true;
    drag.ids = S.sel.has(drag.id) ? [...S.sel] : [drag.id];
    drag.label = h('span', { class: 'dg-label' });
    drag.ghost = h('div', { class: 'drag-ghost', 'aria-hidden': 'true' },
      ...[drag.id, ...drag.ids.filter((i) => i !== drag.id)].slice(0, 3).reverse().map((i) => h('img', { src: `/api/thumb/${i}`, alt: '' })),
      drag.ids.length > 1 ? h('span', { class: 'dg-n' }, String(drag.ids.length)) : null, drag.label);
    document.body.append(drag.ghost);
    document.body.classList.add('dragging-photos');
    const set = new Set(drag.ids);
    document.querySelectorAll('#grid .cell').forEach((c) => c.classList.toggle('dragged', set.has(c.dataset.id)));
    requestAnimationFrame(scroll);
  }
  /** near the upper or lower edge of a list of albums: it scrolls */
  function scroll() {
    if (!drag?.live) return;
    for (const box of [grid, $('#library .side')]) {
      const r = box.getBoundingClientRect();
      if (drag.x < r.left || drag.x > r.right || !r.height) continue;
      const up = r.top + 50 - drag.y, down = drag.y - (r.bottom - 50);
      const v = up > 0 ? -Math.min(50, up) : down > 0 ? Math.min(50, down) : 0;
      if (v) { box.scrollTop += v / 3; hover(drag.x, drag.y); }
    }
    requestAnimationFrame(scroll);
  }
  function stop() {
    const d = drag;
    drag = null;
    if (!d?.live) return;
    d.ghost.remove();
    d.target?.classList.remove('drop');
    document.body.classList.remove('dragging-photos');
    document.querySelectorAll('#grid .cell.dragged').forEach((c) => c.classList.remove('dragged'));
    // the click that may follow the release is part of the drag, not a tap on a photo
    const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
    addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', eat, { capture: true }), 0);
  }
  $('#grid').addEventListener('pointerdown', (e) => {
    if (e.button || e.pointerType === 'touch' || S.mobile || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const c = e.target.closest('.cell');
    if (c) drag = { id: c.dataset.id, x0: e.clientX, y0: e.clientY };
  });
  $('#grid').addEventListener('dragstart', (e) => e.preventDefault()); // the browser's own dragging of pictures
  addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) { stop(); return; } // released outside the window
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.live) { if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 7) return; start(); }
    drag.ghost.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 10}px)`;
    hover(e.clientX, e.clientY);
  });
  addEventListener('pointerup', () => {
    if (!drag) return;
    const { live, target, ids } = drag;
    stop();
    if (!live || !target) return;
    if (target.id === 'pane-new') create(ids); else { const a = byId(target.dataset.album); if (a) put(a, ids); }
  });
  addEventListener('pointercancel', stop);
  addEventListener('blur', stop);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag?.live) { e.stopPropagation(); e.preventDefault(); stop(); } }, true);

  // ---------------------------------------------------------------- controls
  const store = (k, v) => { ctx.settings()[k] = v; ctx.store(); };
  const toggle = () => { store('albumPane', !ctx.settings().albumPane); apply(); };
  $('#pane-toggle').addEventListener('click', toggle);
  $('#pane-close').addEventListener('click', toggle);
  $('#pane-search').addEventListener('input', render);
  $('#pane-search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; render(); } });
  $('#pane-sort').addEventListener('change', () => { store('albumPaneSort', $('#pane-sort').value); render(); });
  $('#pane-size').addEventListener('input', (e) => { store('albumPaneSize', +e.target.value); grid.style.setProperty('--ps', e.target.value / 100); });
  document.querySelectorAll('#pane-view-switch button').forEach((b) => b.addEventListener('click', () => {
    if ((b.dataset.pview === 'list') === asList()) return;
    store('albumPaneView', b.dataset.pview);
    list.clear();
    apply();
  }));
  $('#pane-unsorted').addEventListener('change', (e) => ctx.unsorted(e.target.checked));
  $('#pane-new').addEventListener('click', () => create([...S.sel]));
  const grip = $('#pane-grip');
  grip.addEventListener('pointerdown', (e) => { e.preventDefault(); grip.setPointerCapture(e.pointerId); grip.classList.add('on'); });
  grip.addEventListener('pointermove', (e) => { if (grip.classList.contains('on')) width(innerWidth - e.clientX); });
  const rest = () => { if (!grip.classList.contains('on')) return; grip.classList.remove('on'); store('albumPaneW', pane.offsetWidth); };
  grip.addEventListener('pointerup', rest);
  grip.addEventListener('pointercancel', rest);
  grip.addEventListener('dblclick', () => { width(DEF_W); store('albumPaneW', DEF_W); });
  return { apply, render, sync };
}
