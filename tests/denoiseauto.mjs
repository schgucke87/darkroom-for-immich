// Auto profiles with "KI-Entrauschen vorher": the profile "KI-Automatik + Entrauschen", its
// settings in the profile editor, the offer in the editor, "Auto verbessern" for many photos
// (denoise first, the automatic on the new DNG; an existing denoised DNG is used again) and
// /api/noise. Needs a fresh mock and the app with DENOISE_MODEL (as tests/denoise.mjs).
// Usage: node tests/denoiseauto.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n && !a.isTrashed);
const dngsOf = async (id) => { const st = await state(); return Object.values(st.assets).filter((a) => !a.isTrashed && (st.meta[`${a.id}:darkroom`]?.merged?.sources || []).includes(id) && st.meta[`${a.id}:darkroom`].merged.kind === 'denoise'); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const tasksNow = async () => (await (await fetch(base + '/api/tasks')).json()).tasks;
const waitTask = async (key) => { for (let t = Date.now(); Date.now() - t < 300000;) { const x = (await tasksNow()).find((k) => k.key === key); if (x && x.state !== 'running') return x; await new Promise((r) => setTimeout(r, 500)); } return null; };

ok((await (await fetch(base + '/api/denoise')).json()).available, 'denoise available');
const cr2 = await byName('IMG_0001.CR2'), nef = await byName('DSC_0002.NEF'), jpg = await byName('PHONE_0003.jpg');
for (const [a, iso] of [[cr2, 3200], [nef, 6400], [jpg, 400]]) await fetch(`${mock}/mock/exif/${a.id}`, { method: 'PUT', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ iso }) });

// 1. measuring
const jr = await post(`/api/noise/${jpg.id}`, { profile: { nr: 'iso', nrIso: 100 }, ev: 0 });
ok(!jr.want && jr.why === 'kein RAW', 'JPEG: only RAW files are denoised by a profile');
for (const a of [cr2, nef]) {
  const r = await post(`/api/noise/${a.id}`, { profile: { nr: 'detect' }, ev: 0 });
  ok(typeof r.noise === 'number' && r.noise >= 0 && r.noise < 20 && typeof r.want === 'boolean', `${a.originalFileName}: noise ${r.noise} (${r.why})`);
}
const lift = await post(`/api/noise/${cr2.id}`, { profile: { nr: 'detect' }, ev: 2 });
const flat = await post(`/api/noise/${cr2.id}`, { profile: { nr: 'detect' }, ev: 0 });
ok(lift.noise > flat.noise, `brightened by the automatic: more noise (${flat.noise} -> ${lift.noise})`);
const iso = await post(`/api/noise/${cr2.id}`, { profile: { nr: 'iso', nrIso: 1600 }, ev: 0 });
ok(iso.want && /ISO 3200/.test(iso.why), 'ISO threshold reached: ' + iso.why);
ok(!(await post(`/api/noise/${cr2.id}`, { profile: { nr: 'iso', nrIso: 25600 } })).want, 'ISO threshold not reached');

// 2. the profile and its settings
await page.goto(`${base}/#/edit/${jpg.id}`);
await page.waitForFunction(() => window.__darkroom?.px);
const prof = await page.evaluate(() => window.__darkroomAuto.profiles().find((p) => p.id === 'smart-nr'));
ok(prof && prof.name === 'KI-Automatik + Entrauschen' && prof.smart && prof.nr === 'detect', 'profile "KI-Automatik + Entrauschen"');
await page.click('#ah-more');
await page.waitForSelector('#auto-menu .ap-pick[data-id="smart-nr"]');
ok(/vorher KI-Entrauschen/.test(await page.textContent('#auto-menu .ap-pick[data-id="smart-nr"] small')), 'summary names it');
await page.click('#auto-menu .ap-pick[data-id="smart-nr"] + .ap-act');
await page.waitForSelector('#ap-nr');
ok(await page.$eval('#ap-nr', (s) => s.value) === 'detect' && await page.isVisible('#ap-nr-level') && !(await page.isVisible('#ap-nr-iso')), 'editor: mode "Wenn Rauschen erkannt wird" with the level');
await page.selectOption('#ap-nr', 'iso');
ok(await page.isVisible('#ap-nr-iso') && !(await page.isVisible('#ap-nr-level')), 'mode ISO: the ISO choice');
await page.selectOption('#ap-nr-iso', '1600');
await page.fill('#ap-name', 'Test NR');
await page.click('#ap-save');
await page.waitForTimeout(500);
const saved = (await (await fetch(base + '/api/auto-presets')).json()).presets.find((p) => p.name === 'Test NR');
ok(saved && saved.nr === 'iso' && saved.nrIso === 1600 && saved.nrStrength === 50, 'stored: ' + JSON.stringify(saved && { nr: saved.nr, nrIso: saved.nrIso, nrStrength: saved.nrStrength }));
await page.screenshot({ path: `${out}/denoiseauto-profile.png` });

