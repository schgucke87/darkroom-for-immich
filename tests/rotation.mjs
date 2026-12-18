// Tool "Falsch gedreht": photos not the right way up are found with Immich's ML
// (tests/mock_ml.py in "orient" mode: a photo is upright when its bright part is on
// top), shown with a turned preview and turned for good without loss (the original
// is replaced; the old one goes to the trash). "so lassen" is remembered.
// Needs a fresh mock, mock_ml on :3003 and exiftool.
// Usage: node tests/rotation.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const ml = process.env.ML || 'http://localhost:3003';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
const api = async (path, json) => (await fetch(base + path, json === undefined ? {} : { method: 'POST', headers: H, body: JSON.stringify(json) })).json();

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
// photos with a bright "sky" on one side (made in the browser)
const jpeg = (side, type = 'image/jpeg', face = null) => page.evaluate(async ([side, type, face]) => {
  const portrait = side === 'top' || side === 'bottom';
  const c = document.createElement('canvas'); c.width = portrait ? 300 : 400; c.height = portrait ? 400 : 300;
  const x = c.getContext('2d');
  x.fillStyle = '#304020'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#e8f0ff';
  const k = 0.3;
  if (side === 'top') x.fillRect(0, 0, c.width, c.height * k);
  if (side === 'bottom') x.fillRect(0, c.height * (1 - k), c.width, c.height * k);
  if (side === 'left') x.fillRect(0, 0, c.width * k, c.height);
  if (side === 'right') x.fillRect(c.width * (1 - k), 0, c.width * k, c.height);
  x.fillStyle = '#806040'; x.fillRect(c.width * 0.45, c.height * 0.45, 30 + Math.random() * 20, 30);
  // a "face" for mock_ml (pure red): found only in the top left quarter
  if (face) { x.fillStyle = '#ff0000'; x.fillRect(c.width * 0.35, face === 'tl' ? c.height * 0.1 : c.height * 0.75, 40, 40); }
  const b = await new Promise((r) => c.toBlob(r, type, 0.9));
  return Array.from(new Uint8Array(await b.arrayBuffer()));
}, [side, type, face]);
const upload = async (name, bytes, t) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([Uint8Array.from(bytes)]), name);
  fd.append('fileCreatedAt', t); fd.append('fileModifiedAt', t); fd.append('filename', name);
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const ids = {};
const plan = [['UP_1.jpg', 'top'], ['LEFT_1.jpg', 'left'], ['RIGHT_1.jpg', 'right'], ['DOWN_1.jpg', 'bottom'], ['UP_2.jpg', 'top'], ['SIDE_PNG.png', 'left', 'image/png']];
for (const [i, [n, side, type]] of plan.entries()) ids[n] = await upload(n, await jpeg(side, type), `2024-03-0${i + 1}T10:00:00.000Z`);
const alb = await (await fetch(`${mock}/api/albums`, { method: 'POST', headers: H, body: JSON.stringify({ albumName: 'Drehtest', assetIds: Object.values(ids) }) })).json();
await fetch(`${mock}/api/assets/${ids['LEFT_1.jpg']}`, { method: 'PUT', headers: H, body: JSON.stringify({ isFavorite: true }) });

// without the ML service: a hint, no scan
await page.goto(base + '/#/tools/rotation');
await page.waitForSelector('#tool-body h2, .tool-head h2');
ok(/Immich-KI/.test(await page.textContent('body')), 'no ML address: hint to set it up');
const r0 = await fetch(base + '/api/rotation/scan', { method: 'POST', headers: H, body: '{}' });
ok(r0.status === 400, 'scan without ML refused ' + r0.status);

