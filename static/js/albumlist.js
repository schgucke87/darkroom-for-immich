// The Alben tab as a list (computer and phone): cover, name, number of photos, period, last change;
// sortable. Several albums can be ticked - rename one, share, merge several, delete (never the photos).
// Also who an album is shared with: the badge and the fold-out area above an open album's photos.
const LIST_COLS = [
  { key: 'name', label: 'Name', cls: 'al-name' },
  { key: 'count', label: 'Fotos', cls: 'al-count num' },
  { key: 'start', label: 'Zeitraum', cls: 'al-span', title: 'Zeitraum der Fotos' },
  { key: 'updated', label: 'Geändert', cls: 'al-upd', title: 'Letzte Änderung am Album' },
];

/** Used twice: the Alben tab and the pane beside the photos. ctx.grid: where the rows go; ctx.pre: ids of its
 *  action bar (`${pre}-bar`, `${pre}-rename` …); ctx.extra(album): one more button for a row */
export function initAlbumList(ctx) {
  const { $, h, api, toast, modal } = ctx;
  const { pre, sortKey } = ctx;
  const sel = new Set();
  let shown = [], last = null;
  let sort = { key: 'updated', dir: 'desc' };
  try {
    const s = JSON.parse(localStorage.getItem(sortKey));
    if (LIST_COLS.some((c) => c.key === s?.key)) sort = { key: s.key, dir: s.dir === 'asc' ? 'asc' : 'desc' };
  } catch { /* default */ }

  const nPhotos = (n) => `${(n ?? 0).toLocaleString('de-DE')} ${n === 1 ? 'Foto' : 'Fotos'}`;
  const nAlbums = (n) => `${n} ${n === 1 ? 'Album' : 'Alben'}`;
  const nameOf = (a) => a.name || '(ohne Name)';
  const key = (s) => (s || '').trim().toLocaleLowerCase('de');
  // the period: plain days in the photos' local time (no shift into the browser's time zone)
  const day = (s) => (s ? s.slice(0, 10).split('-').reverse().join('.') : '');
  const span = (a) => (!a.start ? '' : day(a.start) === day(a.end) ? day(a.start) : `${day(a.start)} – ${day(a.end)}`);
  const ROLE = { owner: 'Eigentümer', editor: 'Bearbeiten', viewer: 'Nur ansehen' };
  const who = (p) => (p.me ? 'Du' : p.name || 'Unbekannt');
  // sharing: the owner and editors may (Immich's rule); role unknown: Immich decides
  const mayShare = (a) => a.role !== 'viewer';
  /** "Geteilt mit Anna, Ben" / "Von Anna geteilt" */
  function sharedText(a) {
    const o = a.people.find((p) => p.role === 'owner'), rest = a.people.filter((p) => p.role !== 'owner' && !p.me).map(who);
    const parts = [];
    if (o && !o.me && a.owned === false) parts.push(`Von ${who(o)} geteilt${rest.length ? `, auch mit ${rest.join(', ')}` : ''}`);
    else if (rest.length) parts.push(`Geteilt mit ${rest.join(', ')}`);
    if (a.link) parts.push(parts.length ? 'öffentlicher Link' : 'Geteilt über einen öffentlichen Link');
    return parts.join(' · ') || 'Geteilt';
  }
  function icon() {
    const t = document.createElement('template');
    t.innerHTML = '<svg class="ic-shared" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 2.8-6.5 6.5-6.5s6.5 2.5 6.5 6.5"/><path d="M15.5 4.8a3.5 3.5 0 010 6.4"/><path d="M17.5 14c2.5.8 4 2.9 4 6"/></svg>';
    return t.content.firstChild;
  }
  const badge = (a) => (a.shared ? h('span', { class: 'al-shared', title: sharedText(a) }, icon(), 'Geteilt') : null);
  const chosen = () => (ctx.albums() || []).filter((a) => sel.has(a.id));

  function sorted(list) {
    const k = sort.dir === 'asc' ? 1 : -1;
    const by = (a, b) => (a.name || '').localeCompare(b.name || '', 'de', { numeric: true, sensitivity: 'base' });
    return [...list].sort((a, b) => {
      if (sort.key === 'name') return k * by(a, b);
      const x = a[sort.key], y = b[sort.key];
      if (x == null || y == null) return x == null && y == null ? by(a, b) : x == null ? 1 : -1; // empty albums last
      return (x === y ? 0 : x < y ? -k : k) || by(a, b);
    });
  }

  /** ticks, the head's tick and the action bar - without building the rows anew */
  function sync() {
    for (const r of $(ctx.grid).querySelectorAll('.al-row')) {
      const on = sel.has(r.dataset.album);
      r.classList.toggle('picked', on);
      r.querySelector('input').checked = on;
    }
    const all = $(`#${pre}-all`);
    if (all) {
      const n = shown.filter((a) => sel.has(a.id)).length;
      all.checked = !!n && n === shown.length;
      all.indeterminate = !!n && n < shown.length;
    }
    const c = chosen(), n = c.length;
    const foreign = c.some((a) => a.owned === false);
    if (pre === 'alb') document.body.classList.toggle('alb-selecting', !!n);
    $(`#${pre}-bar`).classList.toggle('hidden', !n);
    $(`#${pre}-sel-count`).textContent = n ? `${nAlbums(n)} ausgewählt` : '';
    $(`#${pre}-rename`).disabled = n !== 1 || c[0].role === 'viewer';
    $(`#${pre}-share`).disabled = !n || !c.every(mayShare);
    $(`#${pre}-merge`).disabled = n < 2;
    $(`#${pre}-delete`).disabled = !n || foreign;
    $(`#${pre}-delete`).title = foreign ? 'Ein Album, das jemand mit dir geteilt hat, kannst du nicht löschen' : 'Ausgewählte Alben löschen – die Fotos bleiben in der Bibliothek';
  }
  function clear() { sel.clear(); last = null; sync(); }
  function tick(a, on, range) {
    const i = shown.findIndex((x) => x.id === last), j = shown.indexOf(a);
    const part = range && i >= 0 ? shown.slice(Math.min(i, j), Math.max(i, j) + 1) : [a];
    for (const x of part) { if (on) sel.add(x.id); else sel.delete(x.id); }
    last = a.id;
    sync();
  }

  function row(a) {
    const cb = h('input', { type: 'checkbox', 'aria-label': `„${nameOf(a)}“ auswählen` });
    cb.addEventListener('click', (e) => { e.stopPropagation(); tick(a, cb.checked, e.shiftKey); });
    const pick = h('label', { class: 'al-pick' }, cb);
    pick.addEventListener('click', (e) => e.stopPropagation());
    const btn = (cls, label, icon, fn, disabled) => {
      const b = h('button', { class: `small al-act ${cls}`, title: label, 'aria-label': label, disabled }, icon);
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    const open = h('button', { class: 'al-open', title: `„${nameOf(a)}“ öffnen` }, nameOf(a));
    const r = h('div', { class: 'al-row', 'data-album': a.id }, pick,
      h('span', { class: 'al-cover' }, a.thumb ? h('img', { src: `/api/thumb/${a.thumb}`, alt: '', loading: 'lazy' }) : null),
      h('span', { class: 'al-name' }, open, badge(a)),
      h('span', { class: 'al-count num' }, (a.count ?? 0).toLocaleString('de-DE')),
      h('span', { class: 'al-span' }, span(a)),
      h('span', { class: 'al-upd' }, a.updated ? new Date(a.updated).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''),
      h('span', { class: 'al-acts' }, ctx.extra?.(a), btn('al-ren', 'Umbenennen', '✎', () => rename(a), a.role === 'viewer'), btn('al-share', 'Teilen…', icon(), () => share([a]), !mayShare(a)), btn('al-del', a.owned === false ? 'Gehört jemand anderem' : 'Album löschen (Fotos bleiben)', '🗑', () => remove([a]), a.owned === false)));
    // Ctrl / Shift or once something is ticked: a click on the row ticks; else it opens the album
    r.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || sel.size) { e.preventDefault(); tick(a, !sel.has(a.id), e.shiftKey); } else ctx.open(a.id);
    });
    return r;
  }

  function render(list) {
    const known = new Set((ctx.albums() || []).map((a) => a.id));
    for (const id of sel) if (!known.has(id)) sel.delete(id);
    shown = sorted(list);
    const all = h('input', { type: 'checkbox', id: `${pre}-all`, title: 'Alle angezeigten Alben auswählen', 'aria-label': 'Alle angezeigten Alben auswählen' });
    all.addEventListener('change', () => { for (const a of shown) { if (all.checked) sel.add(a.id); else sel.delete(a.id); } sync(); });
    const head = h('div', { class: 'al-head' }, h('label', { class: 'al-pick' }, all), h('span', { class: 'al-cover' }), ...LIST_COLS.map((c) => {
      const b = h('button', { class: c.cls + (sort.key === c.key ? ' on' : ''), 'data-sort': c.key, title: `Nach „${c.title || c.label}“ sortieren` },
        c.label, sort.key === c.key ? h('span', { class: 'arr' }, sort.dir === 'asc' ? ' ▲' : ' ▼') : null);
      b.addEventListener('click', () => {
        sort = { key: c.key, dir: sort.key === c.key ? (sort.dir === 'asc' ? 'desc' : 'asc') : c.key === 'name' ? 'asc' : 'desc' };
        localStorage.setItem(sortKey, JSON.stringify(sort));
        render(list);
      });
      return b;
    }), h('span', { class: 'al-acts' }));
    $(ctx.grid).replaceChildren(head, ...shown.map(row));
    sync();
  }

  // ---------------------------------------------------------------- rename, delete, merge
  /** the dialog's buttons; the main one is locked while it works (no second click) */
  function actions(label, cls, run) {
    const ok = h('button', { class: cls, id: 'alb-ok' }, label);
    const cancel = h('button', {}, 'Abbrechen');
    cancel.addEventListener('click', () => modal(null));
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      ok.prepend(h('span', { class: 'spinner' }), ' ');
      try { await run(); } catch (e) {
        ok.disabled = false; ok.textContent = label;
        toast(e.message, { error: true, ms: 9000 });
      }
    };
    ok.addEventListener('click', go);
    return { ok, go, box: h('div', { class: 'actions' }, cancel, ok) };
  }

  function rename(a) {
    const inp = h('input', { type: 'text', id: 'alb-name', value: a.name || '', maxlength: 200, 'aria-label': 'Neuer Name' });
    const hint = h('div', { class: 'hint' });
    const act = actions('Umbenennen', 'primary', async () => {
      const name = inp.value.trim();
      await api('/api/albums/rename', { method: 'POST', json: { albumId: a.id, name } });
      modal(null);
      toast(`Album heißt jetzt „${name}“.`, { ms: 3000 });
      clear();
      await ctx.reload();
    });
    const check = () => {
      const n = inp.value.trim();
      act.ok.disabled = !n || n === a.name;
      hint.textContent = n && (ctx.albums() || []).some((x) => x.id !== a.id && key(x.name) === key(n))
        ? `Es gibt schon ein Album „${n}“. Beide bleiben getrennt – zum Vereinen beide auswählen und „Zusammenführen…“.` : '';
    };
    inp.addEventListener('input', check);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); act.go(); } });
    modal([h('h3', {}, 'Album umbenennen'), inp, hint, act.box]);
    check(); inp.focus(); inp.select();
  }

  function remove(list) {
    const one = list.length === 1, share = list.filter((a) => a.shared);
    const act = actions(one ? 'Album löschen' : `${list.length} Alben löschen`, 'danger', async () => {
      const r = await api('/api/albums/delete', { method: 'POST', json: { ids: list.map((a) => a.id) } });
      modal(null);
      ctx.gone(r.deleted, null);
      clear();
      if (r.failed.length) toast(`${r.deleted.length ? `${nAlbums(r.deleted.length)} gelöscht. ` : ''}Nicht gelöscht: ${r.failed.map((f) => `„${f.name || '?'}“`).join(', ')} – ${r.failed[0].error}`, { error: true, ms: 12000 });
      else toast(`${one ? `Album „${nameOf(list[0])}“` : `${list.length} Alben`} gelöscht. Die Fotos sind weiter in der Bibliothek.`);
      await ctx.reload();
    });
    modal([h('h3', {}, one ? `Album „${nameOf(list[0])}“ löschen?` : `${list.length} Alben löschen?`),
      one ? null : h('ul', { class: 'alb-names' }, ...list.map((a) => h('li', {}, nameOf(a), h('span', { class: 'muted' }, ` · ${nPhotos(a.count)}`)))),
      h('p', {}, h('b', {}, 'Es werden keine Fotos gelöscht.'), ` ${one ? `${nPhotos(list[0].count)} ${list[0].count === 1 ? 'bleibt' : 'bleiben'}` : 'Alle Fotos bleiben'} in der Bibliothek.`),
      h('div', { class: 'hint' }, `Das Album selbst lässt sich nicht wiederherstellen${share.length ? `. Freigaben und Kommentare gehen verloren (geteilt: ${share.map((a) => `„${nameOf(a)}“`).join(', ')})` : ''}.`),
      act.box]);
  }

  function merge(list) {
    // into the biggest one by default; an album of someone else can only be the target
    const foreign = list.filter((a) => a.owned === false);
    if (foreign.length > 1) { toast('Höchstens eines der Alben darf jemand anderem gehören – es wird dann das Ziel.', { error: true }); return; }
    if (foreign[0]?.role === 'viewer') { toast(`„${nameOf(foreign[0])}“ darfst du nur ansehen – dort lassen sich keine Fotos hinzufügen.`, { error: true }); return; }
    let target = foreign[0] || [...list].sort((a, b) => (b.count || 0) - (a.count || 0))[0];
    let typed = false;
    const inp = h('input', { type: 'text', id: 'alb-name', value: target.name || '', maxlength: 200, 'aria-label': 'Name des zusammengeführten Albums' });
    const info = h('div', { class: 'hint' });
    const act = actions(`${list.length} Alben zusammenführen`, 'primary', async () => {
      const src = list.filter((a) => a !== target), name = inp.value.trim();
      const r = await api('/api/albums/merge', { method: 'POST', json: { target: target.id, sources: src.map((a) => a.id), name: name !== target.name ? name : null } });
      modal(null);
      ctx.gone(r.merged, target.id);
      clear();
      const bad = [...r.failed.map((f) => `„${f.name || '?'}“ bleibt bestehen: ${f.error}`), r.renameError ? `Umbenennen: ${r.renameError}` : ''].filter(Boolean);
      const good = r.merged.length ? `${nAlbums(r.merged.length + 1)} zu „${r.name || '(ohne Name)'}“ zusammengeführt (${nPhotos(r.added)} dazu).` : '';
      toast([good, ...bad].filter(Boolean).join(' '), bad.length ? { error: true, ms: 12000 } : { ms: 5000 });
      await ctx.reload();
    });
    const upd = () => {
      if (!typed) inp.value = target.name || '';
      const share = list.filter((a) => a !== target && a.shared);
      info.textContent = `Alle Fotos kommen in dieses Album (doppelte nur einmal), danach ${list.length === 2 ? 'wird das andere Album' : 'werden die anderen Alben'} gelöscht. Fotos werden keine gelöscht.`
        + (share.length ? ` Freigaben und Kommentare von ${share.map((a) => `„${nameOf(a)}“`).join(', ')} gehen verloren.` : '');
      act.ok.disabled = !inp.value.trim();
    };
    inp.addEventListener('input', () => { typed = true; upd(); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); act.go(); } });
    modal([h('h3', {}, `${list.length} Alben zusammenführen`),
      h('div', {}, 'In welches Album?'),
      h('div', { class: 'alb-targets' }, ...sorted(list).map((a) => {
        const r = h('input', { type: 'radio', name: 'alb-target', value: a.id, checked: a === target, disabled: !!foreign.length && a !== foreign[0] });
        r.addEventListener('change', () => { target = a; upd(); });
        return h('label', {}, r, h('span', { class: 'nm' }, nameOf(a)), h('span', { class: 'muted' }, nPhotos(a.count)));
      })),
      h('label', { class: 'alb-newname' }, h('span', {}, 'Name'), inp), info, act.box]);
    upd();
  }

  // ---------------------------------------------------------------- sharing
  async function share(list) {
    const box = h('div', { class: 'alb-targets' }, h('div', { class: 'grid-more' }, h('span', { class: 'spinner' })));
    const role = h('select', { id: 'alb-role', 'aria-label': 'Berechtigung' },
      h('option', { value: 'viewer' }, 'Nur ansehen'), h('option', { value: 'editor' }, 'Bearbeiten (Fotos hinzufügen und entfernen)'));
    const pick = new Set();
    const label = list.length === 1 ? 'Teilen' : `${list.length} Alben teilen`;
    const act = actions(label, 'primary', async () => {
      const r = await api('/api/albums/share', { method: 'POST', json: { ids: list.map((a) => a.id), users: [...pick], role: role.value } });
      modal(null);
      clear();
      if (r.failed.length) toast(`Nicht geteilt: ${r.failed.map((f) => `„${f.name || '?'}“`).join(', ')} – ${r.failed[0].error}`, { error: true, ms: 12000 });
      else toast(`${list.length === 1 ? `Album „${nameOf(list[0])}“` : `${list.length} Alben`} mit ${pick.size} ${pick.size === 1 ? 'Person' : 'Personen'} geteilt.`);
      await ctx.reload();
    });
    act.ok.disabled = true;
    modal([h('h3', {}, list.length === 1 ? `Album „${nameOf(list[0])}“ teilen` : `${list.length} Alben teilen`), box,
      h('label', { class: 'alb-newname' }, h('span', {}, 'Dürfen'), role),
      h('div', { class: 'hint' }, 'Die Personen sehen das Album in ihrem Immich und werden von Immich benachrichtigt, wenn das dort eingerichtet ist.'), act.box]);
    let us;
    try { us = await api('/api/users'); } catch (e) { box.replaceChildren(h('div', { class: 'none' }, 'Personen nicht lesbar: ' + e.message)); return; }
    if (!us.length) { box.replaceChildren(h('div', { class: 'none' }, 'Immich nennt keine anderen Benutzer. Entweder gibt es keine, oder ihre Liste ist nur für Admins sichtbar (Immich → Verwaltung → Servereinstellungen).')); return; }
    box.replaceChildren(...us.map((u) => {
      const has = list.every((a) => a.people.some((p) => p.id === u.id)); // has it already
      const cb = h('input', { type: 'checkbox', value: u.id, checked: has, disabled: has });
      cb.addEventListener('change', () => { if (cb.checked) pick.add(u.id); else pick.delete(u.id); act.ok.disabled = !pick.size; });
      return h('label', {}, cb, h('span', { class: 'nm' }, u.name), h('span', { class: 'muted' }, has ? 'hat es schon' : u.email));
    }));
  }

  /** the fold-out area above an open album's photos: who has it, with which right */
  function info(a) {
    const d = $('#album-info');
    d.classList.toggle('hidden', !a);
    if (!a) return;
    if (d.dataset.album !== a.id) { d.dataset.album = a.id; d.open = false; }
    d.querySelector('summary').replaceChildren(h('span', { class: 'ai-name' }, nameOf(a)), ...(a.shared ? [badge(a), h('span', { class: 'muted ai-who' }, sharedText(a))] : [h('span', { class: 'muted' }, 'Nicht geteilt')]));
    const call = async (path, json, msg) => {
      try { await api(path, { method: 'POST', json: { albumId: a.id, ...json } }); toast(msg, { ms: 3000 }); } catch (e) { toast(e.message, { error: true, ms: 9000 }); }
      await ctx.reload();
    };
    const rows = a.people.map((p) => {
      let right = h('span', { class: 'muted' }, ROLE[p.role] || p.role), x = null;
      if (p.role !== 'owner' && !p.me && mayShare(a)) {
        right = h('select', { 'aria-label': `Berechtigung von ${who(p)}` }, ...['viewer', 'editor'].map((k) => h('option', { value: k, selected: p.role === k }, ROLE[k])));
        right.addEventListener('change', () => call('/api/albums/share-role', { userId: p.id, role: right.value }, `${who(p)}: ${ROLE[right.value]}`));
        x = h('button', { class: 'small', title: `Nicht mehr mit ${who(p)} teilen` }, 'Entfernen');
        x.addEventListener('click', () => { if (confirm(`„${nameOf(a)}“ nicht mehr mit ${who(p)} teilen?`)) call('/api/albums/unshare', { userId: p.id }, `Nicht mehr mit ${who(p)} geteilt.`); });
      } else if (p.me && p.role !== 'owner') {
        x = h('button', { class: 'small' }, 'Album verlassen');
        x.addEventListener('click', async () => {
          if (!confirm(`„${nameOf(a)}“ verlassen? Du siehst das Album dann nicht mehr.`)) return;
          try { await api('/api/albums/unshare', { method: 'POST', json: { albumId: a.id, userId: p.id } }); } catch (e) { toast(e.message, { error: true, ms: 9000 }); return; }
          ctx.gone([a.id], null);
          await ctx.reload();
          location.hash = '#/albums';
        });
      }
      return h('div', { class: 'ai-person', 'data-user': p.id }, h('span', { class: 'nm' }, who(p)), right, x);
    });
    const add = h('button', { class: 'small', id: 'ai-share', disabled: !mayShare(a) }, a.people.length ? '+ Weitere Person…' : 'Teilen…');
    add.addEventListener('click', () => share([a]));
    d.querySelector('.ai-body').replaceChildren(...rows,
      ...(a.link ? [h('div', { class: 'hint' }, 'Es gibt außerdem einen öffentlichen Link. Den verwaltest du in Immich.')] : []), add);
  }

  $(`#${pre}-share`).addEventListener('click', () => { const c = chosen(); if (c.length) share(c); });
  $(`#${pre}-rename`).addEventListener('click', () => { const c = chosen(); if (c.length === 1) rename(c[0]); });
  $(`#${pre}-merge`).addEventListener('click', () => { const c = chosen(); if (c.length > 1) merge(c); });
  $(`#${pre}-delete`).addEventListener('click', () => { const c = chosen(); if (c.length) remove(c); });
  $(`#${pre}-cancel`).addEventListener('click', clear);
  return { render, clear, info, badge, icon, sharedText };
}
