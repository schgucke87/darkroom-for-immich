// "Originale zuordnen" with Apple .AAE sidecars (edits from Photos / iPhoto /
// Aperture, as a Photos export writes them next to the original): crop and
// sliders become start settings, over those of an XMP of the same file;
// other AAE formats (Markup) are shown, not taken over.  The presets of the
// editor (presets.json) stay untouched.
// Needs a fresh mock, an empty IMPORT_DIR (the app's) and exiftool.
// Usage: node tests/importaae.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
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
  const r = await fetch(path, json === undefined ? {} : { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, json, method]);
const exif = (...args) => execFileSync('exiftool', ['-q', '-q', '-overwrite_original', ...args]);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
// an editor preset: must survive the import (start settings are kept apart)
const myPresets = [{ name: 'Mein Look', recipe: { contrast: 33 } }];
ok((await api('/api/presets', myPresets, 'PUT')).status === 200, 'editor preset saved');
const dir = (await api('/api/import')).body.dir;
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), jpg = by('PHONE_0003.jpg');
const raw = Buffer.from(await (await fetch(`${mock}/api/assets/${cr2.id}/original`, { headers: H })).arrayBuffer());
const jpgBytes = Buffer.from(await (await fetch(`${mock}/api/assets/${jpg.id}/original`, { headers: H })).arrayBuffer());
const tmp = join(out, 'aae-tmp'); mkdirSync(tmp, { recursive: true });
const target = async (name, created) => {
  const f = join(tmp, name); writeFileSync(f, jpgBytes);
  exif('-Make=Canon', '-Model=Canon EOS 5D', `-Comment=${name}`, f);
  const fd = new FormData();
  fd.append('assetData', new Blob([readFileSync(f)]), name);
  fd.append('fileCreatedAt', created); fd.append('fileModifiedAt', created); fd.append('filename', name);
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const original = (rel, time) => {
  const f = join(dir, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, raw);
  exif(`-DateTimeOriginal=${time}`, '-Model=Canon EOS 5D', '-Orientation=1', '-n', f);
};
// an AAE as Photos writes it (synthetic): a property list, the edits as raw-deflated JSON
const aae = (rel, fmt, data, editor = 'com.apple.Photos') => writeFileSync(join(dir, rel), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>adjustmentBaseVersion</key><integer>0</integer>
	<key>adjustmentData</key><data>${deflateRawSync(Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))).toString('base64')}</data>
	<key>adjustmentEditorBundleID</key><string>${editor}</string>
	<key>adjustmentFormatIdentifier</key><string>${fmt}</string>
	<key>adjustmentFormatVersion</key><string>1.10</string>
</dict>
</plist>
`);
const tA = await target('IMG_7000.jpg', '2024-06-01T10:00:00.000Z');
const tB = await target('IMG_7001.jpg', '2024-06-02T10:00:00.000Z');
const tC = await target('IMG_7002.jpg', '2024-06-03T10:00:00.000Z');
original('Apple/IMG_7000.CR2', '2024:06:01 10:00:00');
original('Apple/IMG_7001.CR2', '2024:06:02 10:00:00');
original('Apple/IMG_7002.CR2', '2024:06:03 10:00:00');
// Photos: crop (Core Image, origin bottom left), straighten, the "Noir" filter, light, a retouch
aae('Apple/IMG_7000.AAE', 'com.apple.photo', {
  metadata: { masterWidth: 6000, masterHeight: 4000, orientation: 1 }, formatVersion: 1,
  adjustments: [
    { identifier: 'Crop', enabled: true, settings: { xOrigin: 1500, yOrigin: 400, width: 3000, height: 3200, straightenAngle: 2, pitch: 0, yaw: 0 } },
    { identifier: 'Effect', enabled: true, settings: { effectName: '3DNoir', effectIntensity: 1, effectVersion: 1 } },
    { identifier: 'SmartTone', enabled: true, settings: { inputLight: 0.25, offsetExposure: 0, offsetHighlights: 0, offsetShadows: 0, offsetBlackPoint: 0, offsetBrightness: 0, offsetContrast: 0, offsetLocalLight: 0 } },
    { identifier: 'Retouch', enabled: true, settings: { inputStrokes: [] } },
    { identifier: 'SmartColor', enabled: false, settings: { inputColor: 1 } },
  ] });
// ... and an XMP of the same file: rating + its own sliders (the AAE wins where both set something)
writeFileSync(join(dir, 'Apple/IMG_7000.xmp'), `<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmp:Rating="3" crs:Version="18.7" crs:ProcessVersion="15.4" crs:Contrast2012="+10" crs:Texture="+15"/>
 </rdf:RDF>
