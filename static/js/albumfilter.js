// Filter of the albums (Alben tab and the pane beside the photos): number of photos, period of the photos, sharing, last
// change, kind (empty, same name twice, one day). Not kept over a reload: nothing seems to be missing later.
const EMPTY = { min: '', max: '', from: '', to: '', share: '', person: '', changed: '', kind: '' };
const CHANGED = { 7: 'Letzte 7 Tage', 30: 'Letzte 30 Tage', 365: 'Letzte 12 Monate', old: 'Vor mehr als 12 Monaten' };
const day = (s) => (s || '').slice(0, 10);
const nameKey = (a) => (a.name || '').trim().toLocaleLowerCase('de');

/** id: the button's id, with `${id}-panel` and `${id}-count`; pre: ids of the fields (used twice on the page) */
export function initAlbumFilter({ $, h, albums, changed, id = 'alb-filter', pre = 'af' }) {
  let f = { ...EMPTY };
  const count = () => [f.min !== '' || f.max !== '', f.from || f.to, f.share, f.person, f.changed, f.kind].filter(Boolean).length;

  function apply(list) {
    if (!count()) return list;
    const names = new Map();
    if (f.kind === 'double') for (const a of albums() || []) names.set(nameKey(a), (names.get(nameKey(a)) || 0) + 1);
    const ago = (d) => Date.now() - d * 864e5;
    return list.filter((a) => {
      const n = a.count ?? 0;
      if (f.min !== '' && n < +f.min) return false;
      if (f.max !== '' && n > +f.max) return false;
      // the album's period touches the one asked for
      if ((f.from || f.to) && !a.start) return false;
      if (f.from && day(a.end || a.start) < f.from) return false;
      if (f.to && day(a.start) > f.to) return false;
      if (f.share === 'yes' && !a.shared) return false;
      if (f.share === 'no' && a.shared) return false;
      if (f.share === 'byme' && !(a.shared && a.owned !== false)) return false;
      if (f.share === 'withme' && a.owned !== false) return false;
      if (f.share === 'link' && !a.link) return false;
      if (f.person && !(a.people || []).some((p) => p.id === f.person)) return false;
      if (f.changed) {
        const t = Date.parse(a.updated);
        if (f.changed === 'old' ? !(t < ago(365)) : !(t >= ago(+f.changed))) return false;
      }
      if (f.kind === 'empty' && n) return false;
      if (f.kind === 'double' && names.get(nameKey(a)) < 2) return false;
      if (f.kind === 'day' && !(a.start && day(a.start) === day(a.end || a.start))) return false;
      return true;
    });
  }

  function badge() {
    const n = count(), b = $(`#${id}-count`);
    b.textContent = n || '';
    b.classList.toggle('hidden', !n);
    $(`#${id}`).classList.toggle('active', !!n);
  }
  function reset() { f = { ...EMPTY }; if (!$(`#${id}-panel`).classList.contains('hidden')) build(); badge(); changed(); }

  function build() {
    const al = albums() || [];
    const inputs = {};
    const set = (k, v) => { f[k] = v; badge(); changed(); };
    const field = (k, label, attrs) => {
      const i = h('input', { id: `${pre}-${k}`, value: f[k], ...attrs });
      i.addEventListener('input', () => { set(k, i.value); if (k === 'from' || k === 'to') year.value = yearOf(); });
      inputs[k] = i;
      return h('label', {}, label, i);
    };
    const select = (k, label, opts) => {
      const s = h('select', { id: `${pre}-${k}` }, ...opts.map(([v, t]) => h('option', { value: v }, t)));
      s.value = f[k];
      s.addEventListener('change', () => set(k, s.value));
      return h('label', {}, label, s);
    };
    // a year fills both dates
    const years = new Set();
    for (const a of al) if (a.start) for (let y = +a.start.slice(0, 4), e = +(a.end || a.start).slice(0, 4); y <= e; y++) years.add(String(y));
    const yearOf = () => { const y = f.from.slice(0, 4); return f.from === `${y}-01-01` && f.to === `${y}-12-31` ? y : ''; };
    const year = h('select', { id: `${pre}-year` }, h('option', { value: '' }, 'Alle'), ...[...years].sort().reverse().map((y) => h('option', { value: y }, y)));
    year.value = yearOf();
    year.addEventListener('change', () => {
      f.from = inputs.from.value = year.value ? `${year.value}-01-01` : '';
      set('to', inputs.to.value = year.value ? `${year.value}-12-31` : '');
    });
    const people = new Map();
    for (const a of al) for (const p of a.people || []) if (!p.me) people.set(p.id, p.name || 'Unbekannt');
    if (f.person && !people.has(f.person)) f.person = ''; // no longer shared with anybody: else a filter one cannot see
    const clear = h('button', { class: 'small', id: `${pre}-reset` }, 'Zurücksetzen');
    clear.addEventListener('click', reset);
    const num = { type: 'number', min: 0, step: 1, inputmode: 'numeric' };
    $(`#${id}-panel`).replaceChildren(
      field('min', 'Fotos mindestens', num), field('max', 'Fotos höchstens', num),
      h('label', {}, 'Fotos aus dem Jahr', year), field('from', 'Fotos ab', { type: 'date' }), field('to', 'Fotos bis', { type: 'date' }),
      select('changed', 'Album geändert', [['', 'Egal'], ['7', CHANGED[7]], ['30', CHANGED[30]], ['365', CHANGED[365]], ['old', CHANGED.old]]),
      select('share', 'Teilen', [['', 'Alle'], ['yes', 'Geteilt'], ['no', 'Nicht geteilt'], ['byme', 'Von mir geteilt'], ['withme', 'Mit mir geteilt'], ['link', 'Mit öffentlichem Link']]),
      ...(people.size ? [select('person', 'Person', [['', 'Alle'], ...[...people].sort((a, b) => a[1].localeCompare(b[1], 'de'))])] : []),
      select('kind', 'Besonderes', [['', 'Alle'], ['double', 'Doppelte Namen'], ['empty', 'Leere Alben'], ['day', 'Fotos von einem Tag']]),
      h('div', { class: 'fp-actions' }, clear));
  }
  $(`#${id}`).addEventListener('click', () => {
    const open = $(`#${id}-panel`).classList.toggle('hidden');
    if (!open) build();
    $(`#${id}`).setAttribute('aria-expanded', String(!open));
  });
  return { apply, count, reset };
}
