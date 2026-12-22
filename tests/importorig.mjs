// "Originale zuordnen": camera originals in the import folder are matched to the
// photos in Immich (sure: name + time; unsure: name only, or time + camera) and
// uploaded into their stack - the Immich photo stays on top, albums/favourite/
// tags/visibility move along. Needs a fresh mock and an empty IMPORT_DIR (the
// app's; read from /api/import) and exiftool.
// Usage: node tests/importorig.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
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
const info = (await api('/api/import')).body;
ok(info.available, 'import folder available: ' + info.dir);
const dir = info.dir;

// ---------------------------------------------------------------- set up Immich + backup folder
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), jpg = by('PHONE_0003.jpg');
const raw = Buffer.from(await (await fetch(`${mock}/api/assets/${cr2.id}/original`, { headers: H })).arrayBuffer());
const jpgBytes = Buffer.from(await (await fetch(`${mock}/api/assets/${jpg.id}/original`, { headers: H })).arrayBuffer());
const tmp = join(out, 'imp-tmp'); mkdirSync(tmp, { recursive: true });
const upload = async (name, file, created) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([await import('node:fs').then((f) => f.readFileSync(file))]), name);
  fd.append('fileCreatedAt', created); fd.append('fileModifiedAt', created); fd.append('filename', name);
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
// an iCloud-like JPEG in Immich (Canon camera in its EXIF)
// another picture than the test photos (those all show the CR2's picture)
const other = Buffer.from(await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 300; c.height = 200;
  const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 300, 0); g.addColorStop(0, '#102030'); g.addColorStop(1, '#f0e0a0');
  x.fillStyle = g; x.fillRect(0, 0, 300, 200); x.fillStyle = '#802020'; x.beginPath(); x.arc(220, 60, 40, 0, 7); x.fill();
  return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer()));
}));
const target = async (name, created, bytes = jpgBytes) => {
  const f = join(tmp, name); writeFileSync(f, bytes);
  exif('-Make=Canon', '-Model=Canon EOS 5D', `-Comment=${name}`, f);
  return upload(name, f, created);
};
// a camera original in the backup folder
const original = (rel, time) => {
  const f = join(dir, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, raw);
  exif(`-DateTimeOriginal=${time}`, '-Model=Canon EOS 5D', f);
};
const tA = await target('IMG_5000.jpg', '2024-03-01T12:00:01.000Z');
const tB = await target('IMG_5001.jpg', '2024-03-02T10:00:00.000Z', other); // another picture: stays unsure
const tC = await target('Bearbeitet.jpg', '2024-03-03T15:30:00.000Z', other);
original('2024/IMG_5000.CR2', '2024:03:01 12:00:00'); // sure
original('2024/IMG_5001.CR2', '2024:03:02 09:00:00'); // unsure: clock corrected later (+1 h)
original('2024/IMG_5002.CR2', '2024:03:03 15:30:00'); // unsure: time + camera, other name
original('2024/IMG_5003.CR2', '2024:03:04 08:00:00'); // no partner
{ // a phone photo with the same number, a year later: another photo, not a partner
  const f = join(tmp, 'IMG_5003.jpg'); writeFileSync(f, jpgBytes);
  exif('-Make=Apple', '-Model=iPhone 13', f);
  await upload('IMG_5003.jpg', f, '2025-02-01T09:00:00.000Z');
}
copyFileSync(join(tmp, 'IMG_5000.jpg'), join(dir, 'notes.txt')); // ignored
writeFileSync(join(dir, 'IMG_0001.CR2'), raw); // already in Immich
// target A: favourite, in an album, tagged, stacked with another photo (A on top)
await fetch(`${mock}/api/assets/${tA}`, { method: 'PUT', headers: H, body: JSON.stringify({ isFavorite: true }) });
const alb = (await (await fetch(`${mock}/api/albums`, { headers: H })).json())[0];
await fetch(`${mock}/api/albums/${alb.id}/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: [tA] }) });
const tag = (await (await fetch(`${mock}/api/tags`, { method: 'PUT', headers: H, body: JSON.stringify({ tags: ['Reise'] }) })).json())[0];
await fetch(`${mock}/api/tags/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ tagIds: [tag.id], assetIds: [tA] }) });
await fetch(`${mock}/api/stacks`, { method: 'POST', headers: H, body: JSON.stringify({ assetIds: [tA, jpg.id] }) });
// target B is archived
await fetch(`${mock}/api/assets/${tB}`, { method: 'PUT', headers: H, body: JSON.stringify({ visibility: 'archive' }) });

