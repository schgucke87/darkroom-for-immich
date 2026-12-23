// "Aus Album entfernen…" in the selection bar of an open album: the selected photos (with their
// stack and versions) leave the album, nothing is deleted. Not offered outside an album.
// Usage: node tests/albumremove.mjs <outdir>   (fresh mock)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), nef = by('DSC_0002.NEF'), jpg = by('PHONE_0003.jpg');
const album = (await (await fetch(base + '/api/albums')).json()).find((a) => a.name === 'Urlaub');
// a saved version on top of the CR2, and the CR2 stack + the JPEG in the album (with the NEF that is there)
const ver = (await post(`/api/export/${cr2.id}`, { recipe: { exposure: 0.3 }, mode: 'duplicate', stack: true, format: 'jpeg', quality: 85 })).editId;
await post('/api/albums/add', { albumId: album.id, ids: [cr2.id, jpg.id], withVersions: true });
let st = await state();
ok([cr2.id, ver, jpg.id, nef.id].every((i) => st.assets[i].albums.includes('Urlaub')), 'CR2, its version, JPEG and NEF in "Urlaub"');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await page.click('#btn-select');
ok(await page.isHidden('#sel-unalbum'), 'not offered outside an album');
await page.click('#btn-select');
await page.goto(`${base}/#/album/${album.id}`);
await page.waitForFunction(() => document.querySelectorAll('#grid .cell').length >= 3, null, { timeout: 20000 });
const cells = await page.$$eval('#grid .cell', (c) => c.map((x) => x.dataset.id));
ok(cells.length === 3 && cells.includes(nef.id) && cells.includes(jpg.id), 'album: 3 tiles (the CR2 stack once) ' + cells.length);
const stackTile = cells.find((i) => i !== nef.id && i !== jpg.id);
await page.click('#btn-select');
ok(await page.isVisible('#sel-unalbum') && await page.isDisabled('#sel-unalbum'), 'in the album: offered, disabled without a selection');
await page.click(`#grid .cell[data-id="${stackTile}"]`);
await page.click(`#grid .cell[data-id="${jpg.id}"]`);
let msg = '';
page.once('dialog', (d) => { msg = d.message(); d.accept(); });
await page.click('#sel-unalbum');
await page.waitForFunction(() => /entfernt/.test(document.querySelector('#toast').textContent), null, { timeout: 15000 });
ok(/2 Fotos aus „Urlaub“ entfernen\?/.test(msg) && /Gelöscht wird nichts/.test(msg), 'asks: ' + msg.split('\n')[0]);
st = await state();
ok([cr2.id, ver, jpg.id].every((i) => !st.assets[i].albums.includes('Urlaub')) && st.assets[nef.id].albums.includes('Urlaub'), 'the stack (CR2 + version) and the JPEG out of the album, the NEF stays');
ok([cr2.id, ver, jpg.id].every((i) => !st.assets[i].isTrashed), 'nothing deleted');
await page.waitForFunction(() => document.querySelectorAll('#grid .cell').length === 1, null, { timeout: 15000 });
ok(true, 'the album shows 1 photo now');
await page.waitForFunction((id) => window.__darkroom.albums?.find((a) => a.id === id)?.count === 1, album.id, { timeout: 5000 }).catch(() => {});
ok(await page.evaluate((id) => String(window.__darkroom.albums.find((a) => a.id === id).count), album.id) === '1', 'album count on the left: 1');
ok(!(await page.isVisible('#sel-bar')), 'selection ended');
await page.screenshot({ path: `${out}/albumremove.png` });
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
