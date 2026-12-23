// Tool "Nicht im Album": photos between photos of an album that are not in it themselves. Likely ones
// and ones to check (reason), stacks count as one photo, adding with undo, remembered exceptions.
// Needs a fresh mock.
// Usage: node tests/albumgaps.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const send = async (path, json, method = 'POST') => { const r = await fetch(mock + path, { method, headers: H, body: JSON.stringify(json) }); return r.status === 204 ? null : r.json(); };
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
const api = async (path, json) => { const r = await fetch(base + path, json === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }); return { status: r.status, body: await r.json() }; };
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
let seed = 0;
const jpeg = () => page.evaluate(async (n) => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  const x = c.getContext('2d'); x.fillStyle = `hsl(${n * 47} 60% 45%)`; x.fillRect(0, 0, 320, 240); x.fillStyle = '#fff'; x.font = '90px sans-serif'; x.fillText(String(n), 90, 150);
  return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer()));
}, ++seed);
const id = {};
const upload = async (name, t) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([Uint8Array.from(await jpeg())]), name);
  fd.append('fileCreatedAt', t); fd.append('fileModifiedAt', t); fd.append('filename', name);
  id[name] = (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
/** photos one minute apart; a name with "-" in front is not put into the album */
const series = async (album, day, names) => {
  let m = 0;
  for (const n of names) { await upload(n.replace('-', '') + '.jpg', `2015-06-${day}T10:${String(m++).padStart(2, '0')}:00.000Z`); }
  return (await send('/api/albums', { albumName: album, assetIds: names.filter((n) => n[0] !== '-').map((n) => id[n + '.jpg']) })).id;
};
const A = {};
A.zoo = await series('Zoo', '01', ['Z1', 'Z2', 'Z3', '-Zfehlt', 'Z4', 'Z5', 'Z6']);
A.cam = await series('Kamera', '03', ['K1', 'K2', 'K3', '-Kandere', 'K4', 'K5', '-Kshot', 'K6', 'K7', 'K8']);
await send(`/mock/exif/${id['Kandere.jpg']}`, { make: 'Other', model: 'X1' }, 'PUT');
await send(`/mock/exif/${id['Kshot.jpg']}`, { make: null, model: null }, 'PUT');
A.sel = await series('Best of', '05', ['B1', '-B2', '-B3', '-B4', 'B5', '-B6', '-B7', '-B8', 'B9', '-Ba', '-Bb', 'Bc', '-Bd', '-Be', '-Bf', 'Bg']);
A.two = await series('Sortiert', '07', ['S1', 'S2', 'S3', '-Sort', 'S4', 'S5', 'S6']);
A.oth = (await send('/api/albums', { albumName: 'Anderes', assetIds: [id['Sort.jpg']] })).id;
A.st = await series('Stapel', '09', ['T1', 'T2', 'T3', '-Tunten', 'T4', 'T5', 'T6']);
await send('/api/stacks', { assetIds: [id['T3.jpg'], id['Tunten.jpg']] }); // below a photo of the album: nothing is missing
A.end = await series('Rand', '11', ['-R0', 'R1', 'R2', 'R3', 'R4', '-R9']); // before and after the album: no gap
A.run = await series('Lauf', '13', ['L1', 'L2', 'L3', '-La', '-Lb', '-Lc', '-Ld', 'L4', 'L5', 'L6']);

await page.goto(base + '/#/tools/albumgaps');
await page.click('#gap-scan');
ok(await until(async () => { const s = (await api('/api/gaps')).body.scan; return !s.running && s.scannedAt; }), 'scan finished');
const scan = async () => (await api('/api/gaps')).body.scan;
const nameOf = Object.fromEntries(Object.entries(id).map(([n, i]) => [i, n.replace('.jpg', '')]));
const list = (s, status) => s.items.filter((g) => g.status === status).map((g) => `${g.name}:${g.photos.map((p) => nameOf[p.id] + (p.why ? '/' + p.why : '')).join('+')}`).sort().join(' ');
let s = await scan();
ok(list(s, 'sure') === 'Zoo:Zfehlt', 'likely: ' + list(s, 'sure'));
ok(list(s, 'unsure') === 'Kamera:Kandere/camera Kamera:Kshot/nocam Lauf:La/long+Lb/long+Lc/long+Ld/long Sortiert:Sort/album', 'to check: ' + list(s, 'unsure'));
ok(!/Best of|Stapel|Rand/.test(JSON.stringify(s.items.map((g) => g.name))), 'a selection, a stack, the edges: no gaps');

// ---- the list
await page.waitForSelector('.gap-row');
ok(await page.locator('.gap-row .in').count() === 4 && await page.locator('.gap-row .miss').count() === 1 && await page.isDisabled('#gap-go'), 'neighbours and the missing one, nothing marked');
await page.click('.gap-row .miss');
ok(/^1 Foto /.test(await page.textContent('#gap-go')), 'marked by a click');
await page.waitForTimeout(400);
await page.screenshot({ path: out + '/gaps.png' });
const albumsOf = async (n) => (await state()).assets[id[n + '.jpg']].albums.join();
await page.click('#gap-go');
ok(await until(async () => await albumsOf('Zfehlt') === 'Zoo'), 'added to the album');
await page.waitForSelector('.toast-act');
await page.waitForTimeout(3500); // meanwhile the task list reports the finished search
ok(await page.isVisible('.toast-act'), '"Rückgängig" is not replaced by news from the background');
ok(await until(async () => await page.locator('.gap-row').count() === 0), 'and off the list');
await page.click('.toast-act');
ok(await until(async () => await albumsOf('Zfehlt') === ''), 'undone');
ok(await until(async () => await page.locator('.gap-row').count() === 1), 'back on the list');
await page.waitForFunction(() => !document.querySelector('.gap-add').disabled);
await page.click('.gap-add');
ok(await until(async () => await albumsOf('Zfehlt') === 'Zoo'), 'added with the button of the row');

// ---- to check: reasons, albums, exceptions
await page.click('[data-tab=unsure]');
ok(await page.locator('.gap-row').count() === 4, 'four to check');
await page.waitForTimeout(400);
await page.screenshot({ path: out + '/gaps-unsure.png' });
await page.selectOption('#gap-why', 'camera');
ok(await page.locator('.gap-row').count() === 1, 'by reason');
await page.selectOption('#gap-why', '');
await page.fill('#gap-album-q', 'lau');
await page.locator(`#gap-album li[data-id="${A.run}"]`).click();
await page.click('#gap-all');
ok(/^4 Fotos/.test(await page.textContent('#gap-go')), 'by album; "Alle" marks what is shown');
await page.click('#gap-none');
await page.locator('.gap-no').click();
ok(await until(async () => !(await scan()).items.some((g) => g.album === A.run)), '"Gehört nicht hinein": gone');
await page.locator(`.gap-row[data-album="${A.cam}"] .gap-off`).first().click();
ok(await until(async () => !(await scan()).items.some((g) => g.album === A.cam)), '"Album ausblenden": all its gaps gone');
await page.click('#gap-scan');
const t0 = s.scannedAt;
await until(async () => { const x = await scan(); return !x.running && x.scannedAt !== t0; });
ok(list(await scan(), 'unsure') === 'Sortiert:Sort/album' && list(await scan(), 'sure') === '', 'searched again: both remembered');
ok(/1 ausgeblendet/.test(await page.textContent('#gap-skip summary')), 'number of hidden albums');
await page.click('#gap-skip summary');
await page.waitForFunction(() => !document.querySelector('#gap-hide-q').disabled);
await page.fill('#gap-hide-q', 'sortie');
await page.locator(`#gap-hide li[data-id="${A.two}"]`).click();
ok(await until(async () => await page.locator('.gap-row').count() === 0 && await page.locator('.gap-hidden button').count() === 2), 'hidden with the chooser');
await page.screenshot({ path: out + '/gaps-hidden.png' });
await page.click('#gap-hide-q');
ok(await page.locator(`#gap-hide li[data-id="${A.two}"]`).count() === 0 && await page.locator(`#gap-hide li[data-id="${A.zoo}"]`).count() === 1, 'the chooser offers the others only');
await page.keyboard.press('Escape');
for (const a of [A.two, A.cam]) { await page.locator(`.gap-hidden button[data-id="${a}"]:enabled`).click(); await until(async () => !(a in (await scan()).skip)); }
ok(list(await scan(), 'unsure') === 'Kamera:Kandere/camera Kamera:Kshot/nocam Sortiert:Sort/album', 'shown again: the gaps are back without a new search');
ok(await until(async () => await page.locator('.gap-row').count() === 3), 'in the list too');
ok((await api('/api/gaps/add', { groups: [{ album: A.zoo, ids: [id['K1.jpg']] }] })).status === 400, 'only what was found can be added');
ok(/Nicht im Album/.test(JSON.stringify((await api('/api/tasks')).body)), 'in the task list');

// ---- phone
const ph = await (await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })).newPage();
ph.on('pageerror', (e) => errs.push(e.message));
await ph.goto(base + '/#/tools/albumgaps');
await ph.waitForSelector('[data-tab=unsure]');
await ph.tap('[data-tab=unsure]');
await ph.waitForSelector('.gap-row');
await ph.waitForTimeout(400);
ok(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.gap-ph')].every((c) => c.getBoundingClientRect().right <= innerWidth)), 'phone: fits the width');
await ph.locator('.gap-row').first().scrollIntoViewIfNeeded();
await ph.screenshot({ path: out + '/gaps-phone.png' });
ok(!errs.length, 'no page errors ' + errs.join());
await browser.close();
