// Version picker in the viewer: thumbnails of the original and its saved versions,
// switching, collapsing, deleting a version. Needs a fresh mock.
// Usage: node tests/viewerversions.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const watch = (page) => { page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); }); };
const shown = (page) => page.waitForFunction(() => document.body.dataset.view === 'viewer' && document.querySelector('#v-img').dataset.id === location.hash.split('/')[2]
  && !document.querySelector('#v-img').classList.contains('loading') && document.querySelector('#v-img').naturalWidth > 0);
const picker = (page, n) => page.waitForFunction((n) => {
  const b = document.querySelector('#v-vers');
  return b && !b.classList.contains('hidden') && (n == null || b.querySelectorAll('.vv-item').length === n);
}, n, { timeout: 15000 });
// save versions of a photo through the API (like the editor does)
const save = (page, id, exposure) => page.evaluate(async ([id, exposure]) => {
  const r = await fetch(`/api/export/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipe: { exposure }, mode: 'duplicate', stack: true }) });
  return r.json();
}, [id, exposure]);

// ---------------------------------------------------------------- desktop
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  watch(page);
  page.on('dialog', (d) => d.accept());
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell img');
  const orig = await page.getAttribute('.cell[title="IMG_0001.CR2"]', 'data-id');
  // a photo without versions: no picker
  await page.click('.cell[title="IMG_0001.CR2"]');
  await shown(page);
  await page.waitForTimeout(800);
  ok(await page.isHidden('#v-vers'), 'no picker without saved versions');
  const r1 = await save(page, orig, 0.5), r2 = await save(page, orig, -0.5), r3 = await save(page, orig, 1);
  ok(r1.ok && r2.ok && r3.ok, 'three versions saved');
  const [e1, e2, e3] = [r1.editId, r2.editId, r3.editId];
  await page.goto(base + `/#/view/${orig}`);
  await page.reload();
  await picker(page, 4);
  await shown(page);
  const items = await page.$$eval('#v-vers .vv-item', (bs) => bs.map((b) => [b.dataset.id, b.textContent, b.classList.contains('current')]));
  ok(items[0][0] === orig && items[0][1].startsWith('Original') && items[0][2], 'original first, marked as shown');
  ok(items.slice(1).map((x) => x[0]).join() === [e1, e2, e3].join() && /Version 2/.test(items[2][1]), 'versions in order with names');
  ok(await page.waitForFunction(() => [...document.querySelectorAll('#v-vers .vv-item img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10000 }).then(() => true, () => false), 'thumbnails loaded');
  ok(await page.$$eval('#v-vers .vv-del', (d) => d.length) === 3, 'delete buttons on the versions only');
  await page.screenshot({ path: `${out}/viewer_versions.png` });
  // switch to version 2 (the history is not filled)
  const hl = await page.evaluate(() => history.length);
  await page.click(`#v-vers .vv-item[data-id="${e2}"]`);
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, e2), 'click shows that version');
  await picker(page, 4);
  await page.waitForFunction((id) => document.querySelector('#v-vers .vv-item.current')?.dataset.id === id, e2);
  ok(true, 'picker marks the shown version');
  ok(await page.evaluate((n) => history.length === n, hl), 'switching versions replaces the history entry');
  ok(await page.evaluate(() => /Version 2/.test(document.querySelector('#v-badge').textContent)), 'badge: Version 2');
  // the arrows still go through the library from here
  // collapse: remembered
  await page.click('#v-vers-head');
  ok(await page.evaluate(() => document.querySelector('#v-vers').classList.contains('collapsed') && getComputedStyle(document.querySelector('#v-vers-strip')).display === 'none'), 'collapsed');
  ok(/Version 2/.test(await page.textContent('#v-vers-title')), 'collapsed head names the shown version: ' + await page.textContent('#v-vers-title'));
  await page.screenshot({ path: `${out}/viewer_versions_collapsed.png` });
  await page.reload();
  await picker(page);
  ok(await page.evaluate(() => document.querySelector('#v-vers').classList.contains('collapsed')), 'stays collapsed after reloading');
  await page.click('#v-vers-head');
  await picker(page, 4);
  // clicking in the picker does not move / zoom the photo
  const tf0 = await page.$eval('#v-img', (i) => i.style.transform);
  await page.dblclick('#v-vers .vv-item.current .vv-label');
  ok(await page.$eval('#v-img', (i) => i.style.transform) === tf0, 'double click on the picker does not zoom');
  // delete the version being shown -> the newest remaining one is shown
  await page.hover(`#v-vers .vv-item[data-id="${e2}"]`);
  await page.click(`#v-vers .vv-cell:has(.vv-item[data-id="${e2}"]) .vv-del`);
  await page.waitForFunction((id) => location.hash === `#/view/${id}`, e3);
  await shown(page);
  await picker(page, 3);
  ok(true, 'deleted the shown version: newest remaining version shown, 3 left');
  ok(await page.evaluate(() => /gelöscht/.test(document.querySelector('#toasts, .toasts, body').textContent)), 'toast');
  const st = await page.evaluate(async (id) => (await (await fetch(`/api/exif/${id}`)).json()).family, orig);
  ok(st.versions.map((v) => v.editId).join() === [e1, e3].join(), 'server: version 2 gone');
  // delete another one (not shown) -> picker updates in place
  await page.click(`#v-vers .vv-cell:has(.vv-item[data-id="${e1}"]) .vv-del`);
  await picker(page, 2);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, e3), 'deleting another version keeps the shown one');
  // the last one -> the original, no picker
  await page.click(`#v-vers .vv-cell:has(.vv-item[data-id="${e3}"]) .vv-del`);
  await page.waitForFunction((id) => location.hash === `#/view/${id}`, orig);
  await shown(page);
  await page.waitForTimeout(800);
  ok(await page.isHidden('#v-vers'), 'all versions deleted: back on the original, no picker');
  // back -> library shows the original
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.body.dataset.view === 'library');
  await page.waitForSelector('#grid .cell img');
  await page.waitForTimeout(800);
  const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
  ok(ids.includes(orig) && ![e1, e2, e3].some((e) => ids.includes(e)), 'library: original only');
  await page.close();
}

// ---------------------------------------------------------------- phone
{
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  watch(page);
  page.on('dialog', (d) => d.accept());
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell img');
  await page.waitForTimeout(1200);
  const orig = await page.evaluate(() => document.querySelectorAll('#grid .cell')[1].dataset.id);
  const r1 = await save(page, orig, 0.7), r2 = await save(page, orig, -0.7);
  await page.goto(base + `/#/view/${orig}`);
  await picker(page);
  await shown(page);
  // remembered from the desktop part? (another browser context: open by default)
  ok(!(await page.evaluate(() => document.querySelector('#v-vers').classList.contains('collapsed'))), 'phone: picker open');
  await picker(page, 3);
  const box = await page.$eval('#v-vers', (b) => { const r = b.getBoundingClientRect(); return [r.left, r.right, r.bottom, innerWidth, innerHeight]; });
  ok(box[0] >= 0 && box[1] <= box[3] && box[2] <= box[4], 'phone: picker inside the screen');
  await page.screenshot({ path: `${out}/viewer_versions_phone.png` });
  await page.tap(`#v-vers .vv-item[data-id="${r2.editId}"]`);
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, r2.editId), 'phone: tap shows the version');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.vv-del')).opacity > 0.5), 'phone: delete buttons visible without hover');
  await page.tap(`#v-vers .vv-cell:has(.vv-item[data-id="${r2.editId}"]) .vv-del`);
  await page.waitForFunction((id) => location.hash === `#/view/${id}`, r1.editId);
  await picker(page, 2);
  ok(true, 'phone: deleted the shown version, the other one shown');
  await page.tap('#v-vers-head');
  ok(await page.evaluate(() => document.querySelector('#v-vers').classList.contains('collapsed')), 'phone: collapsed by tapping');
  await ctx.close();
}
ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
await browser.close();
