// Import from the phone / the computer (library → "Import"): files chosen in the browser go in pieces
// to Darkroom and on into Immich; RAW+JPEG become a stack, an album, skipping what is there,
// going on after a lost connection and after a reloaded page, files dropped on the dialog, phone layout.
// Synthetic files only. Needs a fresh mock.
// Usage: node tests/upload.mjs <outdir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = () => fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } }).then((r) => r.json());
const byName = (st, n) => Object.values(st.assets).filter((a) => a.originalFileName === n);

// ---- a "memory card": DCIM/100CANON with RAW+JPEG, a RAW alone, a JPEG alone, camera files
const card = path.join(out, 'upcard');
fs.rmSync(card, { recursive: true, force: true });
const dir = path.join(card, 'DCIM', '100CANON');
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(card, 'MISC'), { recursive: true });
// a tiny valid JPEG; random bytes after its end make every file different (decoders ignore them)
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const when = new Date('2024-06-01T12:00:00Z');
const put = (d, n, data) => { const p = path.join(d, n); fs.writeFileSync(p, data); fs.utimesSync(p, when, when); return p; };
const files = [
  put(dir, 'IMG_0001.JPG', Buffer.concat([JPG, crypto.randomBytes(2000)])),
  put(dir, 'IMG_0001.CR3', crypto.randomBytes(300000)),
  put(dir, 'IMG_0002.JPG', Buffer.concat([JPG, crypto.randomBytes(2000)])),
  put(dir, 'IMG_0003.CR3', crypto.randomBytes(200000)),
  put(path.join(card, 'MISC'), 'CANONMSC.CTG', crypto.randomBytes(100)),
  put(dir, '._IMG_0001.JPG', crypto.randomBytes(100)),
];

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
await page.click('#btn-import');
await page.waitForSelector('#up-dlg');
ok(await page.isVisible('#up-files') && await page.isVisible('#up-folder'), 'desktop: choose files or a folder');
await page.screenshot({ path: `${out}/upload-empty.png` });

// ---- a folder: DCIM with its subfolders (the camera files are left out)
await choose('#up-folder', card);
let sum = await page.textContent('#up-sum');
ok(/^4 Dateien/.test(sum) && /2 RAW/.test(sum) && /2 JPEG/.test(sum), `folder: photos found, camera files left out (${sum})`);
ok(/2 Dateien ohne Foto\/Video/.test(await page.textContent('#up-dlg')), 'says what is left out');
ok(await page.isVisible('#up-mode') && await page.inputValue('#up-mode') === 'stack', 'RAW+JPEG of one shot: stacking offered and preselected');
ok(/1 × RAW\+JPEG/.test(await page.textContent('#up-dlg')), 'one pair found');
await page.selectOption('#up-mode', 'raw');
ok(/3 importieren/.test(await page.textContent('#up-go')), '"only the RAW": the JPEG of the pair is left out');
await page.selectOption('#up-mode', 'stack');
ok(await page.$eval('#up-album-badge', (b) => b.classList.contains('alb-off')), 'no album name: no album (grey)');
await page.fill('#up-album', 'Kartenimport');
ok(await page.$eval('#up-album-badge', (b) => b.classList.contains('alb-new') && /Neu/.test(b.textContent)), 'a new album name: blue badge');
ok(await page.$eval('#up-album', (i) => i.getBoundingClientRect().width > 200), 'the name field stays wide next to the badge');
await page.screenshot({ path: `${out}/upload-chosen.png` });
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
ok(/4 neu in Immich/.test(await page.textContent('#up-result')), `imported (${await page.textContent('#up-result')})`);
ok(/Album „Kartenimport“ angelegt/.test(await page.textContent('#up-dlg')), 'album created');
let st = await state();
const j1 = byName(st, 'IMG_0001.JPG')[0], r1 = byName(st, 'IMG_0001.CR3')[0], j2 = byName(st, 'IMG_0002.JPG')[0], r3 = byName(st, 'IMG_0003.CR3')[0];
ok(j1 && r1 && j2 && r3 && byName(st, 'CANONMSC.CTG').length === 0, 'the files are in Immich, the camera files are not');
ok(r1 && r1.size === 300000, 'the RAW arrived whole');
const stack = Object.values(st.stacks).find((s) => s.assets.includes(j1?.id));
ok(stack && stack.primaryAssetId === j1.id && stack.assets.includes(r1.id), 'RAW+JPEG: one stack, the JPEG on top');
ok(st.meta[`${r1?.id}:darkroom`]?.importedFor === j1?.id, 'the RAW is the original of the JPEG (as with "Originale zuordnen")');
ok(j1?.albums.includes('Kartenimport') && j2?.albums.includes('Kartenimport') && r3?.albums.includes('Kartenimport') && !r1?.albums.includes('Kartenimport'),
  'album: the photos on top (not the RAW below its JPEG)');
