// Library views switched with buttons, the list view (columns, sorting by every column -
// loading every photo first -, hover preview, open, select) and the file size filter.
// Needs a fresh mock with MOCK_BULK=600 (more photos than one page).
// Usage: node tests/listview.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key' };
const st = await (await fetch(mock + '/mock/state', { headers: H })).json();
const assets = Object.values(st.assets).filter((a) => !a.isTrashed && a.type === 'IMAGE');
const total = assets.length;
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
const rows = () => page.$$eval('#grid .cell.row', (r) => r.map((x) => x.dataset.id));
const items = () => page.evaluate(() => window.__darkroom.lib.items.map((a) => a.id)); // in the list's order
const sizeOf = Object.fromEntries(assets.map((a) => [a.id, a.exifInfo.fileSizeInByte]));
const nameOf = Object.fromEntries(assets.map((a) => [a.id, a.originalFileName]));
const loaded = () => page.waitForFunction(() => !window.__darkroom.lib.loading && !document.querySelector('#grid-more .spinner'), null, { timeout: 60000 });

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
ok(await page.isVisible('#view-switch'), 'view buttons in the library bar');
ok(await page.$eval('#view-switch [data-view="timeline"]', (b) => b.classList.contains('active')), 'timeline active by default');
await page.click('#view-switch [data-view="grid"]');
await page.waitForFunction(() => document.querySelector('#grid').classList.contains('justified'));
ok(true, 'grid view');
// aspect ratio: original <-> square
ok(await page.getAttribute('#aspect-toggle', 'aria-pressed') === 'true', 'original aspect ratio by default');
await page.click('#aspect-toggle');
await page.waitForFunction(() => document.querySelector('#grid').classList.contains('square'));
const sq = await page.$eval('#grid .cell', (c) => { const r = c.getBoundingClientRect(); return Math.abs(r.width - r.height) < 2; });
ok(sq && await page.getAttribute('#aspect-toggle', 'aria-pressed') === 'false', 'square tiles');
ok(await page.evaluate(() => JSON.parse(localStorage.getItem('darkroom-settings')).libAspect) === false, 'remembered');
await page.click('#aspect-toggle');
await page.waitForFunction(() => document.querySelector('#grid').classList.contains('justified'));
ok(true, 'original again');

// ---------------------------------------------------------------- the list
await page.click('#view-switch [data-view="list"]');
await page.waitForSelector('#grid.list .list-head');
await page.waitForSelector('#grid .cell.row');
await loaded();
ok(await page.$eval('body', (b) => b.classList.contains('lib-list')) && !(await page.isVisible('#thumb-size')) && !(await page.isVisible('#aspect-toggle')), 'list: size slider and aspect button hidden');
const cr2 = assets.find((a) => a.originalFileName === 'IMG_0001.CR2');
const r0 = await page.$eval(`#grid .row[data-id="${cr2.id}"]`, (r) => r.innerText);
ok(/IMG_0001\.CR2/.test(r0) && /Canon EOS 5D/.test(r0) && /EF24-105/.test(r0) && /MB|kB/.test(r0) && /f\/4/.test(r0) && /CR2/.test(r0), 'row with name, camera, lens, size, exposure: ' + r0.replace(/\s+/g, ' '));
const first = (await rows()).length;
ok(first >= 250 && first < total, `first page only (${first} of ${total})`);
await page.screenshot({ path: `${out}/listview.png` });

