// "Originale zuordnen": files without a partner and unsure ones uploaded as
// photos of their own ("einzeln hochladen") - not stacked with anything in
// Immich, optionally one album per folder; a RAW with a JPEG of the same name
// in the same folder goes below it; XMP metadata / start settings apply.
// Needs a fresh mock, an empty IMPORT_DIR (the app's) and exiftool.
// Usage: node tests/importsingle.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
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
const api = (path, json) => page.evaluate(async ([path, json]) => {
  const r = await fetch(path, json === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, json]);
const exif = (...args) => execFileSync('exiftool', ['-q', '-q', '-overwrite_original', ...args]);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
const dir = (await api('/api/import')).body.dir;
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), jpg = by('PHONE_0003.jpg');
const raw = Buffer.from(await (await fetch(`${mock}/api/assets/${cr2.id}/original`, { headers: H })).arrayBuffer());
const jpgBytes = Buffer.from(await (await fetch(`${mock}/api/assets/${jpg.id}/original`, { headers: H })).arrayBuffer());
const tmp = join(out, 'single-tmp'); mkdirSync(tmp, { recursive: true });
// another picture than the test photos (those all show the CR2's picture): stays unsure
const other = Buffer.from(await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 300; c.height = 200;
  const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 300, 0); g.addColorStop(0, '#102030'); g.addColorStop(1, '#f0e0a0');
  x.fillStyle = g; x.fillRect(0, 0, 300, 200); x.fillStyle = '#802020'; x.beginPath(); x.arc(220, 60, 40, 0, 7); x.fill();
  return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer()));
}));
const target = async (name, created, bytes = jpgBytes) => {
  const f = join(tmp, name); writeFileSync(f, bytes);
  exif('-Make=Canon', '-Model=Canon EOS 5D', `-Comment=${name}`, f);
  const fd = new FormData();
  fd.append('assetData', new Blob([readFileSync(f)]), name);
  fd.append('fileCreatedAt', created); fd.append('fileModifiedAt', created); fd.append('filename', name);
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
// every file different bytes (Immich would take the same bytes for one file)
const file = (rel, bytes, time, tag) => {
  const f = join(dir, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, bytes);
  exif(`-DateTimeOriginal=${time}`, '-Model=Canon EOS 5D', '-Orientation=1', `-Artist=${tag}`, '-n', f);
};
// an unsure one: the name of a photo in Immich, but hours apart
const tU = await target('IMG_8100.jpg', '2024-07-01T10:00:00.000Z', other);
file('Reise/IMG_8100.CR2', raw, '2024:07:01 15:00:00', 'u');
// without partner: RAW + JPEG of the same name, one RAW with an XMP, one in another folder
file('Reise/IMG_8000.CR2', raw, '2024:07:02 10:00:00', 'a');
file('Reise/IMG_8000.JPG', jpgBytes, '2024:07:02 10:00:00', 'b');
file('Reise/IMG_8001.CR2', raw, '2024:07:02 11:00:00', 'c');
file('Sonst/DSC_0001.CR2', raw, '2024:07:03 10:00:00', 'd');
writeFileSync(join(dir, 'Reise/IMG_8001.xmp'), `<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmp:Rating="5" crs:Version="18.7" crs:ProcessVersion="15.4" crs:Exposure2012="+0.70"/>
 </rdf:RDF>
</x:xmpmeta>
`);

await page.goto(base + '/#/tools/import');
await page.waitForSelector('.imp-folder');
await page.click('.tool-bar button:has-text("durchsuchen")');
await page.waitForFunction(() => /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || ''), null, { timeout: 30000 });
const items = Object.fromEntries((await api('/api/import')).body.scan.items.map((i) => [i.file, i]));
ok(items['Reise/IMG_8100.CR2']?.status === 'unsure', 'unsure: ' + items['Reise/IMG_8100.CR2']?.status);
ok(['Reise/IMG_8000.CR2', 'Reise/IMG_8000.JPG', 'Reise/IMG_8001.CR2', 'Sonst/DSC_0001.CR2'].every((f) => items[f]?.status === 'none'), 'four without partner');
ok(await page.isDisabled('#imp-single') && /0 ohne Zuordnung importieren/.test(await page.textContent('#imp-single')), 'single button there, nothing selected');