ok(String(j2?.fileCreatedAt).startsWith('2024-06-01T12:00:00'), `time of the file as the fallback date (${j2?.fileCreatedAt})`);

// ---- the same files again: skipped
await page.click('text=Weitere importieren');
await choose('#up-files', files.slice(0, 4));
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
ok(/0 neu in Immich · 4 schon vorhanden/.test(await page.textContent('#up-result')), `again: nothing twice (${await page.textContent('#up-result')})`);
st = await state();
ok(byName(st, 'IMG_0001.CR3').length === 1 && byName(st, 'IMG_0002.JPG').length === 1, 'no duplicates in Immich');

// ---- a big file, the page is reloaded in the middle: going on where it stopped
const big = put(dir, 'BIG_0001.CR2', crypto.randomBytes(20 * 1024 * 1024));
let offsets = [];
await page.route('**/api/upload/*?offset=*', async (route) => { offsets.push(+new URL(route.request().url()).searchParams.get('offset')); await new Promise((r) => setTimeout(r, 400)); route.continue().catch(() => {}); });
await page.click('text=Weitere importieren');
await choose('#up-files', [big]);
await page.click('#up-go');
await page.waitForFunction(() => /Datei 1 von 1/.test(document.querySelector('#up-now')?.textContent || ''));
ok(/von 21 MB/.test(await page.textContent('#up-now')), `progress: bytes of the whole (${(await page.textContent('#up-now')).replace(/\s+/g, ' ')})`);
await page.waitForFunction(() => /^[1-9]/.test(document.querySelector('#up-now')?.textContent.split('· ')[2] || '') || /8 MB von/.test(document.querySelector('#up-now')?.textContent || ''), null, { timeout: 20000 });
await page.click('#up-bg');
ok(await page.isVisible('#up-pill') && /Import \d+ %/.test(await page.textContent('#up-pill')), `in the background: shown in the top bar (${await page.textContent('#up-pill')})`);
await page.click('#up-pill');
ok(await page.isVisible('#up-now'), 'the bar opens the dialog again');
await page.unroute('**/api/upload/*?offset=*');
page.on('dialog', (d) => d.accept());
await page.reload();
await page.waitForSelector('#grid .cell');
offsets = [];
await page.route('**/api/upload/*?offset=*', (route) => { offsets.push(+new URL(route.request().url()).searchParams.get('offset')); route.continue(); });
await page.click('#btn-import');
await choose('#up-files', [big]);
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
ok(offsets.length > 0 && offsets[0] >= 8 * 1024 * 1024, `after reloading: goes on at ${offsets[0]} instead of 0`);
st = await state();
ok(byName(st, 'BIG_0001.CR2').length === 1 && byName(st, 'BIG_0001.CR2')[0].size === 20 * 1024 * 1024, 'the big file arrived whole, once');
await page.unroute('**/api/upload/*?offset=*');