// 3. the editor offers it (the CR2 at ISO 3200)
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, cr2.id);
await page.evaluate((p) => window.__darkroomAuto.autoTone(p, { force: true }), saved);
await page.waitForSelector('#toast:not(.hidden) .toast-act', { timeout: 30000 });
ok(/ISO .*erst KI-entrauschen/.test(await page.textContent('#toast')), 'offer: ' + (await page.textContent('#toast')).slice(0, 90));
await page.click('#toast .toast-act');
await page.waitForFunction(() => (window.__darkroomTasks.list || []).some((t) => t.kind === 'auto' && t.state === 'running'), null, { timeout: 20000 });
let key = await page.evaluate(() => window.__darkroomTasks.list.find((t) => t.kind === 'auto' && t.state === 'running').key);
let t = await waitTask(key);
ok(t && t.state === 'done' && /1 Foto als Entwurf · 1 davon KI-entrauscht/.test(t.text) && t.open?.length === 1, 'task: ' + (t && t.text));
let dn = await dngsOf(cr2.id);
ok(dn.length === 1 && dn[0].originalFileName === 'IMG_0001-Enhanced-NR.dng' && t.open[0] === dn[0].id, 'a new DNG over the original');
let st = await state();
ok(Object.values(st.stacks).some((s) => s.primaryAssetId === dn[0].id && s.assets.includes(cr2.id)), 'stacked on top');
// the editor goes to it by itself, the original is left without the automatic
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, dn[0].id, { timeout: 60000 }).catch(() => {});
ok(await page.evaluate(() => window.__darkroom.id) === dn[0].id, 'the editor shows the denoised DNG when it is ready');
await page.waitForTimeout(1500);
ok(!(await (await fetch(`${base}/api/asset/${cr2.id}`)).json()).draft, 'the original keeps no draft with the automatic');
ok(await page.evaluate(() => window.__darkroom.recipe.exposure) !== 0, 'the automatic is on the picture shown');
let a = await (await fetch(`${base}/api/asset/${dn[0].id}`)).json();
ok(a.draft && a.draft.exposure !== 0 && a.draft.nr?.luma === 0, `the automatic is on the DNG (draft exposure ${a.draft?.exposure}, manual NR off)`);
ok(a.draft.nr.color === 0 && a.draft.sharpen.amount > 0, `only sharpened, no simple noise reduction on top ${JSON.stringify([a.draft.nr, a.draft.sharpen])}`);
// on the DNG itself nothing is offered
await page.goto(`${base}/#/edit/${dn[0].id}`);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, dn[0].id, { timeout: 60000 });
await page.evaluate((p) => window.__darkroomAuto.autoTone(p, { force: true }), saved);
await page.waitForTimeout(2500);
ok(!(await page.$('#toast:not(.hidden) .toast-act')), 'no offer on the denoised DNG');
// Auto in the editor and on the server, at a high ISO: the DNG only sharpened, the original both; a profile from before
// the two sliders (no "noise") counts its one value for both; each slider on its own
const both = async (id, prof) => {
  const iso = 12800, r = await page.evaluate(([p, iso]) => { const S = window.__darkroom; S.info.exif = { ...S.info.exif, iso }; S.recipe.nr = { luma: 7, color: 7 }; const rec = JSON.parse(JSON.stringify(S.recipe));
    window.__darkroomAuto.autoTone(p, { force: true, silent: true }); return { rec, nr: S.recipe.nr, sh: S.recipe.sharpen.amount }; }, [prof, iso]);
  const s = (await (await fetch(`${base}/api/auto/test/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: r.rec, profile: prof, iso }) })).json()).recipe;
  return [r, { nr: s.nr, sh: s.sharpen.amount }].map((x) => [x.nr.luma, x.nr.color, x.sh].join('/')).join(' ');
};
const P0 = { sky: 0, subject: 0, background: 0, nr: 'off' };
ok(await both(dn[0].id, P0) === '0/0/15 0/0/15', 'DNG, editor and server: noise reduction 0, sharpened: ' + await both(dn[0].id, P0));
ok(await both(dn[0].id, { ...P0, noise: 0 }) === '7/7/15 7/7/15', 'DNG, slider at 0: left as set by hand');
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, cr2.id, { timeout: 60000 });
ok(await both(cr2.id, P0) === '58/60/15 58/60/15', 'the original: both as before');
ok(await both(cr2.id, { ...P0, detail: 50 }) === '29/30/8 29/30/8', 'an older profile: its value for both');
ok(await both(cr2.id, { ...P0, detail: 200, noise: 50 }) === '29/30/30 29/30/30', 'sharpening and noise reduction on their own');
await page.goto(base + '/#/'); // (leaving saves the draft)
await page.waitForTimeout(1500);
await fetch(`${base}/api/draft/${cr2.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: null }) });
await page.reload();
// on the original again (now with a crop): the editor goes to its DNG and applies the automatic there
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, cr2.id);
await fetch(`${base}/api/draft/${dn[0].id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: null }) });
await page.evaluate((p) => { window.__darkroom.recipe.geometry.crop = [0.1, 0.1, 0.9, 0.9]; window.__darkroomAuto.autoTone(p, { force: true }); }, saved);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, dn[0].id, { timeout: 60000 }).catch(() => {});
ok(await page.evaluate(() => window.__darkroom.id) === dn[0].id, 'already denoised: the editor changes to that version');
await page.waitForFunction(() => /entrauschte Fassung/.test(document.querySelector('#toast:not(.hidden)')?.textContent || ''), null, { timeout: 60000 }).catch(() => {});
const onDn = await page.evaluate(() => { const r = window.__darkroom.recipe; return { ex: r.exposure, crop: r.geometry.crop, label: window.__darkroom.history.at(-1).label }; });
ok(onDn.ex !== 0 && /^Auto \(/.test(onDn.label), 'the automatic is applied there: ' + JSON.stringify(onDn));
ok(onDn.crop[0] === 0.1, 'the crop came along');
await page.waitForTimeout(1500);
const od = (await (await fetch(`${base}/api/asset/${cr2.id}`)).json()).draft;
ok(od && od.exposure === 0 && od.geometry.crop[0] === 0.1, `the original: its crop, not the automatic (exposure ${od?.exposure})`);
await page.click('#toast .toast-act');
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, cr2.id, { timeout: 30000 });
ok(true, '"Zum Original" leads back');
await fetch(`${base}/api/draft/${cr2.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: null }) });
await page.goto('about:blank');

