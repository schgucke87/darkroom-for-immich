// "Versionen…" in the selection bar: every photo of the selected photos' stacks and
// version families; RAWs are locked; quick picks "only the newest version" and
// "only the denoised RAW"; deleting trashes the marked files. Needs a fresh mock.
// Usage: node tests/versionsoverview.mjs <outdir>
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
page.on('dialog', (d) => d.accept());
const api = (path, json) => page.evaluate(async ([path, json]) => {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, json]);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), jpg = by('PHONE_0003.jpg');
const save = async (id, exposure) => (await api(`/api/export/${id}`, { recipe: { exposure }, mode: 'duplicate' })).body.editId;
const v1 = await save(cr2.id, 0.2);
await page.waitForTimeout(1100);
const v2 = await save(cr2.id, 0.4);
ok(v1 && v2, 'two versions saved');

// a same-named JPEG and a denoised DNG in the CR2's stack (uploaded straight to the mock)
const png = Buffer.from(await (await fetch(`${mock}/api/assets/${jpg.id}/original`, { headers: H })).arrayBuffer());
const upload = async (name, bytes, meta) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([bytes]), name);
  fd.append('filename', name);
  fd.append('fileCreatedAt', '2024-01-01T00:00:00Z');
  fd.append('fileModifiedAt', '2024-01-01T00:00:00Z');
  if (meta) fd.append('metadata', JSON.stringify([{ key: 'darkroom', value: meta }]));
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const sib = await upload('IMG_0001.JPG', Buffer.concat([png, Buffer.from('sib')]));
const nr = await upload('IMG_0001-Enhanced-NR.dng', Buffer.concat([png, Buffer.from('nr')]), { merged: { kind: 'denoise', sources: [cr2.id] } });
let st = await state();
const stk = Object.values(st.stacks).find((s) => s.assets.includes(cr2.id));
ok(stk, 'the versions are stacked on the CR2');
await fetch(`${mock}/api/stacks`, { method: 'POST', headers: H, body: JSON.stringify({ assetIds: [stk.primaryAssetId, ...stk.assets.filter((x) => x !== stk.primaryAssetId), sib, nr] }) });

// ---------------------------------------------------------------- server
let r = (await api('/api/families', { ids: [cr2.id, v1, jpg.id] })).body;
ok(r.families.length === 2, 'the CR2 family once, plus the lone JPEG: ' + r.families.length);
const fam = r.families.find((f) => f.members.some((m) => m.id === cr2.id));
const mem = Object.fromEntries(fam.members.map((m) => [m.id, m]));
ok(fam.members.length === 5, 'family: CR2, 2 versions, JPEG, DNG ' + JSON.stringify(fam.members.map((m) => m.name)));
ok(!mem[cr2.id].deletable && mem[cr2.id].raw && mem[cr2.id].rawWithDenoised, 'camera RAW locked, deletable only with the denoised RAW: ' + mem[cr2.id].why);
ok(!mem[nr].rawWithDenoised, 'the denoised RAW never');
ok(mem[nr].deletable && mem[nr].raw && mem[nr].denoised, 'denoised DNG deletable (can be made again) and marked denoised');
ok(mem[v1].deletable && mem[v2].deletable && mem[v1].type === 'version' && mem[v1].source === cr2.id, 'versions deletable, with their original');
ok(mem[sib].deletable && mem[sib].type === 'member', 'the JPEG of the stack is deletable');
const lone = r.families.find((f) => f !== fam);
ok(lone.members.length === 1 && lone.members[0].type === 'single' && !lone.members[0].deletable, 'a photo without versions: nothing to delete');
const bad = await api('/api/families/delete', { items: [{ id: cr2.id }] });
ok(!bad.body.ok.length && /RAW/.test(bad.body.failed[0]?.error), 'server refuses to delete a RAW: ' + JSON.stringify(bad.body));
st = await state();
ok(!st.assets[cr2.id].isTrashed && !st.assets[nr].isTrashed, 'RAWs untouched');

