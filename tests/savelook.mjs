// Leaving the editor while the photo is still being saved: the tile and the viewer show the edited
// picture at once (with "Speichert…"), never the old one; until Immich has made its thumbnail of
// the new version, Darkroom hands out its own (not kept by the browser).
// Usage: node tests/savelook.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const MH = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const ready = () => page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 90000 });
const state = async () => (await fetch(mock + '/mock/state', { headers: MH })).json();
// how colourful a picture is (0 = grey)
const colour = (sel) => page.$eval(sel, async (img) => {
  if (!img.complete || !img.naturalWidth) await new Promise((r) => { img.onload = r; img.onerror = r; });
  const c = document.createElement('canvas'); c.width = 48; c.height = 48;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0, 48, 48);
  const d = x.getImageData(0, 0, 48, 48).data; let s = 0;
  for (let i = 0; i < d.length; i += 4) s += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  return s / (d.length / 4);
});
const colourOf = async (url) => page.evaluate(async (u) => {
  const img = new Image(); img.src = u; await img.decode();
  const c = document.createElement('canvas'); c.width = 48; c.height = 48;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0, 48, 48);
  const d = x.getImageData(0, 0, 48, 48).data; let s = 0;
  for (let i = 0; i < d.length; i += 4) s += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  return s / (d.length / 4);
}, url);

// Immich makes no thumbnails for new uploads for now
await fetch(mock + '/mock/thumbs', { method: 'POST', headers: MH, body: JSON.stringify({ missing: true }) });
await page.goto(base + '/');
await page.waitForSelector('.cell img');
// a colourful photo (the JPEG from the phone)
const id = await page.$$eval('.cell', (cs) => cs.find((c) => /PHONE|\.jpe?g$/i.test(c.title))?.dataset.id || cs[0].dataset.id);
const sel = `#grid .cell[data-id="${id}"] img`;
const c0 = await colour(sel);
ok(c0 > 8, 'photo has colour: ' + c0.toFixed(1));

// ---- the save button, then straight back to the library
await page.click(`#grid .cell[data-id="${id}"]`);
await page.click('#btn-view-edit');
await ready();
await page.locator('#presets li', { hasText: 'Schwarzweiß' }).click();
await page.waitForTimeout(400);
await page.click('#btn-save');
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForSelector(`#grid .cell[data-id="${id}"].saving .saving-badge`, { timeout: 10000 });
const src = await page.getAttribute(sel, 'src');
ok(src.startsWith('blob:'), 'tile: the edited picture from the editor at once');
const c1 = await colour(sel);
ok(c1 < c0 / 3, `tile shows the edited (black and white) look: ${c1.toFixed(1)} < ${c0.toFixed(1)}`);
ok(await page.isVisible(`#grid .cell[data-id="${id}"] .saving-badge`) && (await page.textContent(`#grid .cell[data-id="${id}"] .saving-badge`)).includes('Speichert'), 'badge "Speichert…"');
await page.screenshot({ path: `${out}/savelook_saving.png` });
// the viewer too
await page.click(`#grid .cell[data-id="${id}"]`);
await page.waitForFunction((i) => document.querySelector('#v-img').dataset.id === i, id);
ok((await page.getAttribute('#v-img', 'src')).startsWith('blob:'), 'viewer: the edited picture as well');
await page.evaluate(() => { location.hash = '#/'; });
// saved: the badge goes, the picture stays
await page.waitForFunction((s) => !document.querySelector(s).closest('.cell').classList.contains('saving'), sel, { timeout: 180000 });
ok((await page.getAttribute(sel, 'src')).startsWith('blob:'), 'saved: badge gone, still the edited picture (not the old one)');

// ---- reloaded: the tile is the new version, Immich has no thumbnail yet -> Darkroom's own
const st = await state();
const meta = st.meta[`${id}:darkroom`];
const editId = meta?.versions?.at(-1)?.editId || meta?.editId;
ok(!!editId, 'version saved: ' + editId);
const r1 = await fetch(`${base}/api/thumb/${editId}`);
ok(r1.ok && /no-store/.test(r1.headers.get('cache-control') || ''), `no thumbnail in Immich yet: Darkroom's picture, not cached (${r1.status} ${r1.headers.get('cache-control')})`);
await page.reload();
await page.waitForSelector(`#grid .cell[data-id="${editId}"] img`);
const c2 = await colour(`#grid .cell[data-id="${editId}"] img`);
ok(c2 < c0 / 3 && !(await page.getAttribute(`#grid .cell[data-id="${editId}"] img`, 'src')).startsWith('blob:'), `after a reload: the new version's tile shows the edit (${c2.toFixed(1)}), no empty picture`);
await page.screenshot({ path: `${out}/savelook_reloaded.png` });

// ---- Immich has made its thumbnail: that one from now on, ours is gone
await fetch(mock + '/mock/thumbs', { method: 'POST', headers: MH, body: JSON.stringify({ missing: false }) });
const r2 = await fetch(`${base}/api/thumb/${editId}`);
ok(r2.ok && !/no-store/.test(r2.headers.get('cache-control') || ''), 'Immich\'s thumbnail when there');
const look = await fetch(`${base}/api/thumb/${editId}`);
ok(look.ok, 'still fine afterwards');

// ---- the old picture cannot come back from the browser cache: the address carries Immich's thumbhash
const v = await page.evaluate(() => {
  const it = window.__darkroom.lib.items[0];
  return { th: it.thumbhash || null, src: document.querySelector(`#grid .cell[data-id="${it.id}"] img`).getAttribute('src') };
});
ok(!v.th || v.src.includes('v=' + encodeURIComponent(v.th)), 'thumbnail address with the thumbhash: ' + v.src);

// ---- leaving with "automatisch speichern": the same
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.autosave = true; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
await fetch(mock + '/mock/thumbs', { method: 'POST', headers: MH, body: JSON.stringify({ missing: true }) });
await page.reload();
await page.waitForSelector('.cell img');
const id2 = await page.$$eval('.cell', (cs, e) => cs.map((c) => c.dataset.id).find((x) => x !== e), editId);
const sel2 = `#grid .cell[data-id="${id2}"] img`;
await page.click(`#grid .cell[data-id="${id2}"]`);
await page.click('#btn-view-edit');
await ready();
await page.locator('#presets li', { hasText: 'Schwarzweiß' }).click();
await page.waitForTimeout(400);
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForSelector(`#grid .cell[data-id="${id2}"].saving`, { timeout: 15000 });
ok((await page.getAttribute(sel2, 'src')).startsWith('blob:'), 'auto-save: the tile shows the edit while it is saved');
await page.waitForFunction((s) => !document.querySelector(s).closest('.cell').classList.contains('saving'), sel2, { timeout: 180000 });
ok(true, 'auto-save done, badge gone');
await fetch(mock + '/mock/thumbs', { method: 'POST', headers: MH, body: JSON.stringify({ missing: false }) });
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