// ---------------------------------------------------------------- scan
await page.goto(base + '/#/tools/import');
await page.waitForSelector('.tool h2');
await page.click('.tool-bar button:has-text("durchsuchen")');
await page.waitForFunction(() => /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || ''), null, { timeout: 30000 });
const scan = (await api('/api/import')).body.scan;
const it = Object.fromEntries(scan.items.map((i) => [i.name, i]));
ok(scan.files === 5, 'files found (no .txt): ' + scan.files);
ok(it['IMG_5003.CR2']?.status === 'none' && it['IMG_5003.CR2'].kind === 'othercam' && /anderen Kamera \(Apple iPhone 13\)/.test(it['IMG_5003.CR2'].reason),
  'same name from another camera: no partner ' + JSON.stringify(it['IMG_5003.CR2'] && [it['IMG_5003.CR2'].status, it['IMG_5003.CR2'].reason]));
ok(it['IMG_5000.CR2']?.status === 'sure' && it['IMG_5000.CR2'].target.id === tA, 'A sure: ' + JSON.stringify(it['IMG_5000.CR2']?.reason));
ok(it['IMG_5001.CR2']?.status === 'unsure' && it['IMG_5001.CR2'].target.id === tB && /Zeit weicht um 1 h ab/.test(it['IMG_5001.CR2'].reason), 'B unsure (name, time off): ' + it['IMG_5001.CR2']?.reason);
ok(it['IMG_5002.CR2']?.status === 'unsure' && it['IMG_5002.CR2'].target.id === tC && /Name anders/.test(it['IMG_5002.CR2'].reason), 'C unsure (time + camera): ' + it['IMG_5002.CR2']?.reason);
ok(it['IMG_5003.CR2']?.status === 'none', 'D no partner');
ok(it['IMG_0001.CR2']?.status === 'present', 'E already in Immich');
const tabs = await page.textContent('.imp-tabs');
ok(/Sicher \(1\).*Unsicher \(2\).*Ohne Partner \(1\).*Schon in Immich \(1\)/.test(tabs), 'tabs: ' + tabs);
ok(/1 zuordnen/.test(await page.textContent('.tool-bar button.primary')), 'sure one preselected');
const th = await page.evaluate(async (f) => { const r = await fetch('/api/import/thumb?f=' + encodeURIComponent(f)); return [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]; }, '2024/IMG_5000.CR2');
ok(th[0] === 200 && th[1] === 'image/jpeg' && th[2] > 1000, 'thumbnail of the original ' + th);
const bad = await page.evaluate(async () => (await fetch('/api/import/thumb?f=' + encodeURIComponent('../../../../etc/passwd'))).status);
ok(bad === 404, 'nothing outside the folder: ' + bad);
ok((await api('/api/import/apply', { items: [{ file: '2024/IMG_5003.CR2', target: tA }] })).status === 400, 'unknown pairing refused');
await page.screenshot({ path: `${out}/import_sure.png` });
// unsure tab: pick B
await page.click('.imp-tabs button[data-tab=unsure]');
await page.waitForSelector('.imp-row.unsure');
await page.screenshot({ path: `${out}/import_unsure.png` });
// filter by the reason: B is off by whole hours (time zone), C has another name
ok(it['IMG_5001.CR2'].kind === 'timezone' && it['IMG_5002.CR2'].kind === 'othername', 'reasons as kinds: ' + [it['IMG_5001.CR2'].kind, it['IMG_5002.CR2'].kind]);
const kOpts = await page.$$eval('#imp-kind option', (o) => o.map((x) => [x.value, x.textContent]));
ok(kOpts.length === 3 && /Zeitzone/.test(kOpts.find((o) => o[0] === 'timezone')?.[1]) && /Name anders \(1\)/.test(kOpts.find((o) => o[0] === 'othername')?.[1]), 'filter offers the reasons with counts ' + JSON.stringify(kOpts));
await page.selectOption('#imp-kind', 'othername');
const kRows = await page.$$eval('.imp-row', (r) => r.map((x) => x.dataset.file));
ok(kRows.length === 1 && kRows[0].endsWith('IMG_5002.CR2'), 'filtered: only the one with another name ' + kRows);
await page.screenshot({ path: `${out}/import_kind.png` });
await page.selectOption('#imp-kind', '');
ok((await page.$$('.imp-row')).length === 2, 'filter off: all unsure again');
await page.click('.imp-row[data-file="2024/IMG_5001.CR2"]');
ok(/2 zuordnen/.test(await page.textContent('.tool-bar button.primary')), 'two selected');

