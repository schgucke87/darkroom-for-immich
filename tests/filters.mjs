// Every library filter, above all with stacks: what a photo must not be ("in keinem Album", "noch
// nicht bearbeitet", "ohne Standort" …) goes for the stack, not for any photo further down in it.
// Usage: node tests/filters.mjs <outdir>   (fresh mock)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const post = async (path, body, method = 'POST') => (await fetch(base + path, { method, headers: H, body: JSON.stringify(body) })).json();
const st = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const by = async (n) => Object.values((await st()).assets).find((a) => a.originalFileName === n);
const ids = async (filters, extra = {}) => (await post('/api/search', { page: 1, size: 100, filters, ...extra })).items.map((x) => x.id);
const has = (l, ...x) => x.every((i) => l.includes(i));
const none = (l, ...x) => !x.some((i) => l.includes(i));

const cr2 = (await by('IMG_0001.CR2')).id, nef = (await by('DSC_0002.NEF')).id, jpg = (await by('PHONE_0003.jpg')).id;
// (some variety, and nothing in an album)
for (const [i, x] of [[cr2, { iso: 100 }], [nef, { iso: 1600, latitude: 48.1, longitude: 11.5, country: 'Germany' }], [jpg, { iso: 6400 }]]) await fetch(`${mock}/mock/exif/${i}`, { method: 'PUT', headers: H, body: JSON.stringify(x) });
for (const a of await (await fetch(`${mock}/api/albums`, { headers: H })).json()) await fetch(`${mock}/api/albums/${a.id}/assets`, { method: 'DELETE', headers: H, body: JSON.stringify({ ids: [cr2, nef, jpg] }) });
const all0 = await ids({});
ok((await ids({ edited: 'yes' })).length === 0 && (await ids({ edited: 'no' })).length === all0.length, 'nothing edited yet');
const ver = (await post(`/api/export/${cr2}`, { recipe: { exposure: 0.3 }, mode: 'duplicate', stack: true, format: 'jpeg', quality: 85 })).editId;

// ---- edited
let l = await ids({ edited: 'no' });
ok(none(l, ver, cr2) && has(l, nef, jpg), 'not edited: without the stack of the saved version');
l = await ids({ edited: 'yes' });
ok(l.length === 1 && l[0] === ver, 'edited: just that stack');
await post(`/api/draft/${nef}`, { recipe: { exposure: 1 } }, 'PUT');
ok(has(await ids({ edited: 'yes' }), ver, nef) && none(await ids({ edited: 'no' }), nef), 'a draft counts as edited');
// the original in the trash: its version stays an edited photo
const lone = (await post(`/api/export/${jpg}`, { recipe: { exposure: 0.2 }, mode: 'duplicate', stack: false, format: 'jpeg', quality: 85 })).editId;
await fetch(`${mock}/api/assets`, { method: 'DELETE', headers: H, body: JSON.stringify({ ids: [jpg] }) });
ok(has(await ids({ edited: 'yes' }), lone) && none(await ids({ edited: 'no' }), lone), 'edited also when the original is in the trash');

// ---- albums: the version on top is in one, the RAW below is not
const al = await (await fetch(`${mock}/api/albums`, { method: 'POST', headers: H, body: JSON.stringify({ albumName: 'Filtertest', assetIds: [ver] }) })).json();
l = await ids({ notInAlbum: true });
ok(none(l, ver, cr2) && has(l, nef), 'in no album: not the stack whose top photo is in one');
await fetch(`${mock}/api/albums/${al.id}/assets`, { method: 'DELETE', headers: H, body: JSON.stringify({ ids: [ver] }) });
ok(has(await ids({ notInAlbum: true }), ver), '… again once it is taken out');
await fetch(`${mock}/api/albums/${al.id}/assets`, { method: 'PUT', headers: H, body: JSON.stringify({ ids: [cr2] }) });
ok(none(await ids({ notInAlbum: true }), ver), 'nor one with a photo further down in an album');

// ---- marks: what counts is the photo on top
await post('/api/flags', { ids: [ver], rating: -1, withVersions: false });
ok(none(await ids({ flag: 'notrejected' }), ver, cr2) && has(await ids({ flag: 'rejected' }), ver), 'rejected');
await post('/api/flags', { ids: [ver], rating: 4, withVersions: false });
ok(none(await ids({ unrated: true }), ver, cr2) && has(await ids({ rating: '4' }), ver) && none(await ids({ rating: '5' }), ver), 'stars');
await post('/api/flags', { ids: [ver], favorite: true, withVersions: false });
l = await ids({ flag: 'pick' });
const s0 = await st();
ok(has(l, ver) && l.every((i) => s0.assets[i].isFavorite || i === ver), 'favourites');

