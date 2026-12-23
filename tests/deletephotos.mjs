// "Löschen…" in the selection bar: the selected photos go to Immich's trash with their
// stacks and saved versions; Delete key opens it. Needs a fresh mock.
// Usage: node tests/deletephotos.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
const api = (path, json) => page.evaluate(async ([path, json]) => {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, json]);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), nef = by('DSC_0002.NEF'), jpg = by('PHONE_0003.jpg');
const ver = (await api(`/api/export/${cr2.id}`, { recipe: { exposure: 0.3 }, mode: 'duplicate' })).body.editId;
ok(!!ver, 'a version of the CR2, stacked on it');

// server: a tile stands for its stack and versions
let chk = (await api('/api/delete/check', { ids: [cr2.id, jpg.id] })).body;
ok(chk.photos === 2 && chk.files === 3 && chk.raws === 1 && chk.versions === 1, 'check: 2 photos, 3 files ' + JSON.stringify(chk));

// the JPEG also in the album "Urlaub" (with the NEF): 2 photos there
const albumId = (await (await fetch(base + '/api/albums')).json()).find((x) => x.name === 'Urlaub').id;
await api('/api/albums/add', { albumId, ids: [jpg.id] });

// UI
await page.reload();
await page.waitForSelector('#grid .cell img');
const albumCount = () => page.evaluate((id) => String(window.__darkroom.albums.find((a) => a.id === id).count), albumId);
await page.waitForFunction((id) => window.__darkroom.albums?.some((a) => a.id === id), albumId);
ok(await albumCount() === '2', 'album list: Urlaub with 2 photos');
await page.click('#btn-select');
ok(await page.isDisabled('#sel-delete'), 'button disabled without a selection');
const cells = await page.$$eval('#grid .cell', (c) => c.map((x) => x.dataset.id));
const tile = cells.includes(ver) ? ver : cr2.id;
await page.click(`#grid .cell[data-id="${tile}"]`);
await page.click(`#grid .cell[data-id="${jpg.id}"]`);
// Delete key opens the dialog; cancel keeps everything
await page.keyboard.press('Delete');
await page.waitForSelector('#del-go', { timeout: 15000 });
const txt = await page.textContent('#modal-box');
ok(/2 Fotos löschen\?/.test(txt) && /3 Dateien/.test(txt) && /1 RAW/.test(txt) && /1 Version/.test(txt), 'dialog: ' + txt.slice(0, 220));
await page.screenshot({ path: `${out}/deletephotos.png` });
await page.click('#modal-box .actions button:not(.danger)');
ok(!(await state()).assets[cr2.id].isTrashed, 'cancel: nothing deleted');
await page.click('#sel-delete');
await page.waitForSelector('#del-go');
await page.click('#del-go');
await page.waitForSelector('#modal.hidden', { state: 'attached', timeout: 15000 });
await page.waitForTimeout(800);
const st = await state();
ok(st.assets[cr2.id].isTrashed && st.assets[ver].isTrashed && st.assets[jpg.id].isTrashed, 'CR2, its version and the JPEG in the trash');
ok(!st.assets[nef.id].isTrashed, 'the NEF stays');
ok(!(await page.isVisible('#sel-bar')), 'selection ended');
await page.waitForFunction((id) => !document.querySelector(`#grid .cell[data-id="${id}"]`), jpg.id);
ok((await page.$$('#grid .cell')).length === 1, 'only the NEF left in the grid');
await page.waitForFunction((id) => window.__darkroom.albums?.find((a) => a.id === id)?.count === 1, albumId, { timeout: 5000 }).catch(() => {});
ok(await albumCount() === '1', `album list updated after deleting: Urlaub ${await albumCount()}`);

// a version alone (not stacked): deleted as a version, its original's list updated
const v2 = (await api(`/api/export/${nef.id}`, { recipe: { exposure: 0.2 }, mode: 'duplicate', stack: false })).body.editId;
const s2 = await state();
const inStack = Object.values(s2.stacks).some((s) => s.assets.includes(v2) && s.assets.includes(nef.id));
if (!inStack) {
  const r = (await api('/api/delete', { ids: [v2] })).body;
  const s3 = await state();
  ok(r.trashed === 1 && s3.assets[v2].isTrashed && !s3.assets[nef.id].isTrashed, 'lone version deleted, original stays');
  ok(!(s3.meta[`${nef.id}:darkroom`]?.versions || []).some((v) => v.editId === v2), "original's version list updated");
}
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