ok(/5202 × 3464/.test(r0) && /\b18,0\b/.test(r0), 'pixels and megapixels');
// sorting by size needs every photo: loaded on, then sorted
await page.click('.list-head [data-sort="size"]');
await page.waitForFunction((n) => window.__darkroom.lib.items.length === n && !window.__darkroom.lib.next && document.querySelector('#grid .cell.row'), total, { timeout: 60000 });
ok(JSON.stringify(await rows()) === JSON.stringify((await items()).slice(0, 300)), 'rows made in chunks: the first 300');
await page.evaluate(() => { const w = document.querySelector('#grid-wrap'); w.scrollTop = w.scrollHeight; });
await page.waitForFunction(() => document.querySelectorAll('#grid .cell.row').length > 300);
ok(true, 'scrolling down: more rows');
let ids = await items();
const sizes = ids.map((i) => sizeOf[i]);
ok(sizes.every((s, i) => !i || sizes[i - 1] >= s), 'size: biggest first over all photos');
ok(sizes[0] === Math.max(...Object.values(sizeOf)), 'the biggest file on top');
ok(/▼/.test(await page.textContent('.list-head [data-sort="size"]')), 'arrow at the sorted column');
await page.click('.list-head [data-sort="size"]');
ids = await items();
ok(sizeOf[ids[0]] === Math.min(...Object.values(sizeOf)) && ids.length === total && (await rows())[0] === ids[0], 'size again: smallest first');
await page.click('.list-head [data-sort="mp"]');
ids = await rows();
const px = await page.$$eval('#grid .cell.row .c-mp', (l) => l.map((x) => parseFloat(x.textContent.replace(',', '.')) || 0));
ok(px.length === 300 && px[0] >= 18 && px.every((p, i) => !i || px[i - 1] >= p), 'megapixels: most first ' + px.slice(0, 3));
await page.click('.list-head [data-sort="name"]');
ids = await items();
const names = ids.map((i) => nameOf[i]);
ok(names[0] === 'BULK_0000.CR2' && names[names.length - 1] === 'PHONE_0003.jpg', 'name: A-Z ' + names[0] + ' … ' + names[names.length - 1]);
// the viewer follows the list's order
await page.click(`#grid .row[data-id="${ids[1]}"] .c-name`);
await page.waitForFunction((id) => location.hash === `#/view/${id}`, ids[1]);
await page.keyboard.press('ArrowRight');
await page.waitForFunction((id) => location.hash === `#/view/${id}`, ids[2], { timeout: 10000 }).catch(() => null);
ok(await page.evaluate(() => location.hash) === `#/view/${ids[2]}`, 'next photo in the viewer = next row');
await page.goBack();
await page.waitForSelector('#grid .cell.row');
// date: Immich's order, both ways
await page.click('.list-head [data-sort="date"]');
await loaded();
await page.click('.list-head [data-sort="date"]');
await loaded();
await page.waitForSelector('#grid .cell.row');
ids = await items();
const dates = ids.map((i) => st.assets[i].fileCreatedAt);
ok(dates.every((d, i) => !i || dates[i - 1] <= d) && ids.length === total, 'date: oldest first (all loaded: sorted here)');
ok(await page.evaluate(() => JSON.parse(localStorage.getItem('darkroom-list-sort')).dir) === 'asc', 'sort remembered');

// hover: big picture
await page.hover(`#grid .row[data-id="${ids[0]}"] .c-thumb img`);
await page.waitForSelector('#imp-pop', { timeout: 3000 }).catch(() => null);
ok(!!(await page.$('#imp-pop img')), 'hover on the thumbnail: big picture');
await page.mouse.move(800, 5);

// select
await page.click('#btn-select');
await page.click(`#grid .row[data-id="${ids[0]}"]`);
await page.click(`#grid .row[data-id="${ids[3]}"]`, { modifiers: ['Shift'] });
ok((await page.$$('#grid .row.picked')).length === 4, 'pick rows (Shift: a range)');
await page.click('#btn-select');

// ---------------------------------------------------------------- file size filter
const big = Math.max(...Object.values(sizeOf));
const thr = (big / 1e6) * 0.5;
await page.click('#btn-filter');
await page.fill('#flt-sizeMin', String(+thr.toFixed(3)));
await page.press('#flt-sizeMin', 'Tab');
await page.waitForFunction(() => /MB/.test(document.querySelector('#filter-sum').textContent));
await loaded();
ids = await rows();
const want = assets.filter((a) => a.exifInfo.fileSizeInByte >= thr * 1e6).length;
ok(ids.length === want && ids.every((i) => sizeOf[i] >= thr * 1e6), `size filter: ${ids.length} of ${want} big files`);
ok(/ab [\d.]+ MB/.test(await page.textContent('#filter-sum')), 'filter summary: ' + await page.textContent('#filter-sum'));
await page.fill('#flt-sizeMax', String(+(thr * 0.9).toFixed(3)));
await page.press('#flt-sizeMax', 'Tab');
await page.waitForFunction(() => /–/.test(document.querySelector('#filter-sum').textContent));
await loaded();
ok((await rows()).length === 0, 'min above max: nothing');
await page.click('#filter-sum .clear');
await loaded();
ok(!(await page.textContent('#filter-sum')).trim() && (await rows()).length > 0, 'filters reset');
await page.screenshot({ path: `${out}/listview_filter.png` });

// back to the timeline: date order again
await page.click('#view-switch [data-view="timeline"]');
await page.waitForSelector('#grid.timeline .day');
ok(!(await page.$('#grid .row')), 'timeline again');

// phone: no list button
const ph = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
await ph.goto(base + '/');
await ph.waitForSelector('#grid .cell img');
ok(!(await ph.isVisible('#view-switch .vs-list')), 'phone: no list view');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
