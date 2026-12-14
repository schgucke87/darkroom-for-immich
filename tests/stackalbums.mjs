// Stacks and albums: Immich shows every photo of a stack in an album (only the
// timeline folds stacks), so only the photo on top belongs there. Covers the
// import (Immich photo + camera original), saving and deleting a version, and
// the "Stapel in Alben" tool that tidies older albums.
// Needs a fresh mock and an empty IMPORT_DIR (the app's) and exiftool.
// Usage: node tests/stackalbums.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
const api = (path, json, method) => page.evaluate(async ([path, json, method]) => {
  const r = await fetch(path, json === undefined ? { method: method || 'GET' } : { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, json, method]);
const exif = (...args) => execFileSync('exiftool', ['-q', '-q', '-overwrite_original', ...args]);
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
const dir = (await api('/api/import')).body.dir;
const st0 = await state();
const by = (s, n) => Object.values(s.assets).find((a) => a.originalFileName === n);
const raw = Buffer.from(await (await fetch(`${mock}/api/assets/${by(st0, 'IMG_0001.CR2').id}/original`, { headers: H })).arrayBuffer());
const jpgBytes = Buffer.from(await (await fetch(`${mock}/api/assets/${by(st0, 'PHONE_0003.jpg').id}/original`, { headers: H })).arrayBuffer());
const tmp = join(out, 'sa-tmp'); mkdirSync(tmp, { recursive: true });
const f = join(tmp, 'IMG_7000.jpg'); writeFileSync(f, jpgBytes);
exif('-Make=Canon', '-Model=Canon EOS 5D', '-Comment=IMG_7000', f);
const fd = new FormData();
fd.append('assetData', new Blob([execFileSync('cat', [f])]), 'IMG_7000.jpg');
fd.append('fileCreatedAt', '2024-06-01T10:00:00.000Z'); fd.append('fileModifiedAt', '2024-06-01T10:00:00.000Z'); fd.append('filename', 'IMG_7000.jpg');
const t = (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
const o = join(dir, 'Ausflug/IMG_7000.CR2'); mkdirSync(join(o, '..'), { recursive: true }); writeFileSync(o, raw);
exif('-DateTimeOriginal=2024:06:01 10:00:00', '-Model=Canon EOS 5D', '-Orientation=1', '-n', o);

// import with an album: only the photo on top goes in
await api('/api/import/scan', { path: 'Ausflug' });
await until(async () => { const s = (await api('/api/import')).body.scan; return !s.running && s.items?.length; });
const it = (await api('/api/import')).body.scan.items.find((x) => x.name === 'IMG_7000.CR2');
ok(it?.status === 'sure' && it.target.id === t, 'paired: ' + it?.status);
await api('/api/import/apply', { items: [{ file: it.file, target: t }], album: 'Ausflug' });
await until(async () => !(await api('/api/import')).body.apply.running);
let st = await state();
const cr2 = by(st, 'IMG_7000.CR2');
const inAlbum = (s, name) => Object.values(s.assets).filter((a) => !a.isTrashed && a.albums.includes(name)).map((a) => a.id).sort().join();
ok(cr2 && inAlbum(st, 'Ausflug') === t, 'album after the import: only the photo on top');

// a version saved from the original goes on top and takes over the album
const sv = (await api(`/api/export/${cr2.id}`, { recipe: { exposure: 0.3 }, mode: 'duplicate' })).body;
st = await state();
const stk = Object.values(st.stacks).find((s) => s.assets.includes(cr2.id));
ok(sv?.editId && stk.primaryAssetId === sv.editId && stk.assets.length === 3, 'version on top of the stack');
ok(inAlbum(st, 'Ausflug') === sv.editId, 'album: only the version on top ' + inAlbum(st, 'Ausflug'));

// deleting it: the Immich photo is on top again, and in the album
await api(`/api/version/${cr2.id}/${sv.editId}`, undefined, 'DELETE');
st = await state();
const stk2 = Object.values(st.stacks).find((s) => s.assets.includes(cr2.id));
ok(stk2?.primaryAssetId === t && stk2.assets.length === 2, 'version deleted: the Immich photo on top again');
ok(inAlbum(st, 'Ausflug') === t, 'album: the Immich photo again ' + inAlbum(st, 'Ausflug'));

// tidying older albums: stack members below the top leave, the top comes in
const alb = (await (await fetch(`${mock}/api/albums`, { headers: H })).json()).find((a) => a.albumName === 'Ausflug');
await fetch(`${mock}/api/albums/${alb.id}/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: [cr2.id] }) });
await fetch(`${mock}/api/albums/${alb.id}/assets`, { method: 'DELETE', headers: H, body: JSON.stringify({ ids: [t] }) });
await page.goto(base + '/#/tools/stackalbums');
await page.click('#sa-check');
await page.waitForFunction(() => /1 Foto unterhalb/.test(document.querySelector('#sa-list')?.textContent || ''), null, { timeout: 30000 });
ok(/Ausflug/.test(await page.textContent('#sa-list')) && await page.textContent('#sa-fix') === '1 Foto aufräumen', 'tool lists the album');
await page.screenshot({ path: `${out}/stackalbums.png` });
await page.click('#sa-fix');
await page.waitForFunction(() => /Alles in Ordnung/.test(document.querySelector('#sa-list')?.textContent || ''), null, { timeout: 30000 });
st = await state();
ok(inAlbum(st, 'Ausflug') === t, 'tidied: the photo on top in the album, the original not');
ok(st.assets[cr2.id] && !st.assets[cr2.id].isTrashed, 'nothing deleted');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