// 4. "Auto verbessern" for many photos: denoise first where the profile says so
const job = await post('/api/auto/batch', { ids: [cr2.id, nef.id, jpg.id], names: {}, profile: saved, save: false, size: 2048 });
t = await waitTask(`auto-${job.id}`);
ok(t && /3 Fotos als Entwurf · 1 davon KI-entrauscht/.test(t.text), 'batch: ' + (t && t.text));
const nefDn = await dngsOf(nef.id), cr2Dn = await dngsOf(cr2.id), jpgDn = await dngsOf(jpg.id);
ok(nefDn.length === 1 && cr2Dn.length === 1, 'NEF denoised, the CR2 kept its one DNG (used again)');
ok(jpgDn.length === 0, 'the JPEG stays as it is');
ok(t.drafts.includes(nefDn[0].id) && t.drafts.includes(cr2Dn[0].id) && !t.drafts.includes(nef.id), 'drafts on the DNGs, not on the originals');
// 5. the tiles: the denoised DNG has its own tag, the camera RAW keeps "RAW"
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.evaluate(() => window.__darkroomLib?.reload?.());
const tagOf = async (id) => (await page.$(`.cell[data-id="${id}"] .tags .tag.raw`)) ? page.textContent(`.cell[data-id="${id}"] .tags .tag.raw`) : null;
const libIds = await page.$$eval('.cell', (cs) => cs.map((c) => c.dataset.id));
const shown = [cr2.id, ...cr2Dn.map((x) => x.id)].filter((i) => libIds.includes(i));
for (const i of shown) {
  const tg = await tagOf(i);
  ok(i === cr2.id ? tg === 'RAW' : /Entrauscht/.test(tg), `tile tag ${i === cr2.id ? 'original' : 'DNG'}: ${tg}`);
}
ok(shown.length >= 1, `tiles checked: ${shown.length}`);
await page.screenshot({ path: `${out}/denoiseauto-tiles.png` });
// saved: a version goes on top of the stack - the tile still says the stack holds a denoised DNG
const sj = await post('/api/auto/batch', { ids: [cr2Dn[0].id], names: {}, profile: { ...saved, nr: 'off' }, save: true, size: 2048 });
await waitTask(`auto-${sj.id}`);
let top = null;
for (let t0 = Date.now(); Date.now() - t0 < 120000 && !top; await pause(1000)) {
  const s5 = await state();
  const stk = Object.values(s5.stacks).find((x) => x.assets.includes(cr2Dn[0].id));
  if (stk && stk.primaryAssetId !== cr2Dn[0].id && stk.primaryAssetId !== cr2.id) top = stk.primaryAssetId;
}
ok(!!top, 'a saved version on top of the stack');
await page.goto(base + '/');
await page.waitForSelector(`.cell[data-id="${top}"]`, { timeout: 20000 });
const topTags = await page.$$eval(`.cell[data-id="${top}"] .tags .tag`, (ts) => ts.map((t) => t.textContent));
ok(topTags.some((t) => /Entrauscht/.test(t)), 'tile of the saved version: ' + topTags.join(', '));
// 6. the viewer's picker of that stack (CR2, denoised DNG, the version saved on it)
await page.goto(`${base}/#/view/${top}`);
await page.waitForSelector('#v-vers:not(.hidden) .vv-item', { timeout: 20000 });
const dels = Object.fromEntries(await page.$$eval('#v-vers .vv-cell', (cs) => cs.map((c) => [c.querySelector('.vv-item').dataset.id, !!c.querySelector('.vv-del')])));
ok(dels[cr2Dn[0].id] && dels[cr2.id], 'viewer: 🗑 on the DNG (with its version) and on the CR2 (the DNG stays): ' + JSON.stringify(dels));
page.once('dialog', (d) => { ok(/und die darauf gespeicherte Version/.test(d.message()), 'asks about the version too: ' + d.message().split('\n')[0]); d.accept(); });
await page.click(`#v-vers .vv-cell:has(.vv-item[data-id="${cr2Dn[0].id}"]) .vv-del`);
await page.waitForFunction((id) => window.__darkroom.vid === id, cr2.id, { timeout: 20000 }).catch(() => {});
st = await state();
ok(st.assets[cr2Dn[0].id].isTrashed && st.assets[top].isTrashed && !st.assets[cr2.id].isTrashed, 'DNG and its version in the trash, the CR2 stays');
ok(await page.evaluate(() => window.__darkroom.vid) === cr2.id, 'the viewer goes on with the CR2');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