// ---------------------------------------------------------------- apply
await page.click('.tool-bar button.primary');
await page.waitForSelector('.modal button.primary, #modal-box button.primary');
ok(/davon 1 unsicher/.test(await page.textContent('#modal-box')), 'dialog names the unsure one');
await page.click('#modal-box button.primary');
await page.waitForFunction(() => /2 Originale hochgeladen/.test(document.querySelector('#toast, .toast')?.textContent || document.body.textContent), null, { timeout: 30000 });
const st = await state();
const nA = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_5000.CR2');
const nB = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_5001.CR2');
ok(nA && nB && !Object.values(st.assets).some((a) => a.originalFileName === 'IMG_5002.CR2'), 'A and B uploaded, C not');
const stackOf = (id) => Object.values(st.stacks).find((s) => s.assets.includes(id));
const sA = stackOf(nA.id), sB = stackOf(nB.id);
ok(sA && sA.primaryAssetId === tA && sA.assets.includes(jpg.id) && sA.assets.length === 3, 'A: in the existing stack, Immich photo on top ' + JSON.stringify(sA));
ok(sB && sB.primaryAssetId === tB && sB.assets.length === 2, 'B: new stack, Immich photo on top');
ok(nA.isFavorite && nA.tags.some((t) => t.value === 'Reise'), 'A: favourite, tag moved');
ok(!nA.albums.includes(alb.albumName) && st.assets[tA].albums.includes(alb.albumName), 'A: the album keeps only the photo on top (Immich shows every stack member there)');
ok(nB.visibility === 'archive', 'B: archived like its photo');
ok(st.meta[`${nA.id}:darkroom`]?.importedFor === tA, 'noted in the metadata');
// rescan: A and B are now in Immich
await page.click('.tool-bar button:has-text("Neu scannen")');
await page.waitForFunction(() => /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || '') && !document.querySelector('.tool-bar button:disabled:not(.primary):not(#imp-single)'), null, { timeout: 30000 });
await page.waitForTimeout(500);
const scan2 = (await api('/api/import')).body.scan;
const it2 = Object.fromEntries(scan2.items.map((i) => [i.name, i.status]));
ok(it2['IMG_5000.CR2'] === 'present' && it2['IMG_5001.CR2'] === 'present' && it2['IMG_5002.CR2'] === 'unsure', 'rescan: ' + JSON.stringify(it2));

