// The timeline scrubber at the right of the library (like Immich's): years and months, each
// month as tall as its share of the photos. Hover shows the month, a click or a drag jumps there.
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  e.append(...kids.filter((k) => k != null));
  return e;
};
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const monthName = (m) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

/**
 * el: the (empty) scrubber element. pick(month, final): jump there – final on release, not while dragging.
 * Returns { set(months), current(month), layout() }.
 */
export function initScrubber(el, pick) {
  let months = [], tops = [], hs = [], cur = null;
  const marks = h('div', { class: 'scrub-marks' });
  const now = h('div', { class: 'scrub-now hidden' });
  const hover = h('div', { class: 'scrub-hover hidden' });
  const tip = h('div', { class: 'scrub-tip hidden', role: 'status' });
  el.replaceChildren(marks, now, hover, tip);
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', 'Zeitstrahl: Jahr und Monat wählen');
  el.tabIndex = 0;

  function layout() {
    marks.innerHTML = '';
    const H = el.clientHeight, n = months.length;
    if (!n || !H) return;
    const total = months.reduce((s, m) => s + m.count, 0) || 1;
    // every month gets a sliver, the rest goes by its number of photos
    const minH = Math.min(4, H / n), rest = H - minH * n;
    let y = 0;
    tops = []; hs = [];
    for (const m of months) {
      const hh = minH + rest * m.count / total;
      tops.push(y); hs.push(hh);
      y += hh;
    }
    // a label at the newest month of each year – a little lower when the one above is close,
    // as long as it stays within its year; else a dot
    let last = -99;
    months.forEach((m, i) => {
      const yr = m.month.slice(0, 4);
      if (i && months[i - 1].month.slice(0, 4) === yr) return;
      let j = i;
      while (j + 1 < n && months[j + 1].month.slice(0, 4) === yr) j++;
      const y = Math.max(tops[i], last + 16), end = tops[j] + hs[j];
      if (y < end) {
        marks.append(h('div', { class: 'scrub-year', style: `top:${y}px` }, yr));
        last = y;
      } else marks.append(h('div', { class: 'scrub-dot', style: `top:${tops[i] + 2}px`, title: yr }));
    });
    current(cur);
  }
  const indexAt = (y) => {
    let lo = 0, hi = months.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tops[mid] <= y) lo = mid; else hi = mid - 1; }
    return lo;
  };
  function current(m) {
    cur = m;
    const i = months.findIndex((x) => x.month === m);
    now.classList.toggle('hidden', i < 0);
    if (i >= 0) now.style.top = `${tops[i]}px`;
    el.setAttribute('aria-valuetext', m ? monthName(m) : '');
  }
  function showAt(clientY) {
    const r = el.getBoundingClientRect(), y = Math.max(0, Math.min(r.height - 1, clientY - r.top));
    const i = indexAt(y);
    hover.classList.remove('hidden'); tip.classList.remove('hidden');
    hover.style.top = `${y}px`;
    tip.style.top = `${Math.max(0, Math.min(r.height - 24, y - 12))}px`;
    tip.textContent = monthName(months[i].month);
    return months[i].month;
  }
  const hideTip = () => { hover.classList.add('hidden'); tip.classList.add('hidden'); };

  let drag = false, last = null;
  el.addEventListener('pointerdown', (e) => {
    if (!months.length || e.button > 0) return;
    e.preventDefault();
    drag = true;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    last = showAt(e.clientY);
    pick(last, false);
  });
  el.addEventListener('pointermove', (e) => {
    if (!months.length) return;
    const m = showAt(e.clientY);
    if (drag && m !== last) { last = m; pick(m, false); }
  });
  const end = (e, ok) => {
    if (!drag) return;
    drag = false;
    el.classList.remove('dragging');
    if (ok) pick(last, true);
    if (e.pointerType !== 'mouse') hideTip();
  };
  el.addEventListener('pointerup', (e) => end(e, true));
  el.addEventListener('pointercancel', (e) => end(e, false));
  el.addEventListener('pointerleave', () => { if (!drag) hideTip(); });
  // keyboard: arrow keys a month, page keys a year
  el.addEventListener('keydown', (e) => {
    if (!months.length) return;
    let i = Math.max(0, months.findIndex((x) => x.month === cur));
    // the newest month of a year (the next older one that has photos when it has none)
    const yearAt = (y) => { const j = months.findIndex((x) => +x.month.slice(0, 4) <= y); return j < 0 ? months.length - 1 : j; };
    const yr = +months[i].month.slice(0, 4);
    if (e.key === 'ArrowDown') i = Math.min(months.length - 1, i + 1);
    else if (e.key === 'ArrowUp') i = Math.max(0, i - 1);
    else if (e.key === 'PageDown') i = yearAt(yr - 1);
    else if (e.key === 'PageUp') i = yearAt(yr + 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = months.length - 1;
    else return;
    e.preventDefault();
    current(months[i].month);
    pick(months[i].month, true);
  });
  new ResizeObserver(() => layout()).observe(el);
  return {
    set(list) { months = list || []; layout(); },
    current,
    layout,
    get months() { return months; },
  };
}
