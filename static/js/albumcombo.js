// An album chooser for many albums: a search field; typing filters a list below it.
// albumCombo({ albums, value, onChange, all, disabled, id }) -> element
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter((k) => k != null));
  return e;
};

export function albumCombo({ albums = [], value = '', onChange, all = 'Alle Fotos', disabled = false, id = '' }) {
  const nameOf = (v) => (v ? (albums.find((a) => a.id === v)?.name || 'Album') : '');
  let cur = value || '', hi = 0, shown = [];
  const input = h('input', { type: 'search', id: id ? id + '-q' : null, placeholder: `${all} – oder Album suchen…`, autocomplete: 'off',
    disabled, title: 'Album suchen: Namen tippen und aus der Liste wählen', value: nameOf(cur) });
  const list = h('ul', { class: 'acombo-list hidden', role: 'listbox' });
  const wrap = h('span', { class: 'acombo', id: id || null, 'data-value': cur }, input, list);
  const pick = (v) => {
    cur = v || '';
    wrap.dataset.value = cur;
    input.value = nameOf(cur);
    close();
    onChange?.(cur);
  };
  const close = () => list.classList.add('hidden');
  const render = () => {
    const q = input.value.trim().toLowerCase();
    const hits = albums.filter((a) => !q || q === nameOf(cur).toLowerCase() || (a.name || '').toLowerCase().includes(q));
    shown = [{ id: '', name: all }, ...hits].slice(0, 300);
    hi = Math.min(hi, shown.length - 1);
    list.replaceChildren(...shown.map((a, i) => {
      const li = h('li', { class: (i === hi ? 'hi ' : '') + (a.id === cur ? 'on' : ''), 'data-id': a.id, role: 'option' },
        h('span', {}, a.id ? a.name || '(ohne Name)' : a.name), a.id && a.count != null ? h('span', { class: 'muted' }, String(a.count)) : null);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(a.id); });
      return li;
    }));
    if (q && !hits.length) list.append(h('li', { class: 'muted none' }, 'Kein Album gefunden'));
    list.classList.remove('hidden');
    list.querySelector('li.hi')?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('focus', () => { hi = 0; input.select(); render(); });
  input.addEventListener('input', () => { hi = input.value.trim() ? 1 : 0; render(); });
  input.addEventListener('blur', () => { close(); input.value = nameOf(cur); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      hi = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1)));
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown[hi]) pick(shown[hi].id);
      input.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault(); // a search field would clear itself
      input.value = nameOf(cur);
      close();
      input.blur();
    }
  });
  return wrap;
}
