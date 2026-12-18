// XMP / AAE in the normal import (library → "Import") and the XMP in the export: sidecars chosen
// with the photos bring metadata and start settings (each optional, as RAW+JPEG stacking); the
// export writes an XMP next to each file, with the settings for an exported original.
// Synthetic files only. Needs a fresh mock and exiftool.
// Usage: node tests/sidecars.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = () => fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } }).then((r) => r.json());
const byName = (st, n) => Object.values(st.assets).filter((a) => a.originalFileName === n)[0];

const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const put = (d, n, data) => { fs.mkdirSync(d, { recursive: true }); const p = path.join(d, n); fs.writeFileSync(p, data); return p; };
const xmp = (attrs, kws = []) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ${attrs}>
 ${kws.length ? `<dc:subject><rdf:Bag>${kws.map((k) => `<rdf:li>${k}</rdf:li>`).join('')}</rdf:Bag></dc:subject>` : ''}
 </rdf:Description></rdf:RDF></x:xmpmeta>`;
const aae = (data) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>adjustmentData</key><data>${deflateRawSync(Buffer.from(JSON.stringify(data))).toString('base64')}</data>
<key>adjustmentFormatIdentifier</key><string>com.apple.photo</string>
<key>adjustmentFormatVersion</key><string>1.0</string>
</dict></plist>`;

const card = path.join(out, 'sidecard');
fs.rmSync(card, { recursive: true, force: true });
const d1 = path.join(card, 'DCIM', '100CANON');
put(d1, 'IMG_0101.JPG', Buffer.concat([JPG, crypto.randomBytes(2000)]));
put(d1, 'IMG_0101.CR3', crypto.randomBytes(200000));
put(d1, 'IMG_0101.xmp', xmp('xmp:Rating="4" crs:Version="18.7" crs:ProcessVersion="15.4" crs:Exposure2012="+0.50" crs:Contrast2012="+15"', ['Urlaub', 'Meer']));
put(d1, 'IMG_0102.JPG', Buffer.concat([JPG, crypto.randomBytes(2000)]));
put(d1, 'IMG_0102.AAE', aae({ metadata: { masterWidth: 4000, masterHeight: 3000, orientation: 1 }, formatVersion: 1,
  adjustments: [{ identifier: 'RKExposureOperation', enabled: true, settings: { inputKeys: { inputEV: 0.66 } } }] }));
put(d1, 'IMG_0103.CR3', crypto.randomBytes(150000));
put(d1, 'IMG_0103.CR3.xmp', xmp('xmp:Rating="2"'));
put(d1, 'IMG_9999.xmp', xmp('xmp:Rating="5"'));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
const choose = async (sel, paths) => {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(sel)]);
  await fc.setFiles(paths);
};

// ---------------------------------------------------------------- import with sidecars
await page.click('#btn-import');
await page.waitForSelector('#up-dlg');
await choose('#up-folder', card);
const sum = await page.textContent('#up-sum');
ok(/^4 Dateien/.test(sum) && /2 XMP, 1 AAE/.test(sum), 'sidecars are no photos, counted with them: ' + sum);
ok(await page.isChecked('#up-side-meta') && await page.isChecked('#up-side-dev'), 'both options on by default');
ok(/1 XMP\/AAE ohne passendes Foto/.test(await page.textContent('#up-dlg')), 'a sidecar without its photo is named');
ok(await page.inputValue('#up-mode') === 'stack', 'RAW+JPEG stacking stays a choice');
await page.screenshot({ path: `${out}/sidecars-import.png` });
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
const res = await page.textContent('#up-result');
ok(/4 neu in Immich/.test(res) && /2 mit Voreinstellungen aus XMP\/AAE/.test(res), 'result: ' + res);
let st = await state();
const r1 = byName(st, 'IMG_0101.CR3'), j1 = byName(st, 'IMG_0101.JPG'), j2 = byName(st, 'IMG_0102.JPG'), r3 = byName(st, 'IMG_0103.CR3');
const m1 = st.meta[`${r1.id}:darkroom`] || {}, m2 = st.meta[`${j2.id}:darkroom`] || {};
ok(Math.abs(m1.presetRecipe?.exposure - 0.5) < 1e-6 && m1.presetRecipe?.contrast === 15 && m1.importedFor === j1.id && m1.presetKind === 'XMP',
  'IMG_0101.xmp: start settings of the RAW, still the original of its JPEG ' + JSON.stringify([m1.presetRecipe, m1.importedFor]));
