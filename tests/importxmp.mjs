// "Originale zuordnen" with XMP sidecars: the sidecar is sent along, rating /
// keywords / description land on the original and the photo on top of the
// stack, the develop settings become start settings of the original (badge in
// the library, used by the editor, no draft until something is changed).
// Needs a fresh mock, an empty IMPORT_DIR (the app's) and exiftool.
// Usage: node tests/importxmp.mjs <outdir>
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
const tmp = join(out, 'xmp-tmp'); mkdirSync(tmp, { recursive: true });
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
const tA = await target('IMG_6000.jpg', '2024-05-01T10:00:00.000Z');
const tB = await target('IMG_6001.jpg', '2024-05-02T10:00:00.000Z');
original('Urlaub/IMG_6000.CR2', '2024:05:01 10:00:00');
original('Urlaub/IMG_6001.CR2', '2024:05:02 10:00:00');
// a sidecar as raw converters write it (synthetic)
writeFileSync(join(dir, 'Urlaub/IMG_6000.xmp'), `<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:lr="http://ns.adobe.com/lightroom/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmp:Rating="4" crs:Version="18.7" crs:ProcessVersion="15.4" crs:WhiteBalance="As Shot"
   crs:Exposure2012="+0.50" crs:Contrast2012="+20" crs:Highlights2012="-30" crs:HueAdjustmentRed="10"
   crs:Sharpness="40" crs:ColorNoiseReduction="25"
   crs:HasCrop="True" crs:CropTop="0.1" crs:CropLeft="0.25" crs:CropBottom="0.9" crs:CropRight="0.75" crs:CropAngle="0">
   <dc:subject><rdf:Bag><rdf:li>Familie</rdf:li><rdf:li>Italien</rdf:li></rdf:Bag></dc:subject>
   <lr:hierarchicalSubject><rdf:Bag><rdf:li>Familie</rdf:li><rdf:li>Orte|Italien</rdf:li></rdf:Bag></lr:hierarchicalSubject>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">Am See</rdf:li></rdf:Alt></dc:description>
   <crs:MaskGroupBasedCorrections><rdf:Seq>
    <rdf:li><rdf:Description crs:What="Correction" crs:CorrectionAmount="0.5" crs:CorrectionActive="true" crs:CorrectionName="Background"
      crs:LocalExposure2012="0" crs:LocalSaturation="-0.2" crs:LocalClarity2012="-0.4">
     <crs:MainCurve><rdf:Seq><rdf:li>0,0</rdf:li><rdf:li>129,104</rdf:li><rdf:li>255,231</rdf:li></rdf:Seq></crs:MainCurve>
     <crs:CorrectionMasks><rdf:Seq><rdf:li crs:What="Mask/Image" crs:MaskSubType="0" crs:MaskInverted="false"/></rdf:Seq></crs:CorrectionMasks>
    </rdf:Description></rdf:li>
    <rdf:li><rdf:Description crs:What="Correction" crs:CorrectionAmount="1" crs:CorrectionActive="true" crs:CorrectionName="Sky"
      crs:LocalDehaze="0.3" crs:LocalTemperature="-0.1">
     <crs:CorrectionMasks><rdf:Seq><rdf:li crs:What="Mask/Image" crs:MaskSubType="2"/></rdf:Seq></crs:CorrectionMasks>
    </rdf:Description></rdf:li>
    <rdf:li><rdf:Description crs:What="Correction" crs:CorrectionAmount="1" crs:CorrectionActive="true" crs:LocalExposure2012="1">
     <crs:CorrectionMasks><rdf:Seq><rdf:li crs:What="Mask/Gradient"/></rdf:Seq></crs:CorrectionMasks>
    </rdf:Description></rdf:li>
   </rdf:Seq></crs:MaskGroupBasedCorrections>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`);

// ---------------------------------------------------------------- scan: the sidecar is listed
await page.goto(base + '/#/tools/import');
await page.waitForSelector('.imp-folder');
await page.click('.tool-bar button:has-text("durchsuchen")');
await page.waitForFunction(() => /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || ''), null, { timeout: 30000 });
const items = Object.fromEntries((await api('/api/import')).body.scan.items.map((i) => [i.name, i]));
ok(items['IMG_6000.CR2']?.status === 'sure' && items['IMG_6000.CR2'].xmp?.file === 'Urlaub/IMG_6000.xmp', 'sidecar found');
ok(!items['IMG_6001.CR2']?.xmp, 'no sidecar for the other');
const row = await page.textContent('.imp-row[data-file="Urlaub/IMG_6000.CR2"] .imp-xmp');
ok(/Zuschnitt/.test(row) && /Regler/.test(row) && /Farbmischer/.test(row) && /★★★★/.test(row) && /2 Stichwörter/.test(row) && /Beschreibung/.test(row), 'row: ' + row);
await page.screenshot({ path: `${out}/xmp_list.png` });