// ---------------------------------------------------------------- folder picker: scan only a subfolder
original('2023/Ausflug/IMG_4000.CR2', '2023:08:01 11:00:00');
const tD = await target('IMG_4000.jpg', '2023-08-01T11:00:00.000Z');
ok((await api('/api/import/dirs?path=' + encodeURIComponent('../..'))).status === 400, 'picker: nothing outside the folder');
const top = (await api('/api/import/dirs')).body;
ok(top.path === '' && top.dirs.map((d) => d.name).join() === '2023,2024' && top.files === 1, 'top level: ' + JSON.stringify(top));
await page.click('.imp-folder');
await page.waitForSelector('.imp-dir[data-path="2024"]');
ok(/4 Bilder/.test(await page.textContent('.imp-dir[data-path="2024"]')), 'picker shows the number of photos');
await page.click('.imp-dir[data-path="2023"]');
await page.waitForSelector('.imp-dir[data-path="2023/Ausflug"]');
await page.click('.imp-dir[data-path="2023/Ausflug"]');
await page.waitForFunction(() => /\/2023\/Ausflug/.test(document.querySelector('#modal-box .actions .primary')?.textContent || ''));
await page.screenshot({ path: `${out}/import_picker.png` });
ok(await page.evaluate(() => document.querySelector('#modal-box').getBoundingClientRect().width) >= 680, 'folder picker: a wide window on the desktop');
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /\/2023\/Ausflug/.test(document.querySelector('.imp-folder')?.textContent || '') && /Neu scannen/.test(document.querySelector('.tool-bar')?.textContent || ''), null, { timeout: 30000 });
await page.waitForTimeout(300);
const scan3 = (await api('/api/import')).body.scan;
ok(scan3.path === '2023/Ausflug' && scan3.files === 1 && scan3.items[0].file === '2023/Ausflug/IMG_4000.CR2', 'only the subfolder scanned: ' + JSON.stringify({ path: scan3.path, files: scan3.files }));
// into an album named like the folder (new)
await page.click('.imp-tabs button[data-tab=sure]');
ok(/1 zuordnen/.test(await page.textContent('.tool-bar button.primary')), 'subfolder pair preselected');
await page.click('.tool-bar button.primary');
await page.waitForSelector('#imp-album');
ok(await page.inputValue('#imp-album') === 'Ausflug' && await page.isDisabled('#imp-album'), 'album name suggested from the folder, off by default');
await page.check('#imp-album-on');
await page.waitForFunction(() => /Neues Album „Ausflug“/.test(document.querySelector('#modal-box').textContent));
await page.fill('#imp-album', 'urlaub');
await page.waitForFunction(() => /Vorhandenes Album „Urlaub“/.test(document.querySelector('#modal-box').textContent));
await page.fill('#imp-album', 'Ausflug 2023');
await page.screenshot({ path: `${out}/import_album.png` });
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /Im Album „Ausflug 2023“ \(neu angelegt\)/.test(document.body.textContent), null, { timeout: 30000 });
const st4 = await state();
const nD = Object.values(st4.assets).find((a) => a.originalFileName === 'IMG_4000.CR2');
ok(st4.assets[tD].albums.includes('Ausflug 2023') && nD && !nD.albums.includes('Ausflug 2023'), 'photo on top in the new album, the original below not');
ok(!st4.assets[tA].albums.includes('Ausflug 2023'), 'nothing else in it');
await page.reload();
await page.waitForSelector('.imp-folder');
ok(/\/2023\/Ausflug/.test(await page.textContent('.imp-folder')), 'chosen folder kept after reload');

