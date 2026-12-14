// "Originale löschen" in the selection bar: only originals with a saved Darkroom
// version (not trashed, pointing back at the original) go to the trash; a
// selected version stands for its original. Needs a fresh mock.
// Usage: node tests/delorig.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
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
const save = async (id) => (await api(`/api/export/${id}`, { recipe: { exposure: 0.2 }, mode: 'duplicate' })).body.editId;
const vCr2 = await save(cr2.id);
const vNef = await save(nef.id);
ok(vCr2 && vNef, 'versions saved');

// ---------------------------------------------------------------- server checks
// the NEF's version is in the trash: its original must stay
await fetch(`${mock}/api/assets`, { method: 'DELETE', headers: H, body: JSON.stringify({ ids: [vNef] }) });
let chk = (await api('/api/originals/check', { ids: [cr2.id, nef.id, jpg.id] })).body;
ok(chk.ok.length === 1 && chk.ok[0].id === cr2.id && chk.ok[0].versions === 1, 'only the CR2 qualifies: ' + JSON.stringify(chk.ok.map((i) => i.name)));
const reasons = Object.fromEntries(chk.skipped.map((i) => [i.name, i.reason]));
ok(/Keine gespeicherte Version/.test(reasons['DSC_0002.NEF']) && /Keine gespeicherte Version/.test(reasons['PHONE_0003.jpg']), 'trashed version / none: skipped ' + JSON.stringify(reasons));
// a version that does not point back at the original does not count
const vJpg = await save(jpg.id);
await fetch(`${mock}/api/assets/${vJpg}/metadata`, { method: 'PUT', headers: H, body: JSON.stringify({ items: [{ key: 'darkroom', value: { sourceId: cr2.id } }] }) });
chk = (await api('/api/originals/check', { ids: [jpg.id] })).body;
ok(chk.ok.length === 0, 'version pointing elsewhere does not count');
// selecting the version stands for its original; both selected: once
chk = (await api('/api/originals/check', { ids: [vCr2, cr2.id] })).body;
ok(chk.ok.length === 1 && chk.ok[0].id === cr2.id && chk.ok[0].sel === vCr2, 'version -> its original, once');

// a version whose original is gone: skipped
await fetch(`${mock}/api/assets/${vJpg}/metadata`, { method: 'PUT', headers: H, body: JSON.stringify({ items: [{ key: 'darkroom', value: { sourceId: '00000000-0000-0000-0000-000000000000' } }] }) });

// ---------------------------------------------------------------- UI
await page.reload();
await page.waitForSelector('#grid .cell img');
await page.click('#btn-select');
ok(await page.isDisabled('#sel-delorig'), 'button disabled without a selection');
// the CR2 is shown as its stack (the version on top)
const cells = await page.$$eval('#grid .cell', (c) => c.map((x) => x.dataset.id));
const cr2Cell = cells.includes(vCr2) ? vCr2 : cr2.id;
await page.click(`#grid .cell[data-id="${cr2Cell}"]`);
await page.click(`#grid .cell[data-id="${cells.find((x) => x !== cr2Cell)}"]`);
await page.click('#sel-delorig');
await page.waitForSelector('#modal-box button.danger', { timeout: 15000 });
const txt = await page.textContent('#modal-box');
ok(/1 Original löschen\?/.test(txt) && /davon 1 RAW/.test(txt) && /1 Foto wird übersprungen/.test(txt), 'dialog: ' + txt.slice(0, 200));
await page.screenshot({ path: `${out}/delorig_dialog.png` });
await page.click('#modal-box button.danger');
await page.waitForSelector('#modal.hidden', { state: 'attached', timeout: 15000 });
await page.waitForTimeout(800);
const st = await state();
ok(st.assets[cr2.id].isTrashed && !st.assets[vCr2].isTrashed, 'CR2 original in the trash, its version kept');
ok(!st.assets[nef.id].isTrashed && !st.assets[jpg.id].isTrashed, 'others untouched');
ok(!(await page.isVisible('#sel-bar')), 'selection ended');
// nothing qualifies: explained, no delete button
await page.click('#btn-select');
await page.click(`#grid .cell[data-id="${cells.find((x) => x !== cr2Cell)}"]`);
await page.click('#sel-delorig');
await page.waitForSelector('#modal-box h3:has-text("Keine Originale")', { timeout: 15000 });
ok(!(await page.$('#modal-box button.danger')), 'no delete button when nothing qualifies');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