// ---------------------------------------------------------------- apply
await page.click('.tool-bar button.primary');
await page.waitForSelector('#imp-xmp-meta');
ok(await page.isChecked('#imp-xmp-meta') && await page.isChecked('#imp-xmp-dev'), 'both XMP options on by default');
ok(/1 Original hat eine XMP-Datei/.test(await page.textContent('#modal-box')), 'dialog names the sidecar');
await page.screenshot({ path: `${out}/xmp_dialog.png` });
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /2 Originale hochgeladen.*1 mit XMP-Voreinstellungen/.test(document.body.textContent), null, { timeout: 30000 });
const st = await state();
const nA = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_6000.CR2');
const nB = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_6001.CR2');
ok(st.sidecars[nA.id] > 100 && !st.sidecars[nB.id], 'sidecar sent with the upload');
ok(nA.exifInfo.rating === 4 && nA.exifInfo.description === 'Am See', 'original: rating, description');
ok(st.assets[tA].exifInfo.rating === 4 && st.assets[tA].exifInfo.description === 'Am See', 'photo on top: rating, description');
const tagNames = (a) => a.tags.map((t) => t.value).sort().join();
ok(tagNames(nA) === 'Familie,Orte/Italien' && tagNames(st.assets[tA]) === 'Familie,Orte/Italien', 'keywords (hierarchy) on both: ' + tagNames(st.assets[tA]));
const meta = st.meta[`${nA.id}:darkroom`] || {};
const pr = meta.presetRecipe || {};
ok(Math.abs(pr.exposure - 0.5) < 1e-6 && pr.contrast === 20 && pr.highlights === -30 && pr.hsl?.hue[0] === 10, 'sliders + colour mixer: ' + JSON.stringify(pr).slice(0, 120));
ok(JSON.stringify(pr.geometry?.crop) === JSON.stringify([0.25, 0.1, 0.5, 0.8]), 'crop: ' + JSON.stringify(pr.geometry));
ok((meta.presetNotes || []).join() === 'Zuschnitt,Regler,Farbmischer,Masken (Motiv/Himmel),1 Maske nicht übernommen' && meta.presetFrom === 'IMG_6000.xmp', 'notes: ' + meta.presetNotes);
const [mBg, mSky] = pr.masks || [];
ok(pr.masks?.length === 2 && mBg.type === 'subject' && mBg.invert && mBg.adj.exposure < -0.2 && mBg.adj.saturation === -10 && mBg.adj.clarity === -20
  && mSky.type === 'sky' && !mSky.invert && mSky.adj.dehaze === 30 && mSky.adj.temp === -10, 'AI masks: background = inverted subject (curve as exposure), sky: ' + JSON.stringify(pr.masks?.map((m) => [m.type, m.invert, m.adj])));
ok(!st.meta[`${nB.id}:darkroom`]?.presetRecipe, 'no sidecar, no start settings');

// ---------------------------------------------------------------- library badge
await page.goto(base + '/#/');
await page.reload();
await page.waitForSelector('#grid .cell img');
const cellA = await page.$eval(`#grid .cell[data-id="${tA}"]`, (c) => c.querySelector('.tag.preset')?.textContent).catch(() => 'no cell');
const cellB = await page.$eval(`#grid .cell[data-id="${tB}"]`, (c) => !!c.querySelector('.tag.preset')).catch(() => 'no cell');
ok(cellA === 'XMP' && cellB === false, `badge on the stack with start settings (${cellA}, ${cellB})`);
ok(!(await page.$(`#grid .cell[data-id="${tA}"] .tag.draft`)), 'no draft badge');

