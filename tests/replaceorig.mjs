// "Original ersetzen" in the save menu: only rotated -> lossless (same file, new
// orientation tag), otherwise rendered; metadata moves along, the old original goes
// to the trash, back leads to the new photo. Needs a fresh mock.
// Usage: node tests/replaceorig.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const errs = [];
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => errs.push(e.message));
let dialogText = '';
page.on('dialog', (d) => { dialogText = d.message(); d.accept(); });
const editor = (id) => page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && window.__darkroom.recipe && (!id || window.__darkroom.id === id), id, { timeout: 30000 });
// small server render of a photo (to compare pixels)
const tile = (id, recipe) => page.evaluate(async ([id, recipe]) => {
  const r = await fetch(`/api/tile/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe, region: [0, 0, 1, 1], scale: 0.1 }) });
  const b = await createImageBitmap(await r.blob());
  const c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
  const x = c.getContext('2d'); x.drawImage(b, 0, 0);
  return { w: b.width, h: b.height, px: Array.from(x.getImageData(0, 0, b.width, b.height).data) };
}, [id, recipe]);
const diff = (a, b) => { if (a.w !== b.w || a.h !== b.h) return 999; let s = 0; for (let i = 0; i < a.px.length; i++) s += Math.abs(a.px[i] - b.px[i]); return s / a.px.length; };
const openMenu = async () => { await page.tap('#btn-save-more'); await page.waitForSelector('#save-menu:not(.hidden)'); };

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await page.waitForTimeout(1200);
const st0 = await state();
const jpg = Object.values(st0.assets).find((a) => a.originalFileName === 'PHONE_0003.jpg');
// favourite + description in Immich: must move to the new file
await fetch(`${mock}/api/assets/${jpg.id}`, { method: 'PUT', headers: H, body: JSON.stringify({ isFavorite: true, description: 'Ausflug', rating: 4 }) });
const size0 = st0.assets[jpg.id].size;
const alb = (await (await fetch(`${mock}/api/albums`, { headers: H })).json())[0];
await fetch(`${mock}/api/albums/${alb.id}/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: [jpg.id] }) });

// ---------------------------------------------------------------- rotated only: lossless
await page.locator(`#grid .cell[data-id="${jpg.id}"]`).tap();
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
await page.waitForTimeout(800);
await page.tap('#btn-view-edit');
await editor(jpg.id);
const recipe = await page.evaluate(() => { const S = window.__darkroom; S.recipe.geometry.rot = 1; return S.recipe; });
const expected = await tile(jpg.id, recipe);
await openMenu();
const item = await page.$eval('#btn-replace-original', (b) => ({ cls: b.className, dis: b.disabled, txt: b.textContent, color: getComputedStyle(b).color }));
ok(item.cls.includes('warn-item') && !item.dis && /verlustfrei/.test(item.txt), 'menu item "Original ersetzen", lossless hint: ' + item.txt);
const [r, g, b] = item.color.match(/\d+/g).map(Number);
ok(r > 200 && r > g + 60 && r > b + 60, 'item reddish ' + item.color);
await page.screenshot({ path: `${out}/replace_menu.png` });
await page.tap('#btn-replace-original');
await page.waitForFunction((old) => /^#\/edit\//.test(location.hash) && !location.hash.includes(old) && window.__darkroom.px && window.__darkroom.id !== old, jpg.id, { timeout: 30000 });
ok(/verlustfrei|Bit für Bit/.test(dialogText), 'confirmation explains the lossless case');
const nid = await page.evaluate(() => window.__darkroom.id);
await editor(nid);
const st1 = await state();
const na = st1.assets[nid], oa = st1.assets[jpg.id];
ok(oa.isTrashed && !na.isTrashed, 'old original in the trash, new one live');
ok(na.originalFileName === 'PHONE_0003.jpg', 'same file name');
ok(Math.abs(na.size - size0) < 2000, `lossless: same file size up to metadata (${size0} -> ${na.size})`);
ok(na.isFavorite && na.exifInfo.description === 'Ausflug' && na.exifInfo.rating === 4, 'favourite, description, rating moved along');
ok(na.albums.length > 0 && JSON.stringify(na.albums) === JSON.stringify(oa.albums), 'albums moved along ' + JSON.stringify(na.albums));
const got = await tile(nid, null);
ok(diff(expected, got) < 1.5, `new original looks like the rotated photo (${expected.w}x${expected.h} vs ${got.w}x${got.h}, diff ${diff(expected, got).toFixed(2)})`);
ok(await page.evaluate(() => window.__darkroom.recipe.geometry.rot === 0), 'editor starts from scratch on the new original');
// back: the viewer shows the new photo, then the library without the old one
await page.tap('#m-back');
await page.waitForFunction((id) => document.body.dataset.view === 'viewer' && location.hash === `#/view/${id}`, nid, { timeout: 10000 });
ok(true, 'back: viewer of the new original');
await page.tap('#m-back');
await page.waitForFunction(() => document.body.dataset.view === 'library');
await page.waitForSelector('#grid .cell img');
await page.waitForTimeout(800);
const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
ok(ids.includes(nid) && !ids.includes(jpg.id), 'library: new original instead of the old one');

// ---------------------------------------------------------------- other changes: rendered
await page.locator(`#grid .cell[data-id="${nid}"]`).tap();
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
await page.waitForTimeout(800);
await page.tap('#btn-view-edit');
await editor(nid);
await openMenu();
ok(await page.$eval('#btn-replace-original', (b) => b.disabled && /Nichts geändert/.test(b.textContent)), 'nothing changed: item disabled');
await page.tap('#btn-save-more');
const rec2 = await page.evaluate(() => { const S = window.__darkroom; S.recipe.exposure = 0.6; return S.recipe; });
const expected2 = await tile(nid, rec2);
await openMenu();
ok(await page.$eval('#btn-replace-original', (b) => !b.disabled && /Neu berechnet/.test(b.textContent)), 'other changes: "neu berechnet"');
await page.tap('#btn-replace-original');
await page.waitForFunction((old) => window.__darkroom.px && window.__darkroom.id !== old && location.hash.startsWith('#/edit/'), nid, { timeout: 60000 });
const nid2 = await page.evaluate(() => window.__darkroom.id);
await editor(nid2);
const st2 = await state();
ok(st2.assets[nid].isTrashed && st2.assets[nid2].originalFileName === 'PHONE_0003.jpg', 'rendered replacement uploaded, previous one trashed');
ok(diff(expected2, await tile(nid2, null)) < 3, 'rendered replacement looks like the edit');

// ---------------------------------------------------------------- not with saved versions
const cr2 = Object.values(st2.assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
const sv = await page.evaluate(async (id) => (await (await fetch(`/api/export/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { exposure: 0.2 }, mode: 'duplicate' }) })).json()), cr2.id);
ok(sv.ok, 'version saved for the RAW photo');
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.reload();
await editor(cr2.id);
await page.evaluate(() => { window.__darkroom.recipe.geometry.rot = 2; });
await openMenu();
ok(await page.$eval('#btn-replace-original', (b) => b.disabled && /Version/.test(b.textContent)), 'with saved versions: disabled, reason shown');
const api = await page.evaluate(async (id) => { const r = await fetch(`/api/replace-original/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { geometry: { rot: 2 } } }) }); return [r.status, (await r.json()).detail]; }, cr2.id);
ok(api[0] === 409 && /Versionen/.test(api[1]), 'server refuses too: ' + api.join(' '));
ok(!(await state()).assets[cr2.id].isTrashed, 'RAW original untouched');

ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
await browser.close();
