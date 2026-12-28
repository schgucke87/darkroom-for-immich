// Tiles and the version picker follow what happens in the background, without loading the library
// anew: "Auto verbessern" for several photos (drafts, saved), a version replaced, saving after leaving the editor.
// Usage: node tests/tilesfollow.mjs <outdir>   (fresh mock)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
let searches = 0;
page.on('dialog', (d) => d.accept());
page.on('request', (r) => { if (r.url().endsWith('/api/search')) searches++; });
const wait = (fn, arg, ms = 120000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const names = ['IMG_0001.CR2', 'PHONE_0003.jpg'];
const auto = async (cells, save, profile = 'Natürlich') => {
  await page.click('#btn-select');
  for (const id of cells) await page.click(`#grid .cell[data-id="${id}"]`);
  await page.click('#sel-auto');
  await page.waitForSelector('#bauto-profile');
  await page.selectOption('#bauto-profile', { label: profile });
  await page.check(save ? '#bauto-save' : '#bauto-draft');
  await page.click('#bauto-go');
};
await page.goto(base + '/');
await page.waitForSelector('.cell img');
const orig = await page.$$eval('#grid .cell', (cs, ns) => ns.map((n) => cs.find((c) => c.title === n).dataset.id), names);
const count = await page.$$eval('#grid .cell', (c) => c.length);
await page.waitForTimeout(1500);
searches = 0;

// ---- several photos, saved: the tiles become the new versions with their stack badge
await auto(orig, true);
ok(await wait((o) => o.every((id) => !document.querySelector(`#grid .cell[data-id="${id}"]`)) && document.querySelectorAll('#grid .cell .tags').length > 0 && !document.querySelector('#grid .saving-badge, #grid .task-badge'), orig), 'saved: the tiles are the new versions');
let st = await state();
const v1 = orig.map((id) => st.meta[`${id}:darkroom`].editId);
const tags = () => page.$$eval('#grid .cell', (cs, ids) => ids.map((i) => cs.find((c) => c.dataset.id === i)?.querySelector('.tags')?.textContent || null), v1);
ok((await tags()).every((t) => /▤ 2/.test(t || '') && !/Entwurf/.test(t)), 'badges: ' + JSON.stringify(await tags()));
ok(await page.$$eval('#grid .cell', (c) => c.length) === count && searches === 0, `same number of tiles, library not loaded again (${searches})`);
ok(await wait((ids) => ids.every((i) => { const im = document.querySelector(`#grid .cell[data-id="${i}"] img`); return im?.complete && im.naturalWidth; }), v1, 20000), 'with their pictures');
await page.screenshot({ path: `${out}/tilesfollow.png` });

// ---- drafts, now on tiles that are saved versions
await auto(v1, false, 'Schwarz-Weiß');
ok(await wait((ids) => ids.every((i) => /Entwurf/.test(document.querySelector(`#grid .cell[data-id="${i}"]`)?.textContent || '')), v1), 'drafts: marked on the versions\' tiles');

// ---- those drafts saved: each replaces its version, the tile follows again
await page.click('#btn-drafts-save');
ok(await wait((ids) => ids.every((i) => !document.querySelector(`#grid .cell[data-id="${i}"]`)) && !document.querySelector('#grid .tag.draft, #grid .saving-badge, #grid .task-badge'), v1) || await page.evaluate(() => !document.querySelector('#grid .tag.draft')), 'saved again: no draft badge left ' + JSON.stringify(await page.$$eval('#grid .cell', (cs) => cs.map((c) => [c.title, c.dataset.id.slice(0, 4), c.textContent]))));
st = await state();
const v2 = orig.map((id) => st.meta[`${id}:darkroom`].editId);
ok(await wait((ids) => ids.every((i) => document.querySelector(`#grid .cell[data-id="${i}"]`)), v2, 15000), 'the tiles stand for the current versions');

// ---- viewer -> editor -> back, saved in the background: the picker shows the new version by itself
await page.click('#btn-settings');
await page.evaluate(() => document.querySelectorAll('#modal details').forEach((d) => { d.open = true; }));
await page.locator('#modal label.check', { hasText: 'Beim Weiterschalten automatisch speichern' }).locator('input').check();
await page.waitForTimeout(1500); // (kept on the server too)
await page.keyboard.press('Escape');
await page.goto(base + '/'); await page.reload();
await page.waitForSelector('.cell img');
const nef = await page.$eval('.cell[title="DSC_0002.NEF"]', (c) => c.dataset.id);
await page.click(`#grid .cell[data-id="${nef}"]`);
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
ok(await page.isHidden('#v-vers'), 'viewer: no versions yet');
let last;
for (const k of [1, 2]) {
  await page.click('#btn-view-edit');
  await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 90000 });
  await page.waitForTimeout(k === 1 ? 500 : 4000); // (second time: the version's original loads first)
  if (k === 1) await page.locator('#presets li', { hasText: 'Schwarzweiß' }).click();
  else await page.evaluate(() => { const r = [...document.querySelectorAll('#panels .slider')].find((x) => /Belichtung/.test(x.textContent)).querySelector('input[type=range]'); r.value = '0.7'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(500);
  await page.click('#m-back').catch(() => page.evaluate(() => history.back()));
  await page.waitForFunction(() => document.body.dataset.view === 'viewer', null, { timeout: 20000 });
  let cur = last;
  for (let i = 0; i < 120 && cur === last; i++) { await page.waitForTimeout(500); cur = (await state()).meta[`${nef}:darkroom`]?.editId; }
  const good = cur !== last && await wait((c) => { const s = window.__darkroom; return s.vid === c && location.hash === `#/view/${c}` && s.vInfo?.family?.versions?.some((v) => v.editId === c); }, cur, 15000);
  last = cur;
  ok(good, `editor left (${k}): the viewer went on to the saved version, picker shown ${good ? '' : JSON.stringify(await page.evaluate(() => ({ h: location.hash, v: window.__darkroom.vid, f: window.__darkroom.vInfo?.family })))} ${cur}`);
  ok(await page.$eval('#v-vers', (b, c) => !!b.querySelector(`.vv-item[data-id="${c}"].current`), cur), 'picker marks it');
}
await page.screenshot({ path: `${out}/tilesfollow_viewer.png` });
ok(!errs.length, 'no page errors ' + errs.join('; '));
await browser.close();
