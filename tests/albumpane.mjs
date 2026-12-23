// Albums beside the photos (computer): drag photos onto an album (one, all ticked ones), new album,
// undo, "Nur Fotos ohne Album" (placed photos leave the overview, loading on misses none), phone.
// Usage: node tests/albumpane.mjs <outdir>   (fresh mock with MOCK_BULK=600)
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const inAlbum = async (n) => Object.values((await state()).assets).filter((a) => a.albums.includes(n)).map((a) => a.id);
const mk = async (albumName) => (await (await fetch(mock + '/api/albums', { method: 'POST', headers: H, body: JSON.stringify({ albumName, assetIds: [] }) })).json()).id;
const A = await mk('Berge'), B = await mk('Bucht');
for (let i = 0; i < 40; i++) await mk(`Weiteres ${i}`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
ok(await page.isHidden('#album-pane'), 'closed at first');
await page.click('#pane-toggle');
await page.waitForSelector('#album-pane .pane-tile');
const box = async (s) => page.$eval(s, (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
const gw = await box('#grid-wrap'), pn = await box('#album-pane');
ok(gw.r <= pn.l + 1 && pn.r === 1500 && gw.r - gw.l > 600, 'photos left, albums right');
if (await page.isVisible('#scrubber')) ok((await box('#scrubber')).r <= pn.l + 1, 'the timeline scrubber stays beside the photos');
const nth = (n) => page.$$eval('#grid .cell', (c, i) => c[i].dataset.id, n);
const cells = () => page.$$eval('#grid .cell', (c) => c.map((x) => x.dataset.id));
const toast = async (re) => { try { await page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#toast').textContent), re, { timeout: 25000 }); } catch { await page.screenshot({ path: `${out}/albumpane-fail.png` }); throw new Error(`no "${re}", but: ${await page.textContent('#toast')}`); } };
const mid = (s) => page.$eval(s, (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
const hold = async (id, to) => {
  await page.$eval(`#grid .cell[data-id="${id}"]`, (c) => c.scrollIntoView({ block: 'center' }));
  const [x, y] = await mid(`#grid .cell[data-id="${id}"]`), [u, v] = await mid(to);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 20, y + 5); await page.mouse.move(u, v, { steps: 5 });
};
const drag = async (id, to) => { await hold(id, to); await page.mouse.up(); };
const tileA = `.pane-tile[data-album="${A}"]`, tileB = `.pane-tile[data-album="${B}"]`;

// ---- one photo
const p0 = await nth(0);
await hold(p0, tileA);
ok(await page.$eval(tileA, (t) => t.classList.contains('drop')) && /Berge/.test(await page.textContent('.dg-label')), 'the album under the mouse is marked, its name at the photo');
await page.mouse.up();
await toast('1 Foto in „Berge“');
ok((await inAlbum('Berge')).join() === p0, 'dropped: the photo is in the album');
ok(await page.evaluate(() => document.body.dataset.view === 'library' && !location.hash.includes('view')) && !(await page.$('.drag-ghost')), 'no photo opened by the release');
await page.waitForFunction((s) => /^1 Foto$/.test(document.querySelector(s + ' .pt-count').textContent), tileA);
ok(true, 'the count at the album follows');
await page.click('.toast-act');
await toast('wieder aus „Berge“');
ok(!(await inAlbum('Berge')).length, 'undo takes it out');

// ---- all ticked ones, one already in the album: undo leaves that one
await drag(p0, tileA);
await toast('1 Foto in „Berge“');
const ids = (await cells()).slice(0, 4);
for (const i of ids) await page.click(`#grid .cell[data-id="${i}"]`, { modifiers: ['Control'] });
await hold(ids[2], tileA);
ok(await page.textContent('.dg-n') === '4', 'a ticked photo takes all ticked ones along');
await page.screenshot({ path: `${out}/albumpane.png` });
await page.mouse.up();
await toast('3 Fotos in „Berge“ \\(1 war schon drin\\)');
ok((await inAlbum('Berge')).length === 4 && !(await page.$('#grid .cell.picked')), 'all four in the album, ticks gone');
await page.click('.toast-act');
await toast('wieder aus');
ok((await inAlbum('Berge')).join() === p0, 'undo: only the ones just added');

// ---- an unticked photo goes alone; Escape and a drop beside do nothing
await page.click(`#grid .cell[data-id="${ids[0]}"]`);
await drag(ids[3], tileB);
await toast('1 Foto in „Bucht“');
ok((await inAlbum('Bucht')).join() === ids[3] && await page.$eval(`#grid .cell[data-id="${ids[0]}"]`, (c) => c.classList.contains('picked')), 'an unticked photo goes alone, the ticks stay');
await hold(ids[1], tileB);
await page.keyboard.press('Escape');
await page.mouse.up();
await drag(ids[1], '#pane-search');
await page.waitForTimeout(300);
ok((await inAlbum('Bucht')).length === 1 && !(await page.$('body.dragging-photos')), 'Escape and a drop beside: nothing');
// the wheel scrolls the albums while something is held; the edge does too
await hold(ids[1], tileA);
await page.mouse.wheel(0, 400);
await page.waitForFunction(() => document.querySelector('#pane-albums').scrollTop > 100);
const pb = await box('#pane-albums');
const st0 = await page.$eval('#pane-albums', (e) => e.scrollTop);
await page.mouse.move((pb.l + pb.r) / 2, pb.b - 5);
await page.waitForFunction((s) => document.querySelector('#pane-albums').scrollTop > s + 50, st0);
ok(true, 'albums scroll while dragging (wheel and edge)');
await page.keyboard.press('Escape'); await page.mouse.up();
await page.$eval('#pane-albums', (e) => { e.scrollTop = 0; });

// ---- the + at an album, the list at the left, a new album
await page.hover(tileB);
await page.click(tileB + ' .pt-add');
await toast('1 Foto in „Bucht“');
ok((await inAlbum('Bucht')).includes(ids[0]), '+ at the album: the ticked ones');
await page.click('#btn-select');
await page.fill('#side-album-search', 'berge');
await drag(ids[1], `#albums li[data-album="${A}"]`);
await toast('1 Foto in „Berge“');
ok((await inAlbum('Berge')).includes(ids[1]), 'the list at the left takes photos too');
await page.fill('#side-album-search', '');
await drag(ids[2], '#pane-new');
await page.fill('#pane-new-name', 'Ganz neu');
await page.keyboard.press('Enter');
await toast('Album „Ganz neu“ mit 1 Foto angelegt');
ok((await inAlbum('Ganz neu')).join() === ids[2], 'dropped on "Neues Album"');
await page.fill('#pane-search', 'ganz');
await page.waitForFunction(() => document.querySelectorAll('.pane-tile').length === 1);
ok(true, 'search in the pane');
await page.fill('#pane-search', '');

// ---- the albums' filter in the pane, apart from the one in the Alben tab
await page.click('#pane-filter');
await page.fill('#pf-min', '1');
await page.waitForFunction(() => document.querySelectorAll('.pane-tile').length === 4);
ok(await page.textContent('#pane-count') === '4 von 44' && await page.textContent('#pane-filter-count') === '1' && await page.isHidden('#alb-filter-count'), 'filter: albums with photos only: ' + await page.textContent('#pane-count'));
await page.screenshot({ path: `${out}/albumpane-filter.png` });
ok((await box('#pane-search')).r - (await box('#pane-search')).l > 180, 'the search keeps its room beside the filter');
await page.fill('#pf-min', '999');
await page.click('.pane-none button');
await page.waitForFunction(() => document.querySelectorAll('.pane-tile').length === 44);
await page.click('#pane-filter');
ok(await page.isHidden('#pane-filter-panel') && await page.isHidden('#pane-filter-count'), 'nothing found: reset from there');

// ---- sorting by number of photos
const counts = () => page.$$eval('.pane-tile .pt-count', (x) => x.map((e) => parseInt(e.textContent, 10)));
await page.selectOption('#pane-sort', 'most');
let c = await counts();
ok(c[0] === 2 && c.every((n, i) => !i || n <= c[i - 1]), 'sorted: most photos first');
await page.selectOption('#pane-sort', 'least');
c = await counts();
ok(c[0] === 0 && c.every((n, i) => !i || n >= c[i - 1]), 'sorted: fewest first');
await page.selectOption('#pane-sort', 'name');

// ---- a refused photo (no right): said so
await fetch(mock + '/mock/albums', { method: 'PUT', headers: H, body: JSON.stringify({ skip: [ids[3]] }) });
await drag(ids[3], tileA);
await toast('1 Foto nahm Immich nicht');
await fetch(mock + '/mock/albums', { method: 'PUT', headers: H, body: JSON.stringify({ skip: [] }) });
ok(true, 'refused by Immich: said so');

// ---- only photos in no album: placed ones leave, the rest comes complete when scrolling
await page.check('#pane-unsorted');
await page.waitForFunction((i) => !document.querySelector(`#grid .cell[data-id="${i}"]`) && document.querySelectorAll('#grid .cell').length > 100, p0);
const first = await cells();
const take = first.slice(0, 30);
await page.click(`#grid .cell[data-id="${take[0]}"]`, { modifiers: ['Control'] });
await page.click(`#grid .cell[data-id="${take[29]}"]`, { modifiers: ['Shift'] });
await page.$eval('#grid-wrap', (e) => { e.scrollTop = 0; });
await drag(take[0], tileB);
await toast('30 Fotos in „Bucht“');
let now = await cells();
ok(!now.some((i) => take.includes(i)) && now[0] === first[30], 'placed ones are gone from the overview at once');
await page.click('.toast-act');
await toast('wieder aus „Bucht“');
now = await cells();
ok(take.every((i, k) => now[k] === i), 'undo: back in their place');
await page.click(`#grid .cell[data-id="${take[0]}"]`);
await page.click(`#grid .cell[data-id="${take[29]}"]`, { modifiers: ['Shift'] });
await page.$eval('#grid-wrap', (e) => { e.scrollTop = 0; });
await drag(take[0], tileB);
await toast('30 Fotos in „Bucht“');
await page.click('#btn-select');
await page.waitForFunction(() => { const w = document.querySelector('#grid-wrap'); w.scrollTop = w.scrollHeight; return /^\d+ Fotos$/.test(document.querySelector('#grid-more').textContent); }, null, { timeout: 60000, polling: 200 });
const st = await state(), all = new Set(await cells());
const want = Object.values(st.assets).filter((a) => !a.isTrashed && !a.albums.length && a.visibility !== 'hidden');
const missing = want.filter((a) => !all.has(a.id) && !(a.stackId || a.stack));
ok(want.length > 500 && !missing.length && all.size === (await cells()).length, `loading on misses none, shows none twice: ${all.size} of ${want.length}`);

// ---- width, kept after a reload; inside an album its tile is no target
await page.uncheck('#pane-unsorted');
const g = await mid('#pane-grip');
await page.mouse.move(g[0], g[1]); await page.mouse.down(); await page.mouse.move(g[0] - 120, g[1], { steps: 4 }); await page.mouse.up();
const w1 = (await box('#album-pane')).l;
await page.reload();
await page.waitForSelector('.pane-tile');
ok(Math.abs((await box('#album-pane')).l - w1) < 2 && w1 < pn.l - 80, 'width and pane kept after a reload');
await page.click(tileB + ' .pt-open');
await page.waitForFunction((i) => location.hash === '#/album/' + i && document.querySelector('.pane-tile.here')?.dataset.album === i, B);
await page.waitForFunction(() => document.querySelectorAll('#grid .cell').length === 32);
ok(await page.isDisabled('#pane-unsorted'), 'a click opens the album on the left');
await hold(await nth(0), tileB);
ok(!(await page.$('.pane-tile.drop')), 'the open album itself is no target');
await page.mouse.up();
await page.screenshot({ path: `${out}/albumpane-album.png` });
// ---- the pane as a list: like the Alben tab
await page.click('#pane-view-switch [data-pview=list]');
await page.waitForSelector('#pane-albums .al-row');
const rowOf = (i) => `#pane-albums .al-row[data-album="${i}"]`;
await page.click('#pane-albums .al-head [data-sort=count]');
ok(await page.$eval('#pane-albums .al-row', (r) => r.dataset.album) === B, 'list: sorted by the number of photos');
await page.click('#pane-albums .al-head [data-sort=name]');
const fits = await page.$eval('#pane-albums', (e) => e.scrollWidth <= e.clientWidth + 1);
ok(fits && await page.isHidden('#pane-sort'), 'list fits the pane');
const x1 = await nth(1);
await drag(x1, rowOf(A));
await toast('1 Foto in „Berge“');
ok((await inAlbum('Berge')).includes(x1), 'a photo dropped on a row');
await page.click(rowOf(A) + ' input');
ok(await page.isEnabled('#pal-rename') && await page.isHidden('#alb-bar'), 'ticked: the pane has its own action bar');
await page.click('#pal-rename');
await page.fill('#alb-name', 'Berge 2024');
await page.keyboard.press('Enter');
await page.waitForFunction((s) => document.querySelector(s + ' .al-open').textContent === 'Berge 2024', rowOf(A));
ok(await page.isVisible('#grid .cell'), 'renamed, the photos stay beside');
await page.fill('#pane-search', 'weiteres 1');
await page.waitForFunction(() => document.querySelectorAll('#pane-albums .al-row').length === 11);
await page.check('#pal-all');
await page.screenshot({ path: `${out}/albumpane-list.png` });
await page.click('#pal-delete');
await page.click('#alb-ok');
await toast('11 Alben gelöscht');
await page.fill('#pane-search', '');
await page.waitForFunction(() => document.querySelectorAll('#pane-albums .al-row').length === 33);
ok(page.url().endsWith('#/album/' + B) && await page.isHidden('#pal-bar'), '11 deleted, the open album still open');
// the open album is merged into another one: the photos follow
await page.click(rowOf(A) + ' input'); await page.click(rowOf(B) + ' input');
await page.click('#pal-merge');
await page.click(`input[name=alb-target][value="${A}"]`);
await page.click('#alb-ok');
await page.waitForFunction((i) => location.hash === '#/album/' + i, A);
const merged = (await inAlbum('Berge 2024')).length;
await page.waitForFunction((n) => document.querySelectorAll('#grid .cell').length === n, merged);
ok(merged >= 33, 'the open album was merged: the photos show the target, ' + merged);
// wide pane: all columns
const g2 = await mid('#pane-grip');
await page.mouse.move(g2[0], g2[1]); await page.mouse.down(); await page.mouse.move(g2[0] - 300, g2[1], { steps: 4 }); await page.mouse.up();
ok(await page.isVisible('#pane-albums .al-row .al-upd'), 'wide: all columns');
ok((await box('#btn-select')).r <= (await box('#album-pane')).l, 'the buttons above the photos stay reachable');
await page.screenshot({ path: `${out}/albumpane-wide.png` });
await page.dblclick('#pane-grip');
await page.click('#pane-view-switch [data-pview=grid]');
await page.waitForSelector('.pane-tile');
// list view
await page.goto(base + '/#/');
await page.click('#view-switch [data-view=list]');
await page.waitForSelector('#grid .cell.row');
const row = await nth(60);
await drag(row, tileA);
await toast('in „Berge 2024“');
ok((await inAlbum('Berge 2024')).includes(row), 'from the list view too');
await page.click('#pane-close');
ok(await page.isHidden('#album-pane'), 'closed again');
await page.close();

const m = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
m.on('pageerror', (e) => errs.push(e.message));
await m.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2, albumPane: true })); });
await m.goto(base + '/');
await m.waitForSelector('#grid .cell');
ok(await m.isHidden('#album-pane') && await m.isHidden('#pane-toggle'), 'phone: no second pane');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
