// Foldable (wide, short phone screen like an unfolded Pixel Fold): a stack like one from the
// phone import plus AI denoise (JPEG on top, the camera RAW, the denoised DNG, a version of it).
// Version picker above the filmstrip, switching keeps the viewer in place, every photo of the
// stack can be deleted (not the one versions build on), the editor's bottom bar.
// Needs a fresh mock (fresh.sh: mock ML + denoise model). Usage: node tests/fold.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080', mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const H = { 'x-api-key': 'test-key' }, J = { ...H, 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = () => fetch(mock + '/mock/state', { headers: H }).then((r) => r.json());
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n && !a.isTrashed);
const stackOf = async (id) => { const st = await state(); const s = Object.values(st.stacks).find((x) => x.assets.includes(id)); return s ? { top: s.primaryAssetId, names: s.assets.filter((i) => !st.assets[i].isTrashed).map((i) => st.assets[i].originalFileName) } : null; };

// ---- the stack: IMG_0001.JPG (as from the phone) on top of IMG_0001.CR2
const cr2 = await byName('IMG_0001.CR2'), phone = await byName('PHONE_0003.jpg');
const jbytes = Buffer.from(await (await fetch(`${mock}/api/assets/${phone.id}/original`, { headers: H })).arrayBuffer());
const fd = new FormData();
fd.append('assetData', new Blob([Buffer.concat([jbytes, Buffer.from('x1')])]), 'IMG_0001.JPG');
for (const [k, v] of Object.entries({ fileCreatedAt: cr2.fileCreatedAt, fileModifiedAt: cr2.fileCreatedAt, filename: 'IMG_0001.JPG', deviceAssetId: 'x', deviceId: 'y' })) fd.append(k, v);
const jpg = await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: H, body: fd })).json();
await fetch(`${mock}/api/assets/${cr2.id}/metadata`, { method: 'PUT', headers: J, body: JSON.stringify({ items: [{ key: 'darkroom', value: { importedFor: jpg.id } }] }) });
await fetch(`${mock}/api/stacks`, { method: 'POST', headers: J, body: JSON.stringify({ assetIds: [jpg.id, cr2.id] }) });
const saveVersion = async (id, name) => {
  const p = await browser.newPage();
  await p.goto(base + '/');
  const r = await p.evaluate(async (id) => (await fetch(`/api/export/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipe: { exposure: 0.4 }, mode: 'duplicate', stack: true }) })).json(), id);
  for (let k = 0; k < 60 && !(await byName(name)); k++) await p.waitForTimeout(1000);
  await p.close();
  ok(!!(await byName(name)), `version ${name} saved ${JSON.stringify(r).slice(0, 60)}`);
};
// an older edit of the camera RAW (its Version 1 lies in the stack too)
await saveVersion(cr2.id, 'IMG_0001_edit.jpg');
const cr2v = await byName('IMG_0001_edit.jpg');
// AI denoise of the RAW
const job = await (await fetch(base + '/api/denoise', { method: 'POST', headers: J, body: JSON.stringify({ ids: [cr2.id], strength: 50 }) })).json();
for (let k = 0; k < 120; k++) {
  const s = await (await fetch(`${base}/api/merge/${job.id || job.jid}`)).json();
  if ((!s.running && s.done >= (s.total || 1)) || s.error || s.detail) break;
  await new Promise((r) => setTimeout(r, 1000));
}
const dng = await byName('IMG_0001-Enhanced-NR.dng');
ok(!!dng, 'denoised DNG made');

// a version of the DNG, saved like the editor does (it goes on top)
await saveVersion(dng.id, 'IMG_0001-Enhanced-NR_edit.jpg');
// leftovers in the metadata: the CR2 names a version that is gone, the JPG one saved over itself;
// neither may make it the 'original' of the stack when it is viewed
const putMeta = (id, value) => fetch(`${mock}/api/assets/${id}/metadata`, { method: 'PUT', headers: J, body: JSON.stringify({ items: [{ key: 'darkroom', value }] }) });
const getMeta = (id) => fetch(`${mock}/api/assets/${id}/metadata/darkroom`, { headers: H }).then((r) => r.json()).then((x) => x.value ?? x);
const cm = await getMeta(cr2.id);
await putMeta(cr2.id, { ...cm, importedFor: jpg.id, versions: [...cm.versions, { editId: '00000000-0000-4000-8000-00000000dead', n: 2 }] });
await putMeta(jpg.id, { versions: [{ editId: jpg.id, n: 1 }], editId: jpg.id });
const st0 = await stackOf(cr2.id);
ok(st0 && st0.names.length === 5, `stack of 5 ${JSON.stringify(st0?.names)}`);

const ctx = await browser.newContext({ viewport: { width: 790, height: 760 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 10 Pro Fold) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
p.on('dialog', (d) => d.accept());
await p.addInitScript(() => localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2, filmstrip: true })));
await p.goto(base + '/');
await p.waitForSelector('#grid .cell');
await p.goto(`${base}/#/view/${st0.top}`);
await p.waitForSelector('#v-vers:not(.hidden) .vv-item', { timeout: 20000 });
await p.waitForTimeout(1200);
const geo = () => p.evaluate(() => {
  const r = (s) => document.querySelector(s)?.getBoundingClientRect();
  const fs = document.querySelector('#filmstrip'), stage = document.querySelector('#v-stage, .v-stage');
  const scrolled = [...document.querySelectorAll('*')].filter((e) => e.scrollTop > 0 && !e.closest('#v-info')).map((e) => e.id || e.className);
  return { vers: r('#v-vers').bottom, fsTop: fs && fs.offsetParent ? fs.getBoundingClientRect().top : null, stageTop: r('.v-stage').top, scrolled, win: scrollY };
});
await p.screenshot({ path: `${out}/fold-1-viewer.png` });
let g = await geo();
ok(g.fsTop != null && g.vers <= g.fsTop + 1, `version picker sits above the filmstrip ${JSON.stringify(g)}`);
const top0 = g.stageTop;

// switching between the photos of the stack: stays, viewer does not move
const items = await p.$$eval('#v-vers .vv-item', (bs) => bs.map((x) => ({ id: x.dataset.id, label: x.querySelector('.vv-label').textContent })));
ok(items.length === 5 && items[0].id === dng.id && /^Entrauscht.*DNG aus CR2/.test(items[0].label) && items[1].label.startsWith('Version 1') && items.some((i) => i.id === cr2v.id && /von CR2/.test(i.label)), `5 photos in the picker, the denoised DNG first and named so, the RAW's version marked ${JSON.stringify(items.map((i) => i.label))}`);
for (const it of [...items].reverse()) {
  await p.tap(`#v-vers .vv-item[data-id="${it.id}"]`);
  const seen = new Set(), orders = new Set();
  for (let k = 0; k < 8; k++) {
    await p.waitForTimeout(250);
    seen.add(await p.evaluate(() => window.__darkroom.vid + '|' + document.querySelector('#v-vers .vv-item.current')?.dataset.id));
    orders.add(await p.$$eval('#v-vers .vv-item', (bs) => bs.map((x) => x.dataset.id).join()));
  }
  g = await geo();
  ok(seen.size === 1 && [...seen][0] === `${it.id}|${it.id}` && orders.size === 1 && [...orders][0] === items.map((x) => x.id).join() && Math.abs(g.stageTop - top0) < 1 && !g.scrolled.length && !g.win,
    `tap ${it.label}: shown and stays, viewer in place ${JSON.stringify({ seen: [...seen].map((s) => s.slice(0, 6)), g })}`);
}

// delete: every photo but the one the version builds on
const dels = await p.$$eval('#v-vers .vv-cell', (cs) => cs.map((c) => [c.querySelector('.vv-item').dataset.id, !!c.querySelector('.vv-del')]));
const canDel = Object.fromEntries(dels);
ok(canDel[dng.id] && !canDel[cr2.id] && canDel[jpg.id] && canDel[cr2v.id] && dels.filter((d) => d[1]).length === 4, `delete offered for the versions, the JPG and the DNG (with its version), not the CR2 (a version builds on it) ${JSON.stringify(dels.map((d) => d[1]))}`);
const refused = await p.evaluate(async (id) => (await fetch(`/api/stack-member/${id}`, { method: 'DELETE' })).status, dng.id);
ok(refused === 409, `server refuses deleting the DNG the version builds on without withVersions (${refused})`);
// the JPG (viewed): goes to the trash, the viewer goes on with the stack
await p.tap(`#v-vers .vv-item[data-id="${jpg.id}"]`);
await p.waitForFunction((id) => window.__darkroom.vid === id, jpg.id);
await p.tap(`#v-vers .vv-cell:has(.vv-item[data-id="${jpg.id}"]) .vv-del`);
await p.waitForFunction((id) => window.__darkroom.vid && window.__darkroom.vid !== id && document.querySelectorAll('#v-vers .vv-item').length === 4, jpg.id, { timeout: 15000 });
let st = await state();
let sk = await stackOf(cr2.id);
ok(st.assets[jpg.id].isTrashed && sk.names.length === 4 && !sk.names.includes('IMG_0001.JPG'), `JPG in the trash, stack of 4 ${JSON.stringify(sk)}`);
// the RAW's version (not viewed), then the RAW itself: the picker updates in place
const viewing = await p.evaluate(() => window.__darkroom.vid);
await p.tap(`#v-vers .vv-cell:has(.vv-item[data-id="${cr2v.id}"]) .vv-del`);
await p.waitForFunction((id) => document.querySelectorAll('#v-vers .vv-item').length === 3
  && document.querySelector(`#v-vers .vv-cell:has(.vv-item[data-id="${id}"]) .vv-del`), cr2.id, { timeout: 15000 });
st = await state();
ok(st.assets[cr2v.id].isTrashed && (await p.evaluate(() => window.__darkroom.vid)) === viewing, 'the RAW\'s version in the trash, now the RAW can be deleted');
await p.tap(`#v-vers .vv-cell:has(.vv-item[data-id="${cr2.id}"]) .vv-del`);
await p.waitForFunction(() => document.querySelectorAll('#v-vers .vv-item').length === 2, null, { timeout: 15000 });
st = await state(); sk = await stackOf(dng.id);
ok(st.assets[cr2.id].isTrashed && sk.names.length === 2 && (await p.evaluate(() => window.__darkroom.vid)) === viewing, `CR2 in the trash, stack of version + DNG, still viewing ${JSON.stringify(sk)}`);
await p.screenshot({ path: `${out}/fold-2-deleted.png` });

// filmstrip closed: viewer not shifted, picker at the bottom
await p.tap('#filmstrip .fs-head');
await p.waitForTimeout(700);
g = await geo();
ok(Math.abs(g.stageTop - top0) < 1 && !g.scrolled.length && g.vers > 650 && g.vers <= g.fsTop + 1, `filmstrip closed: viewer in place, picker at the bottom ${JSON.stringify(g)}`);
await p.screenshot({ path: `${out}/fold-3-nostrip.png` });

// editor: bottom bar without overlaps, Auto scrolls with it
await p.goto(`${base}/#/edit/${dng.id}`);
await p.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe, null, { timeout: 60000 });
await p.waitForTimeout(800);
const bar = await p.evaluate(() => {
  const bs = [...document.querySelectorAll('#m-bar > button')].filter((b) => b.offsetParent).map((b) => { const r = b.getBoundingClientRect(); return { act: b.dataset.act, l: r.left, r: r.right, w: r.width }; });
  const over = bs.slice(1).filter((b, i) => b.l < bs[i].r - 1).map((b) => b.act);
  return { over, more: bs.find((b) => b.act === 'auto-more')?.w, auto: bs.find((b) => b.act === 'auto')?.w, n: bs.length };
});
ok(!bar.over.length && bar.more <= 30 && bar.auto >= 50, `editor bar: buttons side by side, small profile arrow ${JSON.stringify(bar)}`);
const scr = await p.evaluate(async () => {
  const b = document.querySelector('#m-bar'), a = b.querySelector('[data-act=auto]');
  const x0 = a.getBoundingClientRect().left; b.scrollLeft = 200; await new Promise((r) => setTimeout(r, 100));
  const res = { max: b.scrollWidth - b.clientWidth, moved: x0 - a.getBoundingClientRect().left }; b.scrollLeft = 0; return res;
});
ok(scr.max <= 0 || scr.moved > 20, `Auto scrolls with the tools ${JSON.stringify(scr)}`);
await p.screenshot({ path: `${out}/fold-4-editor.png` });
ok(!errs.length, `no page errors ${JSON.stringify(errs)}`);
await browser.close();
