// "Falsche RAWs": a JPEG under a .CR3 name (iCloud exports) is recognised by its
// content (editor in JPEG mode, no RAW badge, RAW filter), and the tool in
// Werkzeuge re-uploads it as .jpg (same image data), moving albums, favourite,
// description and the Darkroom versions; the old file goes to the trash.
// Needs a fresh mock (tests/mock_immich.py with the standard MOCK_DIR).
// Usage: node tests/fakeraw.mjs <outdir>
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
const api = (path, opts = {}) => page.evaluate(async ([path, opts]) => {
  const r = await fetch(path, { method: opts.method || 'GET', headers: { 'content-type': 'application/json' }, body: opts.json ? JSON.stringify(opts.json) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, opts]);

const fixIdle = async () => {
  for (let i = 0; i < 50 && (await api('/api/fakeraw')).body.fix.running; i++) await page.waitForTimeout(200);
};

// ---------------------------------------------------------------- a fake RAW in Immich
const st0 = await state();
const jpg = Object.values(st0.assets).find((a) => a.originalFileName === 'PHONE_0003.jpg');
const cr2 = Object.values(st0.assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
const bytes = Buffer.from(await (await fetch(`${mock}/api/assets/${jpg.id}/original`, { headers: H })).arrayBuffer());
const fakeBytes = Buffer.concat([bytes, Buffer.from([0])]); // another checksum, still a JPEG
const upload = async (name, data, created) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([data]), name);
  fd.append('fileCreatedAt', created); fd.append('fileModifiedAt', created); fd.append('filename', name);
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const fakeId = await upload('IMG_8853.CR3', fakeBytes, '2024-06-01T10:00:00.000Z');
await fetch(`${mock}/api/assets/${fakeId}`, { method: 'PUT', headers: H, body: JSON.stringify({ isFavorite: true, description: 'Aus iCloud', rating: 3 }) });
const alb = (await (await fetch(`${mock}/api/albums`, { headers: H })).json())[0];
await fetch(`${mock}/api/albums/${alb.id}/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: [fakeId] }) });

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');

// ---------------------------------------------------------------- part 1: recognised by content
const info = (await api(`/api/asset/${fakeId}`)).body;
ok(info.asset.raw === false && info.asset.fake === 'jpeg', `editor info: raw ${info.asset.raw}, fake ${info.asset.fake}`);
const real = (await api(`/api/asset/${cr2.id}`)).body;
ok(real.asset.raw === true && !real.asset.fake, 'a real CR2 stays RAW');
await page.goto(`${base}/#/edit/${fakeId}`);
await page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && window.__darkroom.id === id, fakeId, { timeout: 30000 });
const ed = await page.evaluate(() => ({ mode: window.__darkroom.mode, sharpen: window.__darkroom.recipe.sharpen?.amount, nr: window.__darkroom.recipe.nr?.color, badge: document.querySelector('#exif .fake-raw')?.textContent }));
ok(ed.mode === 'display' && ed.badge === 'JPEG, kein RAW', `editor in JPEG mode with a hint: ${JSON.stringify(ed)}`);
await page.goto(base + '/#/');
await page.reload();
await page.waitForSelector('#grid .cell img');
const lib = (await api('/api/search', { method: 'POST', json: { size: 200 } })).body;
const it = (lib?.items || []).find((x) => x.id === fakeId);
ok(it && it.raw === false && it.fake === 'jpeg', 'library: no RAW badge ' + JSON.stringify(it && { raw: it.raw, fake: it.fake }));
const rawOnly = (await api('/api/search', { method: 'POST', json: { size: 200, filters: { kind: 'raw' } } })).body;
ok(!(rawOnly?.items || []).some((x) => x.id === fakeId) && (rawOnly?.items || []).some((x) => x.id === cr2.id), 'RAW filter leaves it out');
const badge = await page.$eval(`#grid .cell[data-id="${fakeId}"]`, (c) => c.textContent).catch(() => 'no cell');
ok(!/RAW/.test(badge), 'no RAW badge in the grid: ' + badge);

// a version saved before the fix must move along
const sv = (await api(`/api/export/${fakeId}`, { method: 'POST', json: { recipe: { exposure: 0.3 }, mode: 'duplicate' } })).body;
ok(sv?.editId, 'version saved ' + sv?.editId);
// ---------------------------------------------------------------- part 2: the tool
await page.goto(base + '/#/tools/fakeraw');
await page.waitForSelector('.tool h2');
ok((await page.textContent('#tool-nav')).includes('Falsche RAWs'), 'tool listed');
await page.click('.tool-bar button:has-text("durchsuchen")');
await page.waitForSelector('.fr-row:not(.head)', { timeout: 20000 });
const rows = await page.$$eval('.fr-row:not(.head)', (r) => r.map((x) => x.textContent));
ok(rows.length === 1 && rows[0].includes('IMG_8853.CR3') && rows[0].includes('JPEG'), 'scan finds exactly the fake: ' + JSON.stringify(rows));
const bar = await page.textContent('.tool-bar');
ok(/3 RAW-Dateien geprüft · 1 falsch/.test(bar), 'summary: ' + bar);
await page.screenshot({ path: `${out}/fakeraw_list.png` });
await page.click('.fr-row:not(.head)');
await page.click('.tool-bar button.primary');
await page.waitForSelector('.modal button.primary');
await page.click('.modal button.primary');
await page.waitForFunction(() => !document.querySelector('.fr-row:not(.head)') && /Keine falschen/.test(document.querySelector('.pair-list')?.textContent || ''), null, { timeout: 30000 });
const st = await state();
const old = st.assets[fakeId];
const nu = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_8853.jpg');
ok(old.isTrashed, 'old .CR3 in the trash');
ok(nu && !nu.isTrashed, 'new IMG_8853.jpg');
ok(nu && nu.isFavorite && nu.exifInfo.description === 'Aus iCloud' && nu.exifInfo.rating === 3, 'favourite, description, rating moved');
ok(st.assets[sv.editId].albums.includes(alb.albumName) && !nu.albums.includes(alb.albumName), 'album: the version on top of the stack, not the file below');
ok(nu && nu.fileCreatedAt === old.fileCreatedAt, 'date kept');
const newBytes = Buffer.from(await (await fetch(`${mock}/api/assets/${nu.id}/original`, { headers: H })).arrayBuffer());
ok(newBytes[0] === 0xff && newBytes[1] === 0xd8 && newBytes.includes(Buffer.from('IMG_8853.CR3')), 'still a JPEG, old name noted in XMP');
const meta = st.meta[`${nu.id}:darkroom`] || {};
ok(meta.replacedFakeRaw === fakeId && (meta.versions || []).some((v) => v.editId === sv.editId), 'Darkroom versions moved: ' + JSON.stringify(meta).slice(0, 160));
ok(st.meta[`${sv.editId}:darkroom`]?.sourceId === nu.id, 'the version points at the new file');
// the image data is untouched: decode both and compare
const same = await page.evaluate(async ([a, b]) => {
  const px = async (id) => {
    const r = await fetch(`/api/tile/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: {}, region: [0, 0, 1, 1], scale: 0.1 }) });
    const bm = await createImageBitmap(await r.blob());
    const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height;
    const x = c.getContext('2d'); x.drawImage(bm, 0, 0);
    return x.getImageData(0, 0, bm.width, bm.height).data;
  };
  const p = await px(a), q = await px(b);
  let d = 0; for (let i = 0; i < p.length; i++) d = Math.max(d, Math.abs(p[i] - q[i]));
  return { n: p.length === q.length, d };
}, [jpg.id, nu.id]);
ok(same.n && same.d === 0, 'pixels identical to the source JPEG ' + JSON.stringify(same));
// opening the version leads to the new original
const vinfo = (await api(`/api/asset/${sv.editId}`)).body;
ok(vinfo.redirect === nu.id, 'version opens the new original');
// a real RAW is refused
await fixIdle();
await page.evaluate(async (id) => fetch('/api/fakeraw/fix', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [id] }) }), cr2.id);
await fixIdle();
const fx = (await api('/api/fakeraw')).body.fix;
ok(fx.failed.length === 1 && /echte RAW/.test(fx.failed[0].error) && !(await state()).assets[cr2.id].isTrashed, 'real RAW refused: ' + JSON.stringify(fx.failed));
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