</x:xmpmeta>
`);
// iPhoto / Aperture (legacy operations, IMG_O name of a Photos export)
aae('Apple/IMG_O7001.AAE', 'com.apple.photo', {
  metadata: { masterWidth: 5184, masterHeight: 3456, orientation: 1 }, formatVersion: 1,
  adjustments: [
    { identifier: 'RKRawDecodeOperation', enabled: true, settings: { inputKeys: { inputBoostAmount: 1 } } },
    { identifier: 'RKExposureOperation', enabled: true, settings: { inputKeys: { inputEV: 0.66, inputBrightness: 0, inputRecoveryEV: 0 } } },
    { identifier: 'RKEnhanceOperation', enabled: true, settings: { inputKeys: { inputContrast: 0.09, inputSaturation: 1.24, inputVibrancy: 0, inputDefinition: 0 } } },
  ] }, 'com.apple.OSX.legacy');
// Markup: drawings, nothing to translate
aae('Apple/IMG_7002.AAE', 'com.apple.Markup', 'not json');

// ---------------------------------------------------------------- scan: the sidecars are listed
await page.goto(base + '/#/tools/import');
await page.waitForSelector('.imp-folder');
await page.click('.tool-bar button:has-text("durchsuchen")');
await page.waitForFunction(() => /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || ''), null, { timeout: 30000 });
const items = Object.fromEntries((await api('/api/import')).body.scan.items.map((i) => [i.name, i]));
const iA = items['IMG_7000.CR2'], iB = items['IMG_7001.CR2'], iC = items['IMG_7002.CR2'];
ok(iA?.status === 'sure' && iA.aae?.file === 'Apple/IMG_7000.AAE' && iA.xmp?.file === 'Apple/IMG_7000.xmp', 'AAE and XMP found');
ok(iB?.aae?.file === 'Apple/IMG_O7001.AAE', 'IMG_O name found: ' + iB?.aae?.file);
ok(iC?.aae?.unsupported === 'Markierungen' && !iC.aae.develop.length, 'Markup recognised, nothing to take over');
const rowText = (f) => page.textContent(`.imp-row[data-file="${f}"] .imp-aae`);
const rA = await rowText('Apple/IMG_7000.CR2');
ok(/^AAE: Zuschnitt, Ausrichten, Filter „Schwarz“, Licht, Retuschieren nicht übernommen$/.test(rA), 'row A: ' + rA);
ok(/^AAE: Belichtung, Kontrast\/Sättigung$/.test(await rowText('Apple/IMG_7001.CR2')), 'row B (iPhoto)');
ok(/nicht übernehmbar \(Markierungen\)/.test(await rowText('Apple/IMG_7002.CR2')), 'row C (Markup)');
await page.screenshot({ path: `${out}/aae_list.png` });

// ---------------------------------------------------------------- apply
await page.click('.tool-bar button.primary');
await page.waitForSelector('#imp-xmp-dev');
const dlg = await page.textContent('#modal-box');
ok(/1 Original hat eine XMP-Datei, 2 Originale haben eine AAE-Datei/.test(dlg) && /\(2 mit Zuschnitt\/Reglern; AAE:/.test(dlg), 'dialog names XMP and AAE: ' + dlg.match(/\d+ Original[^:]*:/)?.[0]);
await page.screenshot({ path: `${out}/aae_dialog.png` });
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /3 Originale hochgeladen.*2 mit XMP\/AAE-Voreinstellungen/.test(document.body.textContent), null, { timeout: 30000 });
const st = await state();
const nOf = (n) => Object.values(st.assets).find((a) => a.originalFileName === n);
const nA = nOf('IMG_7000.CR2'), nB = nOf('IMG_7001.CR2'), nC = nOf('IMG_7002.CR2');
const mA = st.meta[`${nA.id}:darkroom`] || {}, mB = st.meta[`${nB.id}:darkroom`] || {};
const pA = mA.presetRecipe || {}, pB = mB.presetRecipe || {};
ok(JSON.stringify(pA.geometry?.crop) === '[0.25,0.1,0.5,0.8]' && pA.geometry?.angle === -2, 'crop (y from the bottom) + straighten: ' + JSON.stringify(pA.geometry));
ok(pA.saturation === -100 && pA.contrast === 45 && pA.blacks === -20 && pA.texture === 15 && Math.abs(pA.exposure - 0.15) < 1e-6 && pA.shadows > 5,
  'Noir + light over the XMP (contrast from the AAE, texture from the XMP): ' + JSON.stringify(pA));
ok(mA.presetKind === 'XMP+AAE' && mA.presetFrom === 'IMG_7000.xmp + IMG_7000.AAE' && /Retuschieren nicht übernommen/.test((mA.presetNotes || []).join()), 'A: from both ' + JSON.stringify([mA.presetKind, mA.presetFrom, mA.presetNotes]));
ok(nA.exifInfo.rating === 3, 'XMP metadata still taken over');
ok(Math.abs(pB.exposure - 0.66) < 1e-6 && pB.contrast === 9 && pB.saturation === 24 && mB.presetKind === 'AAE' && mB.presetFrom === 'IMG_O7001.AAE', 'B (iPhoto): ' + JSON.stringify([pB, mB.presetFrom]));
ok(!st.meta[`${nC.id}:darkroom`]?.presetRecipe, 'C (Markup): no start settings');
const pre = (await api('/api/presets')).body;
ok(JSON.stringify(pre) === JSON.stringify(myPresets), 'editor presets untouched: ' + JSON.stringify(pre));

// ---------------------------------------------------------------- library badge + editor
await page.goto(base + '/#/');
await page.reload();
await page.waitForSelector('#grid .cell img');
const badge = (id) => page.$eval(`#grid .cell[data-id="${id}"]`, (c) => c.querySelector('.tag.preset')?.textContent || null).catch(() => 'no cell');
ok(await badge(tA) === 'XMP+AAE' && await badge(tB) === 'AAE' && await badge(tC) === null, `badges: ${await badge(tA)}, ${await badge(tB)}, ${await badge(tC)}`);
await page.goto(`${base}/#/edit/${nB.id}`);
await page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && window.__darkroom.id === id, nB.id, { timeout: 30000 });
const ed = await page.evaluate(() => ({ exp: window.__darkroom.recipe.exposure, badge: document.querySelector('#exif .preset-badge')?.textContent }));
ok(Math.abs(ed.exp - 0.66) < 1e-6 && ed.badge === 'AAE-Voreinstellungen', 'editor: AAE start settings ' + JSON.stringify(ed));
ok(/Voreinstellungen aus IMG_O7001\.AAE übernommen: Belichtung/.test(await page.textContent('body')), 'toast names the AAE');
await page.click('#btn-reset');
await page.waitForTimeout(500);
await page.click('#btn-discard-more');
ok(/Zurück zu den AAE-Voreinstellungen/.test(await page.locator('#discard-menu button', { hasText: 'Änderungen verwerfen' }).textContent()), 'discard: back to the AAE start settings');
await page.keyboard.press('Escape');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
