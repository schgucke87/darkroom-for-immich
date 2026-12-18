// The timeline scrubber at the right of the library (like Immich's): at rest only a grip at the
// month in view; touched, hovered or dragged the scale (years, each month as tall as its share
// of the photos) shows, and a label left of the grip names the month. A click or a drag jumps there.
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
  const now = h('div', { class: 'scrub-now hidden', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  const GRIP = 30; // the grip's height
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
  /** the grip centred on y (inside the track); the label goes along with it while it is open */
  function gripAt(y) {
    const H = el.clientHeight, t = Math.max(0, Math.min(H - GRIP, y - GRIP / 2));
    now.style.top = `${t}px`;
    tip.style.top = `${t + GRIP / 2 - 12}px`;
  }
  function current(m) {
    cur = m;
    const i = months.findIndex((x) => x.month === m);
    now.classList.toggle('hidden', i < 0);
    if (i >= 0 && !drag) gripAt(tops[i] + Math.min(hs[i], GRIP) / 2);
    if (i >= 0 && !drag) tip.textContent = monthName(m);
    el.setAttribute('aria-valuetext', m ? monthName(m) : '');
  }
  let closeT = 0;
  const open = () => { clearTimeout(closeT); el.classList.add('open'); };
  const closeSoon = (ms) => { clearTimeout(closeT); closeT = setTimeout(() => { if (!drag) { el.classList.remove('open'); hideTip(); } }, ms); };
  function showAt(clientY) {
    const r = el.getBoundingClientRect(), y = Math.max(0, Math.min(r.height - 1, clientY - r.top));
    const i = indexAt(y);
    hover.classList.remove('hidden'); tip.classList.remove('hidden');
    hover.style.top = `${y}px`;
    tip.textContent = monthName(months[i].month);
    if (drag) gripAt(y); // the grip under the finger, the label with it
    else tip.style.top = `${Math.max(0, Math.min(r.height - 24, y - 12))}px`;
    return months[i].month;
  }
  const hideTip = () => { hover.classList.add('hidden'); tip.classList.add('hidden'); };

  let drag = false, last = null;
  el.addEventListener('pointerdown', (e) => {
    if (!months.length || e.button > 0) return;
    e.preventDefault();
    drag = true;
    open();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    el.classList.toggle('finger', e.pointerType !== 'mouse'); // the label moves clear of the finger
    last = showAt(e.clientY);
    pick(last, false);
  });
  el.addEventListener('pointermove', (e) => {
    if (!months.length) return;
    if (e.pointerType === 'mouse') open();
    const m = showAt(e.clientY);
    if (drag && m !== last) { last = m; pick(m, false); }
  });
  const end = (e, ok) => {
    if (!drag) return;
    drag = false;
    el.classList.remove('dragging', 'finger');
    if (ok) pick(last, true);
    current(cur); // the grip back on its month
    if (e.pointerType !== 'mouse') closeSoon(900); // a moment to read where it went
  };
  el.addEventListener('pointerup', (e) => end(e, true));
  el.addEventListener('pointercancel', (e) => end(e, false));
  el.addEventListener('pointerleave', () => { if (!drag) closeSoon(250); });
  el.addEventListener('focus', open);
  el.addEventListener('blur', () => closeSoon(0));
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
    tip.classList.remove('hidden');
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