ok(!st.meta[`${j1.id}:darkroom`]?.presetRecipe, 'not on the JPEG of the pair');
ok(r1.exifInfo.rating === 4 && j1.exifInfo.rating === 4 && r1.tags.map((t) => t.value).sort().join() === 'Meer,Urlaub' && j1.tags.length === 2, 'rating + keywords on the RAW and its JPEG on top');
ok(st.sidecars[r1.id] > 100, 'the XMP went along to Immich');
ok(Math.abs(m2.presetRecipe?.exposure - 0.66) < 1e-6 && m2.presetKind === 'AAE', 'IMG_0102.AAE on the JPEG (no RAW): ' + JSON.stringify(m2.presetRecipe));
ok(r3.exifInfo.rating === 2, 'IMG_0103.CR3.xmp: its rating');
const stack = Object.values(st.stacks).find((s) => s.assets.includes(r1.id));
ok(stack?.primaryAssetId === j1.id, 'RAW+JPEG stacked as before');

// ---------------------------------------------------------------- options off
const card2 = path.join(out, 'sidecard2');
fs.rmSync(card2, { recursive: true, force: true });
const d2 = path.join(card2, 'DCIM', '101CANON');
put(d2, 'IMG_0201.CR3', crypto.randomBytes(120000));
put(d2, 'IMG_0201.xmp', xmp('xmp:Rating="5" crs:Version="18.7" crs:Exposure2012="+1.00"'));
await page.click('#up-dlg .actions button:has-text("Weitere importieren")');
await choose('#up-folder', card2);
await page.uncheck('#up-side-meta');
await page.uncheck('#up-side-dev');
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
st = await state();
const r21 = byName(st, 'IMG_0201.CR3');
ok(r21 && !st.meta[`${r21.id}:darkroom`]?.presetRecipe && !r21.exifInfo.rating && !st.sidecars[r21.id], 'both off: photo only, no settings, no rating, no XMP sent');
await page.keyboard.press('Escape');
await page.click('#up-dlg .actions button:has-text("Schließen"), .modal-close').catch(() => {});

// ---------------------------------------------------------------- export with an XMP
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
const download = async (json) => {
  const job = await page.evaluate(async (json) => (await (await fetch('/api/download', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })).json()), json);
  let j = job;
  for (let i = 0; i < 120 && !['done', 'failed'].includes(j.state); i++) {
    await page.waitForTimeout(250);
    j = await page.evaluate(async (id) => (await fetch(`/api/download/${id}`)).json(), job.id);
  }
  const buf = Buffer.from(await page.evaluate(async (id) => Array.from(new Uint8Array(await (await fetch(`/api/download/${id}/file`)).arrayBuffer())), job.id));
  const f = path.join(out, `sidecar-${job.id}.zip`);
  fs.writeFileSync(f, buf);
  const listing = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-I', '-c',
    'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n: z.read(n).decode("utf-8","replace") if n.endswith(".xmp") else len(z.read(n)) for n in z.namelist()}))', f]).toString());
  return { j, listing };
};
let { j, listing } = await download({ ids: [r1.id], format: 'original', xmp: true, xmpDevelop: true });
const x1 = listing['IMG_0101.xmp'] || '';
ok(j.state === 'done' && j.name.endsWith('.zip') && listing['IMG_0101.CR3'] === 200000, 'original + XMP as a ZIP: ' + Object.keys(listing));
ok(/crs:Exposure2012>\+0\.5</.test(x1) && /crs:Contrast2012>\+15</.test(x1) && /xmp:Rating>4</.test(x1) && /Urlaub/.test(x1) && /HierarchicalSubject|hierarchicalSubject/.test(x1),
  'XMP: settings (from the start settings), rating, keywords');
({ listing } = await download({ ids: [r1.id], format: 'original', xmp: true, xmpDevelop: false }));
ok(listing['IMG_0101.xmp'] && !/crs:Exposure2012/.test(listing['IMG_0101.xmp']) && /xmp:Rating>4</.test(listing['IMG_0101.xmp']), 'without settings: only the metadata');
// the dialog: XMP option, settings only with "Original"
await page.click('#grid .cell >> nth=0', { modifiers: ['Control'] });
await page.click('#sel-export');
const dlg = await page.waitForSelector('.export-dialog', { timeout: 5000 }).catch(() => null);
if (dlg) {
  await page.check('#ex-xmp');
  await page.selectOption('.export-dialog select >> nth=0', 'jpeg');
  ok(await page.isHidden('#ex-xmp-dev') || !(await page.isVisible('#ex-xmp-dev')), 'JPEG: no settings option (they are in the picture)');
  await page.selectOption('.export-dialog select >> nth=0', 'original');
  ok(await page.isVisible('#ex-xmp-dev'), 'Original: settings option');
  await page.screenshot({ path: `${out}/sidecars-export.png` });
} else ok(false, 'export dialog not opened');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