await fetch(base + '/api/server/settings', { method: 'PUT', headers: H, body: JSON.stringify({ mlUrl: ml }) });
await fetch(ml + '/mock/scene', { method: 'POST', headers: H, body: JSON.stringify({ scene: 'landscape', orient: true }) });
await page.reload();
await page.waitForFunction(() => document.querySelector('#rot-album-q'));
await page.waitForTimeout(500); // the album list
await page.click('#rot-album-q');
ok((await page.$$('.acombo-list li[data-id]')).length >= 2, 'album list opens on focus');
await page.fill('#rot-album-q', 'dreh');
const hits = await page.$$eval('.acombo-list li[data-id]', (l) => l.map((x) => x.textContent));
ok(hits.length === 2 && /Drehtest/.test(hits[1]), 'typing filters the albums ' + JSON.stringify(hits));
await page.keyboard.press('Enter');
ok(await page.$eval('#rot-album', (w) => w.dataset.value) === alb.id && await page.inputValue('#rot-album-q') === 'Drehtest', 'album chosen');
await page.click('#rot-album-q');
await page.fill('#rot-album-q', 'xyz');
ok(/Kein Album/.test(await page.textContent('.acombo-list')), 'nothing found: said so');
await page.keyboard.press('Escape');
ok(await page.inputValue('#rot-album-q') === 'Drehtest', 'Escape keeps the chosen album');
await page.click('#rot-scan');
await until(async () => !(await api('/api/rotation')).scan.running && (await api('/api/rotation')).scan.scannedAt);
const scan = (await api('/api/rotation')).scan;
ok(!scan.error && scan.photos === 6, `album scanned: ${scan.photos} photos ${scan.error || ''}`);
const by = Object.fromEntries(scan.items.map((it) => [it.name, it]));
ok(!by['UP_1.jpg'] && !by['UP_2.jpg'], 'upright photos: no suggestion');
ok(by['LEFT_1.jpg']?.rot === 1, 'bright left: 90° clockwise ' + JSON.stringify(by['LEFT_1.jpg']?.p));
ok(by['RIGHT_1.jpg']?.rot === 3, 'bright right: 90° counter-clockwise ' + by['RIGHT_1.jpg']?.rot);
ok(by['DOWN_1.jpg']?.rot === 2, 'upside down: 180° ' + by['DOWN_1.jpg']?.rot);
ok(by['SIDE_PNG.png']?.rot === 1 && by['SIDE_PNG.png'].ext === 'png', 'PNG found too');
ok(scan.items.every((it) => it.status === 'sure'), 'all sure: ' + scan.items.map((it) => it.status + Math.max(...it.p).toFixed(2)));

// the list: preview turned as suggested, lossless ones preselected
await page.waitForSelector('.rot-row');
const rows = await page.$$eval('.rot-row', (rs) => rs.map((r) => ({ id: r.dataset.id, checked: r.querySelector('input').checked, dis: r.querySelector('input').disabled,
  tf: r.querySelectorAll('.rot-thumb img')[1].style.transform, warn: !!r.querySelector('.warn') })));
ok(rows.length === 4, '4 rows ' + rows.length);
const row = (n) => rows.find((r) => r.id === ids[n]);
ok(row('LEFT_1.jpg').checked && row('LEFT_1.jpg').tf === 'rotate(90deg)', 'turned preview, preselected');
ok(row('SIDE_PNG.png').dis && !row('SIDE_PNG.png').checked && row('SIDE_PNG.png').warn, 'PNG: not lossless, cannot be ticked, hint to the editor');
ok(/3 drehen/.test(await page.textContent('#rot-go')), 'button: 3 drehen');
await page.screenshot({ path: `${out}/rotation.png` });

// "so lassen" for the upside-down one: remembered, gone from the list
await page.click(`.rot-row[data-id="${ids['DOWN_1.jpg']}"] [data-rot="0"]`);
await page.waitForFunction((id) => !document.querySelector(`.rot-row[data-id="${id}"]`), ids['DOWN_1.jpg']);
ok(/2 drehen/.test(await page.textContent('#rot-go')), 'after "so lassen": 2 drehen');
// another turn chosen by hand for the right one: 180 instead of 270
await page.click(`.rot-row[data-id="${ids['RIGHT_1.jpg']}"] [data-rot="2"]`);
ok(await page.$eval(`.rot-row[data-id="${ids['RIGHT_1.jpg']}"] .rot-thumb:nth-of-type(2) img`, (i) => i.style.transform) === 'rotate(180deg)', 'chosen turn shown');
await page.click(`.rot-row[data-id="${ids['RIGHT_1.jpg']}"] [data-rot="3"]`);