// ---------------------------------------------------------------- one album per subfolder
// 2025 has photos and subfolders: no album; Hochzeit and Party (no subfolders) each one
const tF = await target('IMG_6000.jpg', '2025-05-01T10:00:00.000Z');
const tG = await target('IMG_6001.jpg', '2025-05-02T10:00:00.000Z');
const tH = await target('IMG_6002.jpg', '2025-05-03T10:00:00.000Z');
const tI = await target('IMG_6003.jpg', '2025-05-04T10:00:00.000Z');
original('2025/IMG_6000.CR2', '2025:05:01 10:00:00');
original('2025/Hochzeit/IMG_6001.CR2', '2025:05:02 10:00:00');
original('2025/Party/IMG_6002.CR2', '2025:05:03 10:00:00');
original('2025/Party/IMG_6003.CR2', '2025:05:04 10:00:00');
await api('/api/import/scan', { path: '2025' });
for (let k = 0; k < 60 && (await api('/api/import')).body.scan.running; k++) await page.waitForTimeout(500);
await page.reload();
await page.waitForFunction(() => /4 zuordnen/.test(document.querySelector('.tool-bar button.primary')?.textContent || ''), null, { timeout: 15000 });
await page.click('.tool-bar button.primary');
await page.waitForSelector('#imp-am-folders');
ok(await page.isHidden('.imp-falbs'), 'folder albums: off until chosen');
await page.check('#imp-am-folders');
await page.waitForSelector('.imp-falb');
const rows = await page.$$eval('.imp-falb', (rs) => rs.map((r) => [r.dataset.dir, r.querySelector('input[type=text]').value, r.textContent]));
ok(rows.length === 2 && rows[0][0] === '2025/Hochzeit' && rows[0][1] === 'Hochzeit' && rows[1][1] === 'Party' && /2 Fotos/.test(rows[1][2]) && /Neu – wird angelegt/.test(rows[1][2]),
  'leaf folders listed with their names ' + JSON.stringify(rows.map((r) => r.slice(0, 2))));
ok(/Nicht als Album \(haben Unterordner\): \/2025 – 1 Foto von dort kommt/.test(await page.textContent('.imp-falbs')), 'the folder with subfolders is no album');
await page.fill('.imp-falb[data-dir="2025/Party"] input[type=text]', '');
ok(await page.isDisabled('#modal-box .actions .primary'), 'empty name: cannot start');
ok(await page.$eval('.imp-falb[data-dir="2025/Party"] .alb-badge', (b) => b.classList.contains('alb-missing')), 'empty name: red badge');
const someAlbum = (await page.evaluate(() => fetch('/api/albums').then((r) => r.json())))[0].name;
await page.fill('.imp-falb[data-dir="2025/Party"] input[type=text]', ` ${someAlbum.toUpperCase()} `);
ok(await page.$eval('.imp-falb[data-dir="2025/Party"] .alb-badge', (b) => b.classList.contains('alb-old') && /Vorhanden · \d+ Foto/.test(b.textContent))
  && await page.$eval('.imp-falb[data-dir="2025/Party"] input[type=text]', (i) => i.classList.contains('alb-in-old')), 'an existing album (any case): green badge with its photo count');
ok(/2 Alben: 1 vorhanden, 1 neu/.test(await page.textContent('#imp-alb-sum')), 'summary: ' + await page.textContent('#imp-alb-sum'));
await page.fill('.imp-falb[data-dir="2025/Party"] input[type=text]', 'Party 2025');
ok(await page.$eval('.imp-falb[data-dir="2025/Party"] .alb-badge', (b) => b.classList.contains('alb-new')) && /2 Alben: 2 neu/.test(await page.textContent('#imp-alb-sum')), 'a new name: blue badge');
ok(!(await page.isDisabled('#modal-box .actions .primary')), 'named again: can start');
await page.screenshot({ path: `${out}/import_folderalbums.png` });
await page.click('#modal-box .actions .primary');
await page.waitForFunction(() => /2 Alben aus Ordnern \(2 neu\)/.test(document.body.textContent), null, { timeout: 30000 });
const st5 = await state();
const inAlb = (id) => st5.assets[id].albums;
ok(inAlb(tG).includes('Hochzeit') && inAlb(tH).includes('Party 2025') && inAlb(tI).includes('Party 2025') && !inAlb(tF).some((a) => a === 'Hochzeit' || a === 'Party 2025' || a === '2025'),
  'Hochzeit and Party 2025 made, the 2025 photo in none ' + JSON.stringify([inAlb(tF), inAlb(tG), inAlb(tH)]));
