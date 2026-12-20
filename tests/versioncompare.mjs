// "Vergleichen" in the viewer's versions bar: the original and all versions side by side, named,
// zoom and position coupled, the full size loaded when zoomed in; more than 6: the shown one + 5.
// Usage: node tests/versioncompare.mjs <outdir>   (fresh mock)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const st = await (await fetch(mock + '/mock/state', { headers: H })).json();
const cr2 = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
const save = async (ev) => (await (await fetch(`${base}/api/export/${cr2.id}`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ recipe: { exposure: ev }, mode: 'duplicate', stack: true, format: 'jpeg', quality: 85 }) })).json()).editId;
const v = [await save(0.3), await save(-0.3)];
ok(v.every(Boolean), 'two versions of the CR2');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const fulls = [];
page.on('request', (r) => { if (/size=fullsize/.test(r.url())) fulls.push(r.url()); });
await page.goto(`${base}/#/view/${v[1]}`);
await page.waitForSelector('#v-vers:not(.hidden) .vv-item', { timeout: 20000 });
ok(await page.isVisible('#v-vers-compare'), 'compare button in the versions bar');
ok(/3 nebeneinander/.test(await page.textContent('#v-vers-compare')), 'says how many: ' + (await page.textContent('#v-vers-compare')));
ok(await page.$$eval('#v-vers .vv-cell', (c) => c.length) === 3, 'the bar itself unchanged (3 photos)');
await page.click('#v-vers-compare');
await page.waitForSelector('#compare .cmp-pane img');
await page.waitForFunction(() => [...document.querySelectorAll('#compare img')].every((i) => i.naturalWidth > 0), null, { timeout: 20000 });
const labels = await page.$$eval('#compare .cmp-label', (l) => l.map((x) => x.textContent));
ok(labels.length === 3 && labels[0] === 'Original' && labels.includes('Version 1') && labels.includes('Version 2'), 'all three, named: ' + labels.join(', '));
ok(/Versionen vergleichen/.test(await page.textContent('#compare .cmp-head')), 'title');
// zoom in one pane: all follow, same part of the photo
const vp = await page.$('#compare .cmp-pane:nth-child(2) .cmp-vp');
const b = await vp.boundingBox();
await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.4);
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60); }
await page.waitForTimeout(400);
const zooms = await page.$$eval('#compare .cmp-zoom', (z) => z.map((x) => x.textContent));
ok(zooms.every((z) => z && z === zooms[0]), 'zoom coupled: ' + zooms.join(' / '));
const centers = await page.$$eval('#compare .cmp-vp img', (is) => is.map((i) => { const r = i.getBoundingClientRect(), p = i.parentElement.getBoundingClientRect();
  return [((p.left + p.width / 2 - r.left) / r.width).toFixed(3), ((p.top + p.height / 2 - r.top) / r.height).toFixed(3)].join(); }));
ok(new Set(centers).size === 1, 'same part of the photo in every pane: ' + centers.join(' | '));
await page.waitForTimeout(1500);
ok(fulls.length >= 3, `zoomed in: the full size loaded (${fulls.length})`);
await page.screenshot({ path: `${out}/versioncompare.png` });
await page.keyboard.press('Escape');
ok(!(await page.$('#compare')) && await page.isVisible('#v-vers'), 'Escape: back in the viewer');
// more than 6: the one shown and 5 more
for (const ev of [0.1, 0.2, 0.4, 0.5, 0.6]) v.push(await save(ev));
await page.goto(`${base}/#/view/${v[0]}`);
await page.reload();
await page.waitForSelector('#v-vers-compare', { timeout: 20000 });
await page.click('#v-vers-compare');
await page.waitForSelector('#compare .cmp-pane');
const n = await page.$$eval('#compare .cmp-pane', (p) => p.length);
ok(n === 6 && /6 von 8/.test(await page.textContent('#compare .cmp-head')), `8 photos: 6 shown (${n}) – ${await page.textContent('#compare .cmp-head b')}`);
ok(await page.$eval('#compare .cmp-pane .cmp-label', (l) => l.textContent) === 'Version 1', 'the one shown first');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
