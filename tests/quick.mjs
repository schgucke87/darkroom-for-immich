// "Bearbeiten mit: Immich-Vorschau": editable at once from Immich's preview,
// RAW development swaps in, zoom uses the original.
// Usage: node tests/quick.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const assets = Object.values((await state()).assets);
const jpg = assets.find((a) => a.originalFileName === 'PHONE_0003.jpg');
const cr2 = assets.find((a) => a.originalFileName === 'IMG_0001.CR2');
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

async function session(source) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript((src) => { localStorage.setItem('darkroom-settings', JSON.stringify({ source: src, prefetch: 'off', v: 2 })); localStorage.setItem('darkroom-shared-synced', '-'); }, source); // this device's values win over the server's
  const reqs = [];
  page.on('request', (r) => reqs.push(r.url().replace(base, '')));
  const pixels = () => page.evaluate(() => {
    const c = document.querySelector('#canvas');
    const g = document.createElement('canvas'); g.width = 160; g.height = 120;
    const x = g.getContext('2d'); x.drawImage(c, 0, 0, 160, 120);
    return Array.from(x.getImageData(0, 0, 160, 120).data);
  });
  return { page, reqs, pixels };
}
const open = async (s, id) => {
  await s.page.goto(`${base}/#/edit/${id}`);
  await s.page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
  await s.page.waitForTimeout(400);
};

// ---- JPEG: same picture as Darkroom's own preview, no proxy download
const q = await session('immich');
let t0 = Date.now();
await open(q, jpg.id);
const tq = Date.now() - t0;
ok(await q.page.evaluate(() => window.__darkroom.px.quick === true && window.__darkroom.px.mode === 'display'), `JPEG opened from Immich's preview (${tq} ms)`);
ok(!q.reqs.some((u) => u.startsWith('/api/proxy/')), 'no preview download from the server');
ok(q.reqs.some((u) => u.startsWith(`/api/prefetch/${jpg.id}?full=1`)), 'server loads the original for zooming');
const pq = await q.pixels();
const d = await session('darkroom');
await open(d, jpg.id);
ok(d.reqs.some((u) => u.startsWith('/api/proxy/')) && !(await d.page.evaluate(() => window.__darkroom.px.quick)), 'setting "Darkroom" still uses the server preview');
const pd = await d.pixels();
ok(diff(pq, pd) < 2, `JPEG: Immich preview looks like Darkroom's (${diff(pq, pd).toFixed(2)} / 255)`);
// edits work at once
await q.page.locator('#panels .slider', { hasText: 'Belichtung' }).first().locator('input.val').fill('1');
await q.page.keyboard.press('Enter');
await q.page.waitForTimeout(300);
ok(diff(pq, await q.pixels()) > 10, 'sliders work on it');
// zoom: tiles from the original
await q.page.click('#btn-100');
await q.page.waitForFunction(() => !document.querySelector('#tile').classList.contains('hidden'), null, { timeout: 30000 });
ok(q.reqs.some((u) => u.startsWith(`/api/tile/${jpg.id}`)), '1:1 view uses the original (server tile)');
await q.page.close(); await d.page.close();