// ---------------------------------------------------------------- same file name, other file (recompressed copy in Immich)
const tJ = await target('DSC00346.JPG', '2021-10-23T13:55:06.000Z');
{ // the camera's JPEG: same picture, other bytes than the copy in Immich
  const f = join(dir, '2021/DSC00346.JPG'); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, Buffer.concat([jpgBytes, Buffer.alloc(50000, 7)]));
  exif('-DateTimeOriginal=2021:10:23 13:55:06', '-Make=Canon', '-Model=Canon EOS 5D', f);
}
await api('/api/import/scan', { path: '2021' });
for (let k = 0; k < 60 && (await api('/api/import')).body.scan.running; k++) await page.waitForTimeout(500);
const sj = (await api('/api/import')).body.scan.items.find((i) => i.name === 'DSC00346.JPG');
ok(sj?.status === 'sure' && sj.target?.id === tJ && /andere Datei/.test(sj.reason), 'same name, same time, other file: sure ' + JSON.stringify(sj && [sj.status, sj.reason]));
// ---------------------------------------------------------------- image comparison for unsure ones
const preview = execFileSync('exiftool', ['-b', '-PreviewImage', join(dir, '2024/IMG_5000.CR2')], { maxBuffer: 1 << 26 });
const other2 = Buffer.from(await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 300; c.height = 200;
  const x = c.getContext('2d'); x.fillStyle = '#e0e0e0'; x.fillRect(0, 0, 300, 200); x.fillStyle = '#203080'; x.fillRect(30, 120, 240, 60);
  return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer()));
}));
const targetOf = async (name, bytes, created, pad) => {
  const f = join(tmp, `${pad || 0}-${name}`); writeFileSync(f, pad ? Buffer.concat([bytes, Buffer.alloc(pad, 1)]) : bytes);
  exif('-Make=Canon', '-Model=Canon EOS 5D', f);
  return upload(name, f, created);
};
// K: the same picture 2 days off, another picture nearer in time -> the same picture, sure
const kSame = await targetOf('IMG_7100.jpg', preview, '2019-01-03T10:00:00.000Z');
await targetOf('IMG_7100.jpg', other, '2019-01-01T10:30:00.000Z');
original('2019/IMG_7100.CR2', '2019:01:01 10:00:00');
// L: two other pictures -> stays unsure, the user picks
const l1 = await targetOf('IMG_7200.jpg', other, '2019-02-01T11:00:00.000Z', 10);
const l2 = await targetOf('IMG_7200.jpg', other2, '2019-02-02T10:00:00.000Z', 20);
original('2019/IMG_7200.CR2', '2019:02:01 10:00:00');
// M: the same picture twice in Immich (uploaded twice) -> sure, the nearer one
const m1 = await targetOf('IMG_7300.jpg', preview, '2019-03-01T15:00:00.000Z', 30);
await targetOf('IMG_7300.jpg', preview, '2019-03-02T10:00:00.000Z', 40);
original('2019/IMG_7300.CR2', '2019:03:01 10:00:00');
// a folder that never went to Immich
for (const n of [1, 2, 3]) original(`2019/Nie hochgeladen/IMG_900${n}.CR2`, `2017:07:0${n} 08:11:0${n}`);
await page.goto(base + '/#/tools/import');
await page.waitForSelector('.tool h2');
await api('/api/import/scan', { path: '2019' });
for (let k = 0; k < 60 && (await api('/api/import')).body.scan.running; k++) await page.waitForTimeout(500);
const s19 = Object.fromEntries((await api('/api/import')).body.scan.items.map((i) => [i.name, i]));
const K = s19['IMG_7100.CR2'], L = s19['IMG_7200.CR2'], M = s19['IMG_7300.CR2'];
ok(K?.status === 'sure' && K.kind === 'image' && K.target.id === kSame && /dasselbe Foto/.test(K.reason), 'same picture wins over nearer time: sure ' + JSON.stringify(K && [K.status, K.reason, K.cands?.map((c) => c.sim)]));
ok(L?.status === 'unsure' && L.cands?.length === 2 && L.cands.every((c) => c.sim < 0.5) && /Bild weicht ab/.test(L.reason), 'other pictures: unsure, says so ' + JSON.stringify(L && [L.status, L.reason, L.cands?.map((c) => c.sim)]));
ok(M?.status === 'sure' && M.kind === 'duplicates' && M.target.id === m1 && /2× in Immich/.test(M.reason), 'the same picture twice in Immich: sure, the nearer ' + JSON.stringify(M && [M.status, M.reason, M.cands?.map((c) => c.sim)]));
// the folders: the one without any partners on top, flagged; a click filters
await page.reload();
await page.click('#imp-dirs summary');
const drows = await page.$$eval('#imp-dirs tbody tr', (r) => r.map((x) => [x.dataset.dir, x.className, [...x.cells].slice(1, 6).map((c) => c.textContent).join(',')]));
ok(drows.length === 2 && drows[0][0] === '2019/Nie hochgeladen' && /never/.test(drows[0][1]) && drows[0][2] === '3,–,–,3,–' && drows[1][2] === '3,2,1,–,–',
  'folders with their groups, the never uploaded one first ' + JSON.stringify(drows));