await page.click('#rot-go');
await page.waitForSelector('.modal .actions button.primary');
await page.click('.modal .actions button.primary');
await until(async () => !(await api('/api/rotation')).fix.running && (await api('/api/rotation')).fix.done === 2, 60000);
const fix = (await api('/api/rotation')).fix;
ok(fix.fixed.length === 2 && !fix.failed.length, 'turned: ' + JSON.stringify(fix));
const st = await state();
const nl = fix.fixed.find((f) => f.id === ids['LEFT_1.jpg'])?.newId;
ok(st.assets[ids['LEFT_1.jpg']].isTrashed && nl && !st.assets[nl].isTrashed, 'old file in the trash, new one there');
ok(st.assets[nl]?.isFavorite, 'favourite taken over');
await page.waitForFunction(() => document.querySelectorAll('.rot-row').length === 1);
ok(true, 'turned ones gone from the list');

// a new scan of the album: the turned photos are upright now, the "so lassen" one stays away
await page.click('#rot-scan');
await until(async () => { const s = (await api('/api/rotation')).scan; return !s.running && s.photos === 6; });
const s2 = (await api('/api/rotation')).scan;
ok(s2.items.length === 1 && s2.items[0].name === 'SIDE_PNG.png', 'rescan: only the PNG is left ' + s2.items.map((it) => it.name));
const r1 = await (await fetch(base + '/api/rotation/fix', { method: 'POST', headers: H, body: JSON.stringify({ items: [{ id: ids['SIDE_PNG.png'], rot: 1 }] }) })).json();
await until(async () => !(await api('/api/rotation')).fix.running);
const f2 = (await api('/api/rotation')).fix;
ok(f2.failed.length === 1 && /Editor/.test(f2.failed[0].error) && r1.fix, 'PNG via the API: refused with a hint ' + f2.failed[0]?.error);
ok(!(await state()).assets[ids['SIDE_PNG.png']].isTrashed, 'PNG untouched');

// faces decide: CLIP says "lying on its side" (bright left) but an upright face as it is
// -> no suggestion; a face upright only after a turn -> that turn
const fids = {
  'FACE_ASIS.jpg': await upload('FACE_ASIS.jpg', await jpeg('left', 'image/jpeg', 'tl'), '2024-04-01T10:00:00.000Z'),
  'FACE_TURN.jpg': await upload('FACE_TURN.jpg', await jpeg('left', 'image/jpeg', 'bl'), '2024-04-02T10:00:00.000Z'),
};
const alb2 = await (await fetch(`${mock}/api/albums`, { method: 'POST', headers: H, body: JSON.stringify({ albumName: 'Gesichter', assetIds: Object.values(fids) }) })).json();
await fetch(base + '/api/rotation/scan', { method: 'POST', headers: H, body: JSON.stringify({ album: alb2.id }) });
await until(async () => { const s = (await api('/api/rotation')).scan; return !s.running && s.photos === 2; });
const s3 = (await api('/api/rotation')).scan;
const b3 = Object.fromEntries(s3.items.map((it) => [it.name, it]));
ok(!b3['FACE_ASIS.jpg'], 'upright face as it is: no suggestion despite CLIP ' + JSON.stringify(b3['FACE_ASIS.jpg']));
ok(b3['FACE_TURN.jpg']?.rot === 1 && b3['FACE_TURN.jpg'].by === 'faces' && b3['FACE_TURN.jpg'].status === 'sure', 'face upright after a turn: suggested by the faces ' + JSON.stringify(b3['FACE_TURN.jpg']));
ok(((await (await fetch(ml + '/mock/state')).json()).calls.faces || 0) >= 8, 'face detection asked for 4 turns of each candidate');

ok(!errs.length, 'no page errors ' + errs.join(' | '));
await browser.close();