// ---- ISO, size, place, camera, kind, dates: checked against the photos themselves
const s = await st(), list = (await post('/api/search', { page: 1, size: 100, detail: true, filters: {} })).items;
const members = (i) => { const k = s.assets[i].stack?.id; return k ? Object.values(s.assets).filter((x) => x.stack?.id === k && !x.isTrashed) : [s.assets[i]]; };
const any = (fn) => list.filter((x) => members(x.id).some(fn)).map((x) => x.id).sort().join();
const top = (fn) => list.filter((x) => fn(s.assets[x.id])).map((x) => x.id).sort().join();
const got = async (f) => (await ids(f)).sort().join();
const isos = [...new Set(Object.values(s.assets).map((a) => a.exifInfo.iso).filter(Boolean))].sort((a, b) => a - b), mid = isos[Math.floor(isos.length / 2)];
ok(isos.length > 1, 'photos with different ISO: ' + isos.join(', '));
const e = (k) => (a) => a.exifInfo[k];
const day = (a) => a.localDateTime.slice(0, 10), days = [...new Set(list.map((x) => day(s.assets[x.id])))].sort(), d1 = days[Math.floor(days.length / 2)];
for (const [name, f, want] of [
  [`ISO from ${mid}`, { isoMin: String(mid) }, any((a) => e('iso')(a) >= mid)],
  [`ISO up to ${isos[0]}`, { isoMax: String(isos[0]) }, any((a) => e('iso')(a) && e('iso')(a) <= isos[0])],
  ['ISO range', { isoMin: String(isos[0]), isoMax: String(mid) }, any((a) => e('iso')(a) >= isos[0] && e('iso')(a) <= mid)],
  ['size from 1 MB', { sizeMin: '1' }, any((a) => e('fileSizeInByte')(a) >= 1e6)],
  ['size up to 1 MB', { sizeMax: '1' }, any((a) => e('fileSizeInByte')(a) != null && e('fileSizeInByte')(a) <= 1e6)],
  ['with a place', { gps: 'yes' }, any((a) => e('latitude')(a) != null)],
  ['without a place', { gps: 'no' }, top((a) => e('latitude')(a) == null)],
  ['photos', { media: 'photo' }, any((a) => a.type === 'IMAGE')],
  ['videos', { media: 'video' }, any((a) => a.type === 'VIDEO')],
  [`taken from ${d1}`, { from: d1 }, any((a) => day(a) >= d1)],
  [`taken until ${d1}`, { to: d1 }, any((a) => day(a) <= d1)],
  ['one day', { from: d1, to: d1 }, any((a) => day(a) === d1)],
  ...['make', 'model', 'lensModel', 'country'].map((k) => { const v = Object.values(s.assets).map(e(k)).find(Boolean); return [`${k} ${v}`, { [k]: v || '-' }, any((a) => e(k)(a) === (v || '-'))]; }),
]) { const g = await got(f); ok(g === want, `${name}: ${g ? g.split(',').length : 0} of ${list.length}${g === want ? '' : `, expected ${want.split(',').length}`}`); }
ok(await got({ kind: 'raw', edited: 'yes', isoMin: '1' }) === [ver, nef].sort().join(), 'several together');

// ---- the drafts are filtered as well
const dr = (f, q) => ids(f, { drafts: true, query: q });
ok((await dr({}))[0] === nef && (await dr({ kind: 'raw' })).length === 1 && !(await dr({ kind: 'other' })).length && !(await dr({ make: 'Nobody' })).length
  && (await dr({ notInAlbum: true })).length === 1 && (await dr({}, 'dsc')).length === 1 && !(await dr({}, 'xyz')).length, 'drafts: filters and search work there too');

// ---- the panel
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (x) => errs.push(x.message));
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.click('#btn-filter');
await page.fill('#flt-isoMin', String(mid)); await page.press('#flt-isoMin', 'Tab');
await page.waitForFunction((n) => document.querySelectorAll('#grid .cell').length === n, any((a) => e('iso')(a) >= mid).split(',').length, { timeout: 10000 });
ok((await page.textContent('#filter-sum')).includes(`ab ISO ${mid}`), 'panel: ' + (await page.textContent('#filter-sum')));
ok(await page.isEnabled('#filter-reset'), 'can be reset');
await page.screenshot({ path: `${out}/filters.png` });
await page.locator('#filter-panel label.check', { hasText: 'In keinem Album' }).locator('input').check();
await page.waitForFunction(() => /in keinem Album/.test(document.querySelector('#filter-sum').textContent));
await page.evaluate((id) => { location.hash = `#/album/${id}`; }, al.id);
await page.waitForFunction(() => window.__darkroom.lib.albumId && !window.__darkroom.lib.loading);
ok(!await page.locator('#filter-panel label.check', { hasText: 'In keinem Album' }).count() && !/Album/.test(await page.textContent('#filter-sum')) && !/null/.test(await page.textContent('#filter-panel')), 'inside an album: that filter is gone, the others stay');
ok(!errs.length, 'no page errors ' + errs.join('; '));
await browser.close();