// ---------------------------------------------------------------- hover: the big picture
await page.click('.imp-tabs button[data-tab="unsure"]');
const zoomOf = async (sel) => {
  await page.mouse.move(5, 5);
  await page.hover(sel);
  await page.waitForSelector('#imp-pop img', { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelector('#imp-pop img')?.complete, null, { timeout: 10000 }).catch(() => {});
  return page.evaluate(() => { const p = document.querySelector('#imp-pop'); const i = p?.querySelector('img'); const r = p?.getBoundingClientRect();
    return p ? { src: i.getAttribute('src'), w: i.naturalWidth, cap: p.textContent, box: [r.left, r.top, r.right, r.bottom].map(Math.round) } : null; });
};
let z = await zoomOf('.imp-row[data-file="Reise/IMG_8100.CR2"] .pa >> nth=0 >> img');
ok(z && /size=large/.test(z.src) && z.w > 400 && /Original: IMG_8100\.CR2/.test(z.cap), 'hover on the original: big picture ' + JSON.stringify(z));
ok(z && z.box[0] >= 0 && z.box[1] >= 0 && z.box[2] <= 1400 && z.box[3] <= 1000, 'inside the window');
await page.screenshot({ path: `${out}/single_hover.png` });
z = await zoomOf('.imp-row[data-file="Reise/IMG_8100.CR2"] .pa >> nth=1 >> img');
ok(z && /size=preview/.test(z.src) && /Immich: IMG_8100\.jpg/.test(z.cap), 'hover on the Immich photo: its preview ' + JSON.stringify(z && [z.src, z.cap]));
await page.mouse.move(5, 5);
await page.waitForTimeout(100);
ok(!(await page.$('#imp-pop')), 'gone when the mouse leaves');

// ---------------------------------------------------------------- select: unsure + all without partner
await page.click('.imp-row[data-file="Reise/IMG_8100.CR2"]');
await page.click('.imp-tabs button[data-tab="none"]');
await page.waitForSelector('.imp-row[data-file="Sonst/DSC_0001.CR2"]');
ok(await page.isEnabled('.imp-row[data-file="Sonst/DSC_0001.CR2"] input[type=checkbox]'), 'rows without partner are selectable');
await page.click('.pair.head input[type=checkbox]');
ok(/5 ohne Zuordnung importieren/.test(await page.textContent('#imp-single')), 'single button counts unsure + none: ' + await page.textContent('#imp-single'));
await page.screenshot({ path: `${out}/single_list.png` });
// a request for a sure-less file of another status is refused
ok((await api('/api/import/apply', { items: [{ file: 'nope.CR2', single: true }] })).status === 400, 'unknown file refused');

await page.click('#imp-single');
await page.waitForSelector('#modal-box h3');
const dlg = await page.textContent('#modal-box');
ok(/5 Dateien ohne Zuordnung importieren\?/.test(dlg) && /1 RAW mit gleichnamigem JPEG/.test(dlg) && /1 Original hat eine XMP-Datei/.test(dlg), 'dialog: ' + dlg.slice(0, 160));
ok(await page.isChecked('#imp-am-folders'), 'album per folder is the default here');
const fRows = await page.$$eval('.imp-falb', (rs) => rs.map((r) => [r.dataset.dir, r.querySelector('input[type=text]').value, r.querySelector('input[type=checkbox]').checked]));
ok(JSON.stringify(fRows) === JSON.stringify([['Reise', 'Reise', true], ['Sonst', 'Sonst', true]]), 'folder albums: ' + JSON.stringify(fRows));
// "Sonst" without album
await page.click('.imp-falb[data-dir="Sonst"] input[type=checkbox]');
await page.screenshot({ path: `${out}/single_dialog.png` });
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /5 ohne Zuordnung importiert/.test(document.body.textContent), null, { timeout: 30000 });

const st = await state();
const nOf = (n) => Object.values(st.assets).filter((a) => a.originalFileName === n);
const [a0c] = nOf('IMG_8000.CR2'), [a0j] = nOf('IMG_8000.JPG'), [a1] = nOf('IMG_8001.CR2'), [ad] = nOf('DSC_0001.CR2'), [au] = nOf('IMG_8100.CR2');
ok(a0c && a0j && a1 && ad && au, 'all five uploaded');
const stackOf = (id) => Object.values(st.stacks).find((s) => s.assets.includes(id));
ok(stackOf(a0c?.id)?.primaryAssetId === a0j?.id && stackOf(a0c.id).assets.length === 2, 'RAW below its JPEG');
ok(!stackOf(au?.id) && !stackOf(tU) && !stackOf(a1.id) && !stackOf(ad.id), 'the others in no stack (also not with the unsure partner)');
ok(a1.exifInfo.rating === 5 && Math.abs((st.meta[`${a1.id}:darkroom`]?.presetRecipe?.exposure ?? 0) - 0.7) < 1e-6, 'XMP: rating + start settings');
ok(!st.meta[`${au.id}:darkroom`]?.importedFor && !st.meta[`${a0j.id}:darkroom`]?.importedFor && st.meta[`${a0c.id}:darkroom`]?.importedFor === a0j.id, 'only the RAW of a pair is marked as original');
const albums = (a) => (a?.albums || []).join();
ok(albums(a0j) === 'Reise' && albums(a1) === 'Reise' && albums(au) === 'Reise' && albums(ad) === '', `albums: ${albums(a0j)}|${albums(a1)}|${albums(au)}|${albums(ad)}`);
const after = Object.fromEntries((await api('/api/import')).body.scan.items.map((i) => [i.file, i]));
ok(['Reise/IMG_8100.CR2', 'Reise/IMG_8000.CR2', 'Sonst/DSC_0001.CR2'].every((f) => after[f].status === 'present'), 'now listed as in Immich');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
