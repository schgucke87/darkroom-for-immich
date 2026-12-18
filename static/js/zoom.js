// The big picture of a thumbnail: on hover (mouse) beside it, on a long press (touch).
// Thumbnails: <img class="imp-zoom" data-big="url of the big one" data-cap="caption">.
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  e.append(...kids.filter((k) => k != null));
  return e;
};

/** listen in a container; returns a function that hides an open picture */
export function attachZoom(list) {
  let pop = null, timer = 0, press = 0;
  const hide = () => { clearTimeout(timer); timer = 0; pop?.remove(); pop = null; };
  const show = (img) => {
    hide();
    const r = img.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    const big = h('img', { src: img.dataset.big, alt: '' });
    pop = h('div', { class: 'imp-pop', id: 'imp-pop' }, big, h('div', { class: 'imp-pop-cap' }, img.dataset.cap || ''));
    // beside the thumbnail, where there is more room; as big as fits
    const right = vw - r.right > r.left;
    const w = Math.min(Math.max(vw - r.right, r.left) - 24, 900, vw - 24), hgt = Math.min(vh - 24, 800);
    Object.assign(pop.style, { width: `${Math.max(240, w)}px`, maxHeight: `${hgt}px`, top: '12px' });
    if (w < 240) Object.assign(pop.style, { left: '12px', width: `${vw - 24}px` });
    else pop.style[right ? 'left' : 'right'] = `${right ? r.right + 12 : vw - r.left + 12}px`;
    big.addEventListener('load', () => {
      if (!pop) return;
      const ph = pop.offsetHeight;
      pop.style.top = `${Math.max(12, Math.min(vh - ph - 12, r.top + r.height / 2 - ph / 2))}px`;
    });
    big.addEventListener('error', () => { big.src = img.src; }, { once: true });
    document.body.append(pop);
  };
  list.addEventListener('pointerover', (ev) => {
    const img = ev.target.closest?.('img.imp-zoom');
    if (!img || ev.pointerType === 'touch') return;
    clearTimeout(timer);
    timer = setTimeout(() => show(img), 250);
  });
  list.addEventListener('pointerout', (ev) => {
    if (ev.target.closest?.('img.imp-zoom') && ev.pointerType !== 'touch') hide();
  });
  // touch: hold a thumbnail, let go to close
  list.addEventListener('pointerdown', (ev) => {
    const img = ev.target.closest?.('img.imp-zoom');
    if (!img || ev.pointerType !== 'touch') return;
    clearTimeout(press);
    press = setTimeout(() => { show(img); press = -1; }, 400);
  });
  const up = (ev) => {
    if (press === -1) { ev.preventDefault?.(); hide(); setTimeout(() => { press = 0; }, 50); return; }
    clearTimeout(press); press = 0;
  };
  list.addEventListener('pointerup', up);
  list.addEventListener('pointercancel', up);
  list.addEventListener('click', (ev) => { if (press === -1) { ev.stopPropagation(); ev.preventDefault(); } }, true);
  list.addEventListener('contextmenu', (ev) => { if (ev.target.closest?.('img.imp-zoom')) ev.preventDefault(); });
  addEventListener('scroll', hide, { passive: true, capture: true, once: true });
  return hide;
}