// ---- the connection drops: waits and goes on
const net = put(dir, 'NET_0001.JPG', Buffer.concat([JPG, crypto.randomBytes(5000)]));
let failed = 0;
await page.route('**/api/upload/*?offset=*', (route) => { if (!failed++) route.abort('internetdisconnected'); else route.continue(); });
await page.click('text=Weitere importieren');
await choose('#up-files', [net]);
await page.click('#up-go');
await page.waitForSelector('.up-wait', { timeout: 5000 }).catch(() => {});
ok(/Verbindung unterbrochen/.test(await page.textContent('#up-dlg')), 'a lost connection is shown');
await page.waitForSelector('#up-result', { timeout: 20000 });
ok(/1 neu in Immich/.test(await page.textContent('#up-result')) && failed >= 2, 'and the import goes on by itself');
await page.unroute('**/api/upload/*?offset=*');

// ---- a reverse proxy that takes only 1 MB a request: smaller pieces
const prox = put(dir, 'PROXY_0001.CR2', crypto.randomBytes(3 * 1024 * 1024));
const sizes = [];
await page.route('**/api/upload/*?offset=*', (route) => { const n = route.request().postDataBuffer()?.length || 0; sizes.push(n);
  if (n > 1024 * 1024) route.fulfill({ status: 413, body: '<html>413 Request Entity Too Large</html>', contentType: 'text/html' }); else route.continue(); });
await page.click('text=Weitere importieren');
await choose('#up-files', [prox]);
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
st = await state();
ok(byName(st, 'PROXY_0001.CR2')[0]?.size === 3 * 1024 * 1024 && sizes.some((n) => n > 1024 * 1024) && sizes.at(-1) <= 1024 * 1024,
  `a proxy that refuses big pieces: smaller pieces, the file arrives whole (${sizes.length} requests)`);
await page.unroute('**/api/upload/*?offset=*');

// ---- dropped on the dialog
await page.click('text=Weitere importieren');
await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'DROP_0001.CR3', { lastModified: Date.parse('2024-06-02T10:00:00Z') }));
  dt.items.add(new File(['x'], 'notes.txt'));
  document.querySelector('#up-dlg').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
});
await page.waitForFunction(() => /1 Datei/.test(document.querySelector('#up-sum')?.textContent || ''));
ok(true, 'files dropped on the dialog are taken (only photos/videos)');
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 20000 });
ok(byName(await state(), 'DROP_0001.CR3').length === 1, 'and imported');

