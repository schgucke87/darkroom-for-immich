// The timeline scrubber at the right of the library: years, hover, jump to a month that is not
// loaded yet (and back to the newest), scroll to a loaded one, drag, keyboard, hidden where it does not fit.
// Needs a fresh mock with MOCK_BULK=2400 MOCK_BULK_YEARS=4 (photos over four years).
// Usage: node tests/scrubber.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
const lib = () => page.evaluate(() => { const L = window.__darkroom.lib; return { anchor: L.anchor || null, n: L.items.length, dates: L.items.map((a) => a.date) }; });
const heads = () => page.$$eval('#grid .month-head', (l) => l.map((x) => x.dataset.month));
const loaded = () => page.waitForFunction(() => !window.__darkroom.lib.loading && !document.querySelector('#grid-more .spinner'), null, { timeout: 60000 });

const res = await (await fetch(base + '/api/timeline/months', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
const months = res.months;
ok(months.length === 49 && months[0].month === '2023-05' && months[1].month === '2022-12' && months.at(-1).month === '2019-01', 'months from Immich, newest first: ' + months.length);
ok(months[1].count === 50 && !res.approx, 'photos per month');
const f = await (await fetch(base + '/api/timeline/months', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filters: { from: '2021-01-01', to: '2021-12-31', kind: 'raw' } }) })).json();
ok(f.months.length === 12 && f.months.every((m) => m.month.startsWith('2021')) && f.approx, 'date filter narrows the months, other filters: approx');