// ---------------------------------------------------------------- editor starts with them, no draft
await page.goto(`${base}/#/edit/${nA.id}`);
await page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && window.__darkroom.id === id, nA.id, { timeout: 30000 });
const ed = await page.evaluate(() => ({ exp: window.__darkroom.recipe.exposure, crop: window.__darkroom.recipe.geometry.crop, badge: document.querySelector('#exif .preset-badge')?.textContent }));
ok(Math.abs(ed.exp - 0.5) < 1e-6 && JSON.stringify(ed.crop) === '[0.25,0.1,0.5,0.8]' && ed.badge === 'XMP-Voreinstellungen', 'editor uses the start settings ' + JSON.stringify(ed));
ok(/Voreinstellungen aus IMG_6000\.xmp übernommen: Zuschnitt, Regler, Farbmischer, Masken/.test(await page.textContent('body')), 'toast names them');
await page.waitForTimeout(2000);
await page.goto(base + '/#/');
await page.waitForSelector('#grid .cell img');
await page.waitForTimeout(800);
ok((await api('/api/drafts')).body.count === 0, 'opening and leaving: no draft');
// a change makes a draft; discarding goes back to the start settings
await page.goto(`${base}/#/edit/${nA.id}`);
await page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && window.__darkroom.id === id, nA.id, { timeout: 30000 });
await page.click('#btn-reset');
await page.waitForTimeout(2200);
ok((await api('/api/drafts')).body.count === 1, 'reset to defaults = a change: draft');
await page.click('#btn-discard-more');
const discardItem = page.locator('#discard-menu button', { hasText: 'Änderungen verwerfen' });
ok(/Zurück zu den XMP-Voreinstellungen/.test(await discardItem.textContent()), 'discard leads back to the start settings');
await discardItem.click();
await page.waitForTimeout(2200);
const back = await page.evaluate(() => window.__darkroom.recipe.exposure);
ok(Math.abs(back - 0.5) < 1e-6 && (await api('/api/drafts')).body.count === 0, 'discarded: start settings again, no draft');
// the viewer's picker shows the stack: the photo on top and the camera original
const picker = async (id) => {
  await page.goto(`${base}/#/view/${id}`);
  await page.waitForFunction((id) => window.__darkroom?.vInfo?.asset?.id === id || document.querySelector('#v-vers-strip .vv-item.current'), id, { timeout: 15000 }).catch(() => {});
  await page.waitForSelector('#v-vers-strip .vv-item', { timeout: 15000 }).catch(() => {});
  return page.evaluate(() => ({ hidden: document.querySelector('#v-vers').classList.contains('hidden'), title: document.querySelector('#v-vers-title').textContent,
    items: [...document.querySelectorAll('#v-vers-strip .vv-item')].map((b) => [b.dataset.id, b.querySelector('.vv-label').textContent, b.classList.contains('current')]),
    del: document.querySelectorAll('#v-vers-strip .vv-del').length }));
};
let pk = await picker(tA);
ok(!pk.hidden && pk.title === '2 im Stapel' && pk.items.length === 2 && pk.del === 2, 'viewer: stack picker (both deletable) ' + JSON.stringify(pk));
ok(pk.items[0][0] === nA.id && pk.items[0][1] === 'OriginalCR2' && pk.items[1][0] === tA && pk.items[1][1] === 'JPGoben im Stapel' && pk.items[1][2], 'picker: original + photo on top (current)');
await page.click(`#v-vers-strip .vv-item[data-id="${nA.id}"]`);
await page.waitForFunction((id) => location.hash === `#/view/${id}` && document.querySelector('#v-vers-strip .vv-item.current')?.dataset.id === id, nA.id, { timeout: 15000 }).catch(() => {});
ok(await page.evaluate((id) => document.querySelector('#v-vers-strip .vv-item.current')?.dataset.id === id, nA.id), 'picker: switch to the camera original');
pk = await picker(tB);
ok(!pk.hidden && pk.items.length === 2, 'picker also without XMP: ' + pk.title);
// start settings read again: a stale one (as before a fix in the translation) is replaced
{
  const cur = (await state()).meta[`${nA.id}:darkroom`];
  await fetch(`${mock}/api/assets/${nA.id}/metadata`, { method: 'PUT', headers: H,
    body: JSON.stringify({ items: [{ key: 'darkroom', value: { ...cur, presetRecipe: { ...cur.presetRecipe, exposure: 0.1, temp: 7 } } }] }) });
  await page.goto(base + '/#/tools/import');
  await page.waitForSelector('#imp-refresh');
  await page.click('#imp-refresh');
  await page.click('#confirm-go');
  await page.waitForFunction(() => /1 Voreinstellung aktualisiert \(exposure, temp\)|1 Voreinstellung aktualisiert \(.*Weißabgleich/.test(document.body.textContent), null, { timeout: 30000 });
  const fixed = (await state()).meta[`${nA.id}:darkroom`];
  ok(Math.abs(fixed.presetRecipe.exposure - 0.5) < 1e-6 && fixed.presetRecipe.temp === undefined && fixed.importedFor === tA && fixed.presetFrom === 'IMG_6000.xmp',
    're-read: start settings from the XMP again, the rest kept ' + JSON.stringify([fixed.presetRecipe.exposure, fixed.presetRecipe.temp, fixed.importedFor]));
  const again = (await api('/api/import/refresh-presets', {})).body;
  let r = again;
  for (let i = 0; i < 60 && r.running; i++) { await page.waitForTimeout(200); r = (await api('/api/import/refresh-presets')).body; }
  ok(r.result.changed.length === 0 && r.result.same === 1, 'a second time: nothing to change ' + JSON.stringify(r.result));
}
// saving a version: the badge goes
const sv = (await api(`/api/export/${nA.id}`, { recipe: { exposure: 0.5 }, mode: 'duplicate' })).body;
ok(sv?.editId, 'version saved');
await page.goto(base + '/#/');
await page.reload();
await page.waitForSelector('#grid .cell img');
ok(!(await page.$('#grid .tag.preset')), 'no XMP badge after saving a version');
{
  let r = (await api('/api/import/refresh-presets', {})).body;
  for (let i = 0; i < 60 && r.running; i++) { await page.waitForTimeout(200); r = (await api('/api/import/refresh-presets')).body; }
  ok(r.result.changed.length === 0 && r.result.versions + r.result.same <= 1, 'with a saved version: left alone ' + JSON.stringify(r.result));
}
pk = await picker(sv.editId);
ok(pk.title === '3 im Stapel' && pk.items.map((i) => i[0]).join() === [nA.id, sv.editId, tA].join() && pk.del === 2, 'picker with a version (version + JPG deletable, not the CR2): ' + JSON.stringify(pk));
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
