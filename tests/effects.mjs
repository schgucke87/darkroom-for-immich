// Effects (settings → Effekte): the overlay while the AI works (scan / shimmer / grid / wave / off),
// results fading in, the switches. Needs a fresh mock and tests/mock_ml.py on :3003.
// (Outlines and the focus pulse need the AI models: tests/autosky.mjs.)
// Usage: node tests/effects.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const ml = process.env.ML || 'http://localhost:3003';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
await fetch(base + '/api/server/settings', { method: 'PUT', headers: H, body: JSON.stringify({ mlUrl: ml }) });

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
// settings: the group and its controls
await page.click('#btn-settings');
await page.click('.set-group[data-g=fx] > summary');
const opts = await page.$$eval('#set-aifx option', (o) => o.map((x) => x.value));
ok(opts.join() === 'scan,shimmer,grid,wave,off' && await page.inputValue('#set-aifx') === 'shimmer', `overlay styles offered, shimmer preselected (${opts})`);
ok(await page.isChecked('#set-fx-contour') && await page.isChecked('#set-fx-pulse') && await page.isChecked('#set-fx-fade'), 'outline, focus pulse, fading: on by default');
await page.screenshot({ path: `${out}/fx-settings.png` });
await page.click('.modal .actions button');

const open = async (id) => {
  await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, id);
  await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && S.recipe; }, id, { timeout: 90000 });
  await page.waitForTimeout(400);
};
const setFx = async (patch) => {
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForSelector('.cell img');
  await page.click('#btn-settings');
  await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; }));
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'style') await page.selectOption('#set-aifx', v);
    else if (v) await page.check(k); else await page.uncheck(k);
  }
  await page.click('.modal .actions button');
};

// fading in: the display moves from before to after, the recipe has the result at once
await open(ids[0]);
await page.click('.auto-more'); await page.click('.ap-pick[data-id="std"]');
await page.waitForTimeout(60);
let tw = await page.evaluate(() => ({ on: !!window.__darkroom.tween, exp: window.__darkroom.recipe.exposure }));
ok(tw.on && tw.exp !== 0, `result fades in (recipe already set: exposure ${tw.exp})`);
await page.waitForTimeout(800);
ok(!(await page.evaluate(() => !!window.__darkroom.tween)), 'fading done after about half a second');
await page.locator('.auto-btn').click(); // undo, fades back
await page.waitForTimeout(60);
ok(await page.evaluate(() => !!window.__darkroom.tween), 'taking it back fades too');
await page.waitForTimeout(800);

// the overlay while the subject is recognised (slow ML service), in each style;
// each on a photo of its own that nothing has looked at yet (copies of a phone photo)
const st0 = await (await fetch(mock + '/mock/state', { headers: H })).json();
const phone = Object.entries(st0.assets).find(([, a]) => a.originalFileName === 'PHONE_0003.jpg')[0];
const orig = Buffer.from(await (await fetch(`${mock}/api/assets/${phone}/original`, { headers: H })).arrayBuffer());
const fresh = [];
for (let i = 0; i < 5; i++) {
  const fd = new FormData();
  fd.append('assetData', new Blob([orig, Buffer.from([i + 1])]), `FX_${i}.jpg`);
  fd.append('fileCreatedAt', '2024-05-01T10:00:00Z'); fd.append('fileModifiedAt', '2024-05-01T10:00:00Z');
  fresh.push((await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id);
}
await fetch(ml + '/mock/scene', { method: 'POST', headers: H, body: JSON.stringify({ scene: 'landscape', delay: 2 }) });
for (const style of ['scan', 'shimmer', 'grid', 'wave', 'off']) {
  await setFx({ style });
  await open(fresh.shift());
  await page.click('#ah-btn');
  await page.waitForTimeout(500);
  const st = await page.evaluate(() => {
    const e = document.querySelector('#depth-scan'), b = getComputedStyle(e, '::before'), sw = getComputedStyle(e.querySelector('.depth-sweep'));
    return { on: !e.classList.contains('hidden'), fx: e.dataset.fx, before: b.display !== 'none' ? b.animationName : 'none', sweep: sw.display !== 'none' ? sw.animationName : 'none', bg: getComputedStyle(e).backgroundColor, txt: e.textContent };
  });
  const want = { scan: ['none', 'depth-sweep'], shimmer: ['fx-shimmer', 'none'], grid: ['fx-grid', 'depth-sweep'], wave: ['fx-wave', 'none'], off: ['none', 'none'] }[style];
  ok(st.on && st.fx === style && st.before === want[0] && st.sweep === want[1] && /erkannt|arbeitet/.test(st.txt), `overlay "${style}" ${JSON.stringify(st)}`);
  await page.screenshot({ path: `${out}/fx-${style}.png` });
  await page.evaluate(() => window.__darkroom.autoSmartP);
  await page.waitForTimeout(700);
}
await fetch(ml + '/mock/scene', { method: 'POST', headers: H, body: JSON.stringify({ scene: 'landscape' }) });

// switched off: no fading
await setFx({ style: 'scan', '#set-fx-fade': false });
await open(ids[0]);
await page.click('.auto-more'); await page.click('.ap-pick[data-id="std"]');
await page.waitForTimeout(60);
ok(!(await page.evaluate(() => !!window.__darkroom.tween)), 'fading off: the result comes at once');

ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await browser.close();