// ---------------------------------------------------------------- UI
await page.reload();
await page.waitForSelector('#grid .cell img');
await page.click('#btn-select');
ok(await page.isDisabled('#sel-versions'), 'button disabled without a selection');
const cells = await page.$$eval('#grid .cell', (c) => c.map((x) => x.dataset.id));
const famCell = cells.find((x) => [cr2.id, v1, v2, nr, sib].includes(x));
await page.click(`#grid .cell[data-id="${famCell}"]`);
await page.click(`#grid .cell[data-id="${jpg.id}"]`);
await page.click('#sel-versions');
await page.waitForSelector('#vd-list .vd-item', { timeout: 15000 });
ok(await page.$$eval('#vd-list .vd-fam', (f) => f.length) === 2, 'two rows');
ok(await page.isDisabled(`.vd-item[data-id="${cr2.id}"] input`) && !(await page.isDisabled(`.vd-item[data-id="${nr}"] input`)), 'camera RAW locked, the denoised DNG can be marked');
ok(/KI-entrauscht/.test(await page.textContent(`.vd-item[data-id="${nr}"]`)), 'denoised DNG labelled');
ok(/🔒 RAW/.test(await page.textContent(`.vd-item[data-id="${cr2.id}"]`)), 'lock shown on the RAW');
const picked = () => page.$$eval('.vd-item.picked', (l) => l.map((x) => x.dataset.id).sort());
await page.click('#vd-latest');
ok(JSON.stringify(await picked()) === JSON.stringify([v1, sib].sort()), 'newest only: older version and JPEG marked');
ok((await page.textContent('#vd-delete')) === '2 löschen', 'delete button counts');
await page.click('#vd-denoised');
ok(JSON.stringify(await picked()) === JSON.stringify([v1, v2, sib, cr2.id].sort()), 'denoised only: versions, JPEG and camera RAW marked');
ok(!(await page.isDisabled(`.vd-item[data-id="${cr2.id}"] input`)) && !(await picked()).includes(nr), 'marked camera RAW can be unmarked, the denoised RAW is not marked');
// both RAWs of one photo: refused before anything happens
await page.click(`.vd-item[data-id="${nr}"] input`);
await page.click('#vd-delete');
await page.waitForTimeout(400);
ok(/nicht beide/.test(await page.textContent('#toast')), 'both RAWs marked: ' + (await page.textContent('#toast')).slice(0, 60));
st = await state();
ok(!st.assets[cr2.id].isTrashed && !st.assets[nr].isTrashed && !st.assets[v1].isTrashed, 'nothing deleted');
await page.click('#vd-none');
ok((await picked()).length === 0 && await page.isDisabled('#vd-delete'), 'cleared');
// hover shows the big picture
await page.hover(`.vd-item[data-id="${v2}"] img`);
await page.waitForSelector('#imp-pop', { timeout: 3000 }).catch(() => null);
ok(!!(await page.$('#imp-pop')), 'hover preview');
await page.mouse.move(5, 5);
await page.click(`.vd-item[data-id="${sib}"] input`);
await page.click('#vd-latest');
await page.screenshot({ path: `${out}/versionsoverview.png` });
await page.click('#vd-delete');
await page.waitForFunction(() => !document.querySelector('.vd-item.picked') && document.querySelectorAll('#vd-list .vd-item').length === 4, null, { timeout: 15000 });
st = await state();
ok(st.assets[v1].isTrashed && st.assets[sib].isTrashed, 'older version and JPEG in the trash');
ok(!st.assets[v2].isTrashed && !st.assets[cr2.id].isTrashed && !st.assets[nr].isTrashed, 'newest version and both RAWs kept');
const m = st.meta[`${cr2.id}:darkroom`];
ok(m && (m.versions || []).length === 1 && m.versions[0].editId === v2, 'version list of the original updated');
// now keep only the denoised RAW: the last version and the camera RAW go
await page.click('#vd-denoised');
ok(JSON.stringify(await picked()) === JSON.stringify([v2, cr2.id].sort()), 'denoised only: newest version and camera RAW');
await page.screenshot({ path: `${out}/versionsoverview_denoised.png` });
await page.click('#vd-delete');
await page.waitForFunction(() => !document.querySelector('.vd-item.picked') && !document.querySelector('#vd-delete:not([disabled])') && document.querySelectorAll('#vd-list .vd-item').length === 2, null, { timeout: 15000 }).catch(() => null);
st = await state();
ok(st.assets[v2].isTrashed && st.assets[cr2.id].isTrashed && !st.assets[nr].isTrashed, 'camera RAW and version in the trash, denoised RAW kept');
r = (await api('/api/families', { ids: [nr] })).body;
ok(r.families.length === 1 && r.families[0].members.some((x) => x.id === nr), 'the denoised RAW still works: ' + JSON.stringify(r.families[0].members.map((x) => x.name)));
// a denoised DNG on its own goes (the JPEG photo with one in its stack)
const nr2 = await upload('PHONE_0003-Enhanced-NR.dng', Buffer.concat([png, Buffer.from('nr2')]), { merged: { kind: 'denoise', sources: [jpg.id] } });
await fetch(`${mock}/api/stacks`, { method: 'POST', headers: H, body: JSON.stringify({ assetIds: [nr2, jpg.id] }) });
r = (await api('/api/families', { ids: [jpg.id] })).body;
const m2 = r.families[0].members.find((x) => x.id === nr2);
ok(m2 && m2.deletable && m2.denoised, 'denoised DNG of the JPEG: deletable');
const del2 = (await api('/api/families/delete', { items: [{ id: nr2, raw: true }] })).body;
st = await state();
ok(del2.ok.length === 1 && st.assets[nr2].isTrashed && !st.assets[jpg.id].isTrashed, 'deleted into the trash, the photo stays: ' + JSON.stringify(del2));
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
