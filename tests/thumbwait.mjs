// Photos Immich has no thumbnail for yet (right after an import): a placeholder instead of a broken
// picture; the thumbnail appears by itself, in the grid, the list and the viewer.
// Usage: node tests/thumbwait.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const missing = (on) => fetch(mock + '/mock/thumbs', { method: 'POST', headers: H, body: JSON.stringify({ missing: on }) });
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await missing(true);
const ids = [];
for (let n = 0; n < 7; n++) {
  const bytes = await page.evaluate(async (k) => {
    const c = document.createElement('canvas'); c.width = k % 3 ? 640 : 320; c.height = 480;
    const x = c.getContext('2d'); x.fillStyle = `hsl(${k * 50} 60% 45%)`; x.fillRect(0, 0, 640, 480);
    return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer()));
  }, n);
  const fd = new FormData(), t = `2015-07-01T10:0${n}:00.000Z`;
  fd.append('assetData', new Blob([Uint8Array.from(bytes)]), `N${n}.jpg`);
  fd.append('fileCreatedAt', t); fd.append('fileModifiedAt', t); fd.append('filename', `N${n}.jpg`);
  ids.push((await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id);
}
const album = (await (await fetch(`${mock}/api/albums`, { method: 'POST', headers: H, body: JSON.stringify({ albumName: 'Frisch', assetIds: ids }) })).json()).id;
let reqs = 0;
page.on('request', (r) => { if (/\/api\/thumb\//.test(r.url())) reqs++; });
await page.goto(`${base}/#/album/${album}`);
await page.waitForFunction(() => document.querySelectorAll('#grid img.thumb-wait').length === 7);
ok(true, 'seven placeholders');
ok(await page.$$eval('#grid .cell img', (l) => l.every((i) => i.src.startsWith('data:'))), 'no broken picture');
await page.waitForTimeout(6000);
ok(reqs >= 14 && reqs < 60, `asked again now and then: ${reqs} requests`);
await page.screenshot({ path: out + '/thumbwait.png' });

// the viewer
const v = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
v.on('pageerror', (e) => errs.push(e.message));
await v.goto(`${base}/#/view/${ids[0]}`);
await v.waitForSelector('#v-msg:not(.hidden)');
ok(/erscheint hier von selbst/.test(await v.textContent('#v-msg')), 'viewer: says so');
await v.screenshot({ path: out + '/thumbwait-viewer.png' });

await missing(false);
await page.waitForFunction(() => !document.querySelector('#grid img.thumb-wait') && [...document.querySelectorAll('#grid .cell img')].every((i) => i.naturalWidth > 50), null, { timeout: 20000 });
ok(await page.$$eval('#grid .cell img', (l) => l.length === 7 && l.every((i) => i.getAttribute('src').startsWith('/api/thumb/'))), 'the thumbnails appear by themselves');
await v.waitForFunction(() => document.querySelector('#v-msg').classList.contains('hidden') && document.querySelector('#v-img').naturalWidth > 100, null, { timeout: 20000 });
ok(true, 'viewer: the picture too');
const n0 = reqs;
await page.waitForTimeout(3000);
ok(reqs === n0, 'then no more requests');
ok(!errs.length, 'no page errors ' + errs.join());
await browser.close();