ok(/1 Ordner fast ohne Partner/.test(await page.textContent('#imp-dirs summary')), 'summary names it');
await page.screenshot({ path: `${out}/import_dirs.png` });
await page.click('#imp-dirs tr[data-dir="2019/Nie hochgeladen"]');
ok(/Ohne Partner \(3\)/.test(await page.textContent('.imp-tabs')) && /Sicher \(0\)/.test(await page.textContent('.imp-tabs')), 'folder filter: counts of that folder');
await page.click('#imp-dirs tr[data-dir="2019/Nie hochgeladen"]');
ok(/Sicher \(2\)/.test(await page.textContent('.imp-tabs')), 'second click: all folders again');
await page.click('#imp-dirs summary');
// the user picks the other candidate of L
await page.click('.imp-tabs button[data-tab=unsure]');
await page.waitForSelector('.imp-row[data-file="2019/IMG_7200.CR2"] .imp-cand');
// filters: several candidates, threshold of the likeness
const rowsNow = () => page.$$eval('.imp-row', (r) => r.length);
await page.selectOption('#imp-multi', 'single');
ok(await rowsNow() === 0 && /0 von 1/.test(await page.textContent('#imp-filtered')), 'filter "ein Foto": none');
await page.selectOption('#imp-multi', 'multi');
ok(await rowsNow() === 1, 'filter "mehrere Fotos": the one with 2 candidates');
const setSim = (v) => page.$eval('#imp-sim', (e, v) => { e.value = v; e.dispatchEvent(new Event('change')); }, v);
await setSim(50);
ok(await rowsNow() === 0, 'likeness from 50 %: none (best is low)');
await page.selectOption('#imp-sim-op', 'lt');
ok(await rowsNow() === 1 && /unter/.test(await page.$eval('#imp-sim-op', (e) => e.selectedOptions[0].textContent)), 'likeness under 50 %: the one');
await page.click('.imp-simf button');
await page.selectOption('#imp-multi', '');
ok(await rowsNow() === 1 && !(await page.$('#imp-filtered')), 'filters off again');
const pick = L.target.id === l1 ? l2 : l1;
ok((await page.$$('.imp-row[data-file="2019/IMG_7200.CR2"] .imp-cand')).length === 2, 'candidates shown with their likeness');
await page.click(`.imp-row[data-file="2019/IMG_7200.CR2"] .imp-cand[data-id="${pick}"]`);
await page.waitForSelector(`.imp-row[data-file="2019/IMG_7200.CR2"] .imp-cand.active[data-id="${pick}"]`);
ok((await api('/api/import')).body.scan.items.find((i) => i.name === 'IMG_7200.CR2').target.id === pick, 'picked candidate is the target now');
ok((await api('/api/import/choose', { file: '2019/IMG_7200.CR2', target: tA })).status === 400, 'only its own candidates can be picked');
await page.screenshot({ path: `${out}/import_cands.png` });
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