// ---- RAW: camera JPEG at once (RAW sliders), real development replaces it
const r = await session('immich');
r.page.on('response', async (res) => { if (res.url().includes('/api/proxy/')) r.proxyAt = Date.now(); });
await r.page.goto(`${base}/#/edit/${cr2.id}`);
await r.page.waitForFunction(() => window.__darkroom.px?.quick && window.__darkroom.recipe);
await r.page.waitForTimeout(150);
ok(await r.page.evaluate(() => window.__darkroom.px.mode === 'raw' && !document.querySelector('#quick-badge').classList.contains('hidden')), 'RAW: editable preview at once, badge "RAW wird entwickelt"');
await r.page.screenshot({ path: `${out}/quick_raw.png` });
const rq = await r.pixels();
await r.page.waitForFunction(() => !window.__darkroom.px.quick, null, { timeout: 60000 });
await r.page.waitForTimeout(400);
ok(await r.page.evaluate(() => document.querySelector('#quick-badge').classList.contains('hidden')), 'RAW development swapped in, badge gone');
const rr = await r.pixels();
ok(diff(rq, rr) < 3, `RAW: preview matches the development (${diff(rq, rr).toFixed(2)} / 255)`);
// camera look: the RAW gets the profile switch; Neutral renders differently, Kamera brings it back
ok(await r.page.evaluate(() => !!window.__darkroom.px.look && !document.querySelector('.look-row').hidden), 'RAW: camera look fitted, profile switch shown');
await r.page.locator('.look-row button', { hasText: 'Neutral' }).click();
await r.page.waitForTimeout(300);
const rn = await r.pixels();
ok(diff(rr, rn) > 1 && await r.page.evaluate(() => window.__darkroom.recipe.look === 'neutral'), `profile Neutral changes the picture (${diff(rr, rn).toFixed(2)} / 255)`);
await r.page.locator('.look-row button', { hasText: 'Kamera' }).click();
await r.page.waitForTimeout(300);
ok(diff(rr, await r.pixels()) < 0.5, 'profile Kamera: back to the camera look');
// leaving before the development is done must not swap anything into the next photo
await r.page.close();

// settings: developed photos kept in server memory (server-side, persisted)
{
  const sp = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  sp.on('pageerror', (e) => errs.push(e.message));
  await sp.goto(base + '/');
  await sp.evaluate(() => document.querySelector('#btn-settings').click());
  await sp.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
  await sp.waitForSelector('#set-mem-images');
  const c0 = await (await fetch(`${base}/api/server/settings`)).json();
  ok(c0.memImages === 2 && c0.memDefault === 2 && await sp.$eval('#set-mem-images', (x) => x.value) === '2', 'memory setting: default 2 shown');
  ok(c0.memLoaded >= 1 && /MP/.test(await sp.textContent('#mem-now')), `memory setting: shows what is loaded (${await sp.textContent('#mem-now')})`);
  await sp.selectOption('#set-mem-images', '1');
  await sp.waitForTimeout(500);
  const c1 = await (await fetch(`${base}/api/server/settings`)).json();
  ok(c1.memImages === 1 && c1.memLoaded <= 1, 'memory setting: 1 stored on the server, extra photos dropped');
  const bad = await fetch(`${base}/api/server/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memImages: 99 }) });
  ok(bad.status === 400, 'memory setting: out of range refused');
  await sp.reload();
  await sp.evaluate(() => document.querySelector('#btn-settings').click());
  await sp.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
  await sp.waitForSelector('#set-mem-images');
  ok(await sp.$eval('#set-mem-images', (x) => x.value) === '1', 'memory setting: kept after reload');
  await sp.selectOption('#set-mem-images', '2');
  await sp.waitForTimeout(400);
  ok((await (await fetch(`${base}/api/server/settings`)).json()).memImages === 2, 'memory setting: back to 2');
  // CPU / RAM meter in the top bar
  await sp.click('.modal .actions button');
  await sp.waitForFunction(() => /%/.test(document.querySelector('#sl-cpu')?.textContent || ''));
  const ld = await (await fetch(`${base}/api/server/load`)).json();
  ok(!await sp.$eval('#srvload', (x) => x.classList.contains('hidden')) && ld.cpu >= 0 && ld.cpu <= 100 && ld.cores > 0 && ld.rssMb > 50 && ld.memTotalMb > ld.rssMb,
    `server meter shown (${await sp.textContent('#sl-cpu')} / ${await sp.textContent('#sl-ram')}; api ${JSON.stringify(ld)})`);
  ok(/Darkroom: CPU/.test(await sp.$eval('#srvload', (x) => x.title)), 'server meter: details on hover');
  await sp.evaluate(() => document.querySelector('#btn-settings').click());
  await sp.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
  await sp.click('#set-srvload');
  ok(await sp.$eval('#srvload', (x) => x.classList.contains('hidden')), 'server meter can be switched off');
  await sp.click('#set-srvload');
  await sp.waitForFunction(() => !document.querySelector('#srvload').classList.contains('hidden'));
  await sp.close();
}

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
