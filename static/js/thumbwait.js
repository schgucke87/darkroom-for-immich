// Photos whose thumbnail Immich has not made yet (right after an import): a calm placeholder
// instead of the browser's broken picture, and the thumbnail as soon as it is there.
// Works for every small picture of the app (<img loading="lazy" src="/api/thumb/…">).
const EMPTY = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E";
const FIRST = 2500, MAX = 30000; // ms between two tries for a picture: grows from … to …
const LONG = 5 * 60000; // after that it looks like there is none (still tried now and then)
const PARALLEL = 4;

export function initThumbWait() {
  const waiting = new Map(); // img -> { src, since, wait, next, busy }
  let timer = null, busy = 0;

  const done = (img, src) => {
    waiting.delete(img);
    img.classList.remove('thumb-wait', 'thumb-none');
    if (src) img.src = src;
  };
  const near = (img) => {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.bottom > -300 && r.top < innerHeight + 300 && r.right > 0 && r.left < innerWidth;
  };
  const probe = (img, w) => {
    busy++; w.busy = true;
    const end = (ok) => {
      busy--; w.busy = false;
      if (waiting.get(img) !== w) return;
      if (ok) { done(img, w.src); img.classList.add('thumb-new'); return; }
      const t = Date.now();
      w.wait = Math.min(MAX, w.wait * 1.3);
      w.next = t + w.wait;
      if (t - w.since > LONG) img.classList.add('thumb-none');
    };
    const im = new Image();
    im.onload = () => end(true);
    im.onerror = () => end(false);
    im.src = w.src;
  };
  const tick = () => {
    timer = null;
    const t = Date.now();
    for (const [img, w] of waiting) {
      // given another picture meanwhile, or taken off the page: the address back, loads when shown again
      if (img.getAttribute('src') !== EMPTY) done(img);
      else if (!img.isConnected) done(img, w.src);
      else if (busy < PARALLEL && !w.busy && w.next <= t && !document.hidden && near(img)) probe(img, w);
    }
    if (waiting.size) timer = setTimeout(tick, 400);
  };
  document.addEventListener('error', (e) => {
    const img = e.target, src = img.tagName === 'IMG' && img.loading === 'lazy' && img.getAttribute('src');
    if (!src || !src.startsWith('/api/thumb/')) return;
    waiting.set(img, { src, since: Date.now(), wait: FIRST, next: Date.now() + FIRST, busy: false });
    img.classList.add('thumb-wait');
    img.src = EMPTY;
    timer ||= setTimeout(tick, 400);
  }, true);
}