// ---- from the result into the editor
await page.click('#up-edit');
await page.waitForFunction(() => location.hash.startsWith('#/edit/'));
ok((await page.evaluate(() => location.hash)).includes(byName(await state(), 'DROP_0001.CR3')[0].id), '"Bearbeiten" opens the imported photo');
// ---- one album per subfolder: Reise has photos and subfolders (no album), Tag1 and Tag2 one each
const trip = path.join(out, 'uptrip');
fs.rmSync(trip, { recursive: true, force: true });
for (const d of ['Reise/Tag1', 'Reise/Tag2']) fs.mkdirSync(path.join(trip, d), { recursive: true });
const pic = () => Buffer.concat([JPG, crypto.randomBytes(1500)]);
put(path.join(trip, 'Reise'), 'TRIP_0.JPG', pic());
put(path.join(trip, 'Reise/Tag1'), 'TRIP_1.JPG', pic());
put(path.join(trip, 'Reise/Tag2'), 'TRIP_2.JPG', pic());
put(path.join(trip, 'Reise/Tag2'), 'TRIP_3.JPG', pic());
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
await page.click('#btn-import');
await page.waitForSelector('#up-dlg');
if (await page.isVisible('#up-dlg button:has-text("Weitere importieren")')) await page.click('#up-dlg button:has-text("Weitere importieren")');
await choose('#up-folder', path.join(trip, 'Reise'));
await page.waitForSelector('#up-album-mode');
ok(await page.isVisible('#up-album') && await page.inputValue('#up-album-mode') === 'one', 'folders found: one album for all stays the default');
await page.selectOption('#up-album-mode', 'folders');
await page.waitForSelector('.up-falbs .imp-falb');
const fr = await page.$$eval('.up-falbs .imp-falb', (rs) => rs.map((r) => [r.dataset.path, r.querySelector('input[type=text]').value, r.textContent]));
ok(fr.length === 2 && fr[0][0] === 'Reise/Tag1' && fr[0][1] === 'Tag1' && fr[1][1] === 'Tag2' && /2 Dateien/.test(fr[1][2]) && /Neu – wird angelegt/.test(fr[1][2]), 'leaf folders listed ' + JSON.stringify(fr.map((r) => r.slice(0, 2))));
ok(/Kein Album für Reise \(Ordner mit Unterordnern\)/.test(await page.textContent('.up-falbs')), 'the folder with subfolders gets none');
await page.fill('.imp-falb[data-path="Reise/Tag2"] input[type=text]', '');
ok(await page.isDisabled('#up-go'), 'empty album name: cannot start');
await page.fill('.imp-falb[data-path="Reise/Tag2"] input[type=text]', 'Kartenimport');
ok(/Vorhanden/.test(await page.textContent('.imp-falb[data-path="Reise/Tag2"]')) && !(await page.isDisabled('#up-go')), 'an existing album is recognised');
ok(await page.$eval('.imp-falb[data-path="Reise/Tag2"] .alb-badge', (b) => b.classList.contains('alb-old')) && /2 Alben: 1 vorhanden, 1 neu/.test(await page.textContent('#up-alb-sum')),
  'green badge, summary: ' + await page.textContent('#up-alb-sum'));
await page.screenshot({ path: `${out}/upload-folderalbums.png` });
await page.click('#up-go');
await page.waitForSelector('#up-result', { timeout: 30000 });
const res = await page.$$eval('.up-albres', (x) => x.map((e) => e.textContent));
st = await state();
const al = (n) => byName(st, n)[0]?.albums || [];
ok(res.length === 2 && /„Tag1“ angelegt/.test(res.join()) && /„Kartenimport“ ergänzt/.test(res.join()), 'albums reported ' + JSON.stringify(res));
ok(al('TRIP_1.JPG').includes('Tag1') && al('TRIP_2.JPG').includes('Kartenimport') && al('TRIP_3.JPG').includes('Kartenimport') && !al('TRIP_0.JPG').length,
  'photos in their folder albums, the one in Reise in none ' + JSON.stringify(['TRIP_0.JPG', 'TRIP_1.JPG', 'TRIP_2.JPG'].map(al)));
ok(errs.length === 0, `no page errors ${JSON.stringify(errs)}`);

// ---- phone: no folder button, the way to the memory card explained, CR3 not hidden by the picker
const phone = await browser.newContext({ ...devices['Pixel 7'] });
const mp = await phone.newPage();
await mp.goto(base + '/');
await mp.waitForSelector('#grid .cell');
const bb = await mp.locator('#btn-import').boundingBox();
ok(bb && bb.x >= 0 && bb.x + bb.width <= 412, `phone: the import button fits in the library bar (${JSON.stringify(bb)})`);
await mp.click('#btn-import');
ok(await mp.isVisible('#up-files') && !(await mp.isVisible('#up-folder')), 'phone: choose files (no folder picker on Android)');
ok(/EOS_DIGITAL/.test(await mp.textContent('#up-dlg')) && /Alle auswählen/.test(await mp.textContent('#up-dlg')), 'phone: how to find the memory card');
const [fc] = await Promise.all([mp.waitForEvent('filechooser'), mp.click('#up-files')]);
const acc = await fc.element().getAttribute('accept');
ok(/\.cr3/.test(acc) && /\.jpg/.test(acc) && !/image\//.test(acc), 'the picker asks by file extension (CR3 is no "image" to Android)');
await mp.screenshot({ path: `${out}/upload-phone.png` });
await browser.close();