await page.goto(base + '/');
await page.waitForSelector('#grid.timeline .cell img');
await page.waitForSelector('#scrubber:not(.hidden) .scrub-year');
ok(await page.evaluate(() => document.body.classList.contains('has-scrub')), 'scrubber shown in the timeline');
const years = await page.$$eval('.scrub-year', (l) => l.map((x) => x.textContent));
ok(['2023', '2022', '2021', '2020', '2019'].every((y) => years.includes(y)), 'year labels ' + years);
const box = await page.$eval('#scrubber', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const gw = await page.$eval('#grid-wrap', (e) => e.getBoundingClientRect().right);
ok(Math.abs(box.x + box.w - gw) < 2 && box.h > 600, 'at the right edge, full height');
// the photos run to the edge, under it; at rest the strip beside the grip lets clicks through to them
const cellRight = await page.$$eval('#grid .cell', (l) => Math.max(...l.map((c) => c.getBoundingClientRect().right)));
const gridRight = await page.$eval('#grid', (e) => e.getBoundingClientRect().right);
ok(gridRight > box.x + box.w - 20, 'photos run to the right edge ' + gridRight + ' / ' + (box.x + box.w));
const through = await page.evaluate(({ x, y0, h }) => {
  const g = document.querySelector('.scrub-now').getBoundingClientRect();
  const y = [y0 + h * 0.5, y0 + h * 0.8].find((v) => Math.abs(v - (g.top + g.height / 2)) > 60);
  const el = document.elementFromPoint(x, y);
  return { scrub: !!el?.closest('#scrubber'), grid: !!el?.closest('#grid-wrap'), grip: document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2)?.closest('#scrubber') != null };
}, { x: box.x + box.w / 2, y0: box.y, h: box.h });
ok(!through.scrub && through.grid && through.grip, 'at rest only the grip takes the pointer ' + JSON.stringify(through));
// a pointer on the grip opens it; then the whole strip answers
const wake = async () => {
  const g = await page.$eval('.scrub-now', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(g.x, g.y); await page.mouse.move(g.x, g.y + 1);
  await page.waitForFunction(() => document.querySelector('#scrubber').classList.contains('open'));
  await page.waitForTimeout(200); // it widens
};
// where each month sits (same sums as the scrubber)
const tops = [], hs = [];
{
  const H = box.h, n = months.length, total = months.reduce((s, m) => s + m.count, 0);
  const minH = Math.min(4, H / n), rest = H - minH * n;
  let y = 0;
  for (const m of months) { const hh = minH + rest * m.count / total; tops.push(y); hs.push(hh); y += hh; }
}
const yOf = (m) => { const i = months.findIndex((x) => x.month === m); return box.y + tops[i] + hs[i] / 2; };
ok(await page.$eval('.scrub-now', (e) => !e.classList.contains('hidden')) && await page.getAttribute('#scrubber', 'aria-valuetext') === 'Mai 2023', 'marks the month at the top');
// at rest only the grip: no scale, no label
await page.mouse.move(400, 500);
await page.waitForTimeout(400);
const rest = await page.evaluate(() => ({ marks: getComputedStyle(document.querySelector('.scrub-marks')).opacity, open: document.querySelector('#scrubber').classList.contains('open'),
  tip: document.querySelector('.scrub-tip').classList.contains('hidden'), grip: document.querySelector('.scrub-now').getBoundingClientRect().height }));
ok(rest.marks === '0' && !rest.open && rest.tip && rest.grip >= 24, 'at rest: only the grip ' + JSON.stringify(rest));

// hover: the month under the pointer
await wake();
await page.mouse.move(box.x + box.w / 2, yOf('2020-06'), { steps: 4 });
ok((await page.textContent('.scrub-tip')).trim() === 'Juni 2020' && await page.isVisible('.scrub-tip'), 'hover shows the month');
await page.screenshot({ path: `${out}/scrubber_hover.png` });

// click a month that is not loaded: photos from there on
await wake();
await page.mouse.click(box.x + box.w / 2, yOf('2020-06'));
await page.waitForFunction(() => window.__darkroom.lib.anchor === '2020-06');
await loaded();
let L = await lib();
ok((await heads())[0] === '2020-06', 'jumped: starts with June 2020 ' + (await heads()).slice(0, 2));
ok(L.dates.every((d) => d.slice(0, 7) <= '2020-06'), 'only that month and older');
ok(await page.isVisible('#scrub-newest') && (await page.textContent('#memories')).includes('Fotos ab Juni 2020'), 'bar: photos from June 2020, button to the newest');
ok(await page.$eval('#grid-wrap', (w) => w.scrollTop) < 5, 'at the top');
await page.screenshot({ path: `${out}/scrubber_jump.png` });

// scrolling moves the mark
const now0 = await page.$eval('.scrub-now', (e) => parseFloat(e.style.top));
await page.$eval('#grid-wrap', (w) => { w.scrollTop += document.querySelectorAll('#grid .month-head')[1].getBoundingClientRect().top - 50; });
await page.waitForFunction((t) => parseFloat(document.querySelector('.scrub-now').style.top) > t, now0);
ok(true, 'the mark follows the scrolling: ' + await page.getAttribute('#scrubber', 'aria-valuetext'));

// a loaded month: scrolled to, nothing loaded again
await page.$eval('#grid-wrap', (w) => { w.scrollTop = 0; });
const hs0 = await heads();
const target = hs0[2];
const n0 = (await lib()).n;
await wake();
await page.mouse.click(box.x + box.w / 2, yOf(target));
await page.waitForTimeout(300);
L = await lib();
const headTop = await page.$eval(`#grid .month-head[data-month="${target}"]`, (e) => e.getBoundingClientRect().top);
const barBottom = await page.$eval('#lib-top', (e) => e.getBoundingClientRect().bottom);
ok(L.anchor === '2020-06' && L.n >= n0 && headTop >= barBottom - 2 && headTop < barBottom + 40, `loaded month ${target}: scrolled under the bar (${Math.round(headTop)} / ${Math.round(barBottom)})`);

// drag: loads only where it is let go
await wake();
await page.mouse.move(box.x + box.w / 2, yOf('2022-03'));
await page.mouse.down();
await page.mouse.move(box.x + box.w / 2, yOf('2021-01'), { steps: 8 });
ok((await lib()).anchor === '2020-06', 'nothing loaded while dragging');
const dr = await page.evaluate(() => {
  const g = document.querySelector('.scrub-now').getBoundingClientRect(), t = document.querySelector('.scrub-tip').getBoundingClientRect();
  return { open: document.querySelector('#scrubber').classList.contains('open'), marks: getComputedStyle(document.querySelector('.scrub-marks')).opacity,
    gy: g.top + g.height / 2, ty: t.top + t.height / 2, tr: t.right, gl: g.left, text: document.querySelector('.scrub-tip').textContent, tipShown: !document.querySelector('.scrub-tip').classList.contains('hidden') };
});
ok(dr.open && dr.marks === '1', 'dragging: the scale shows');
ok(Math.abs(dr.gy - yOf('2021-01')) < 3 && Math.abs(dr.ty - dr.gy) < 3 && dr.tr <= dr.gl + 1 && dr.tipShown && dr.text === 'Januar 2021', 'the grip under the pointer, the label left of it: ' + dr.text);
await page.screenshot({ path: `${out}/scrubber_drag.png` });
await page.mouse.move(box.x + box.w / 2, yOf('2019-08'), { steps: 8 });
await page.mouse.up();
await page.waitForFunction(() => window.__darkroom.lib.anchor === '2019-08');
await loaded();
ok((await heads())[0] === '2019-08', 'drag: let go at August 2019');

// back to the newest
await page.click('#scrub-newest');
await page.waitForFunction(() => !window.__darkroom.lib.anchor);
await loaded();
ok((await heads())[0] === '2023-05' && !(await page.isVisible('#scrub-newest')), 'newest photos again');

// the newest month on the scrubber is the normal timeline too
await wake();
await page.mouse.click(box.x + box.w / 2, yOf('2019-03'));
await page.waitForFunction(() => window.__darkroom.lib.anchor === '2019-03');
await loaded();
await wake();
await page.mouse.click(box.x + box.w / 2, box.y + 1);
await page.waitForFunction(() => !window.__darkroom.lib.anchor);
await loaded();
ok((await heads())[0] === '2023-05', 'top of the scrubber: the newest');

// keyboard: Page Down = a year
await page.focus('#scrubber');
await page.keyboard.press('PageDown');
await page.waitForFunction(() => document.querySelector('#scrubber').getAttribute('aria-valuetext') === 'Dezember 2022');
await loaded();
ok((await heads()).includes('2022-12'), 'Page Down: December 2022');
await page.keyboard.press('PageDown');
await page.waitForFunction(() => document.querySelector('#scrubber').getAttribute('aria-valuetext') === 'Dezember 2021');
await loaded();
ok((await heads()).includes('2021-12'), 'Page Down again: December 2021');

// a new search/filter forgets the jump
await wake();
await page.mouse.click(box.x + box.w / 2, yOf('2020-02'));
await page.waitForFunction(() => window.__darkroom.lib.anchor === '2020-02');
await loaded();
await page.click('#view-switch [data-view="grid"]');
await page.waitForFunction(() => !document.querySelector('#grid').classList.contains('timeline'));
ok(await page.$eval('#scrubber', (e) => e.classList.contains('hidden')) && !(await page.evaluate(() => document.body.classList.contains('has-scrub'))), 'grid view: no scrubber');
await page.click('#view-switch [data-view="list"]');
await loaded();
ok(await page.$eval('#scrubber', (e) => e.classList.contains('hidden')), 'list view: no scrubber');
ok(!(await lib()).anchor, 'another view forgets the jump');
await page.click('#view-switch [data-view="timeline"]');
await page.waitForSelector('#scrubber:not(.hidden)');
await loaded();
ok((await heads())[0] === '2023-05', 'timeline again: from the newest');

// favourites: one month only – no scrubber
await page.click('#collections li[data-coll="fav"]');
await loaded();
await page.waitForTimeout(400);
ok(await page.$eval('#scrubber', (e) => e.classList.contains('hidden')), 'favourites (one month): no scrubber');
await page.click('#collections li[data-coll="fav"]');
await page.waitForSelector('#scrubber:not(.hidden)');
// a search (by relevance): no scrubber
await page.fill('#search', 'BULK_00');
await page.waitForFunction(() => document.querySelector('#scrubber').classList.contains('hidden'));
ok(true, 'search: no scrubber');
await page.fill('#search', '');
await page.waitForSelector('#scrubber:not(.hidden)');

// phone: narrow, there too
const ph = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
ph.on('pageerror', (e) => errs.push(e.message));
await ph.goto(base + '/');
await ph.waitForSelector('#scrubber:not(.hidden) .scrub-year');
const pb = await ph.$eval('#scrubber', (e) => { const r = e.getBoundingClientRect(), t = document.querySelector('#lib-top').getBoundingClientRect(), w = document.querySelector('#grid-wrap').getBoundingClientRect(); return { w: r.width, top: r.top >= t.bottom, bottom: r.bottom <= w.bottom }; });
ok(pb.w <= 40 && pb.top && pb.bottom, 'phone: narrow scrubber beside the photos ' + JSON.stringify(pb));
await ph.screenshot({ path: `${out}/scrubber_phone.png` });
// dragged with a finger: the label sits well left of the grip, clear of the finger
{
  const r = await ph.$eval('#scrubber', (e) => { const b = e.getBoundingClientRect(), g = e.querySelector('.scrub-now').getBoundingClientRect(); return { x: g.left + g.width / 2, g: g.top + g.height / 2, y: b.top + b.height * 0.4 }; });
  const cdp = await ph.context().newCDPSession(ph);
  const tp = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: r.x, y, radiusX: 20, radiusY: 20 }] });
  // a finger beside the grip scrolls the photos, it does not grab the scrubber
  ok(await ph.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest('#scrubber'), { x: r.x, y: r.y }), 'phone: beside the grip the photos take the touch');
  await tp('touchStart', r.g); await tp('touchMove', r.g + 30); await tp('touchMove', r.y); await ph.waitForTimeout(150);
  const fd = await ph.evaluate(() => {
    const s = document.querySelector('#scrubber'), g = s.querySelector('.scrub-now').getBoundingClientRect(), t = s.querySelector('.scrub-tip').getBoundingClientRect();
    return { finger: s.classList.contains('finger'), gap: g.left - t.right, ty: t.top + t.height / 2, gy: g.top + g.height / 2, shown: !s.querySelector('.scrub-tip').classList.contains('hidden') };
  });
  ok(fd.finger && fd.shown && fd.gap >= 50 && Math.abs(fd.ty - fd.gy) < 4, 'finger drag: label left of the finger ' + JSON.stringify(fd));
  await ph.screenshot({ path: `${out}/scrubber_finger.png` });
  await tp('touchEnd');
  await ph.waitForFunction(() => !document.querySelector('#scrubber').classList.contains('finger'));
  ok(true, 'finger drag ends: label back to normal');
}
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
