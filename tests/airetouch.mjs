// KI-Retusche: sky / subject masks and removing objects (LaMa).
// Needs the real models (LAMA_MODEL, SUBJECT_MODEL, DEPTH_MODEL) and a mock
// whose MOCK_DIR holds a landscape photo AI_PHOTO (default alps.jpg: sky above
// mountains, a lone tree in the meadow at about x 0.76, y 0.54).
// Usage: node tests/airetouch.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const photo = process.env.AI_PHOTO || 'alps.jpg';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const asset = Object.values((await state()).assets).find((a) => a.originalFileName === photo);
if (!asset) { console.log('FAIL test photo missing: ' + photo); process.exit(1); }
const GW = 160, GH = 120;
const pixels = () => page.evaluate(([GW, GH]) => {
  const c = document.querySelector('#canvas');
  const g = document.createElement('canvas'); g.width = GW; g.height = GH;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, GW, GH);
  return Array.from(x.getImageData(0, 0, GW, GH).data);
}, [GW, GH]);
/** mean absolute difference (per channel) inside a box of the picture (fractions) */
const diff = (a, b, box = [0, 0, 1, 1]) => {
  let s = 0, n = 0;
  for (let y = Math.floor(box[1] * GH); y < Math.ceil(box[3] * GH); y++) for (let x = Math.floor(box[0] * GW); x < Math.ceil(box[2] * GW); x++) {
    const i = (y * GW + x) * 4;
    for (let k = 0; k < 3; k++) { s += Math.abs(a[i + k] - b[i + k]); n++; }
  }
  return s / n;
};
const mean = (a, box) => {
  let s = 0, n = 0;
  for (let y = Math.floor(box[1] * GH); y < Math.ceil(box[3] * GH); y++) for (let x = Math.floor(box[0] * GW); x < Math.ceil(box[2] * GW); x++) {
    const i = (y * GW + x) * 4; s += a[i] + a[i + 1] + a[i + 2]; n += 3;
  }
  return s / n;
};
const openPanel = (id) => page.evaluate((id) => { const d = [...document.querySelectorAll('#panels details')].find((x) => x.querySelector('summary')?.textContent.includes(id)); if (d) d.open = true; d?.scrollIntoView(); }, id);
const tile = (r) => page.evaluate(async ([id, r, GW, GH]) => {
  const res = await fetch(`/api/tile/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: r, region: [0, 0, 1, 1], scale: 0.25 }) });
  const b = await createImageBitmap(await res.blob());
  const g = document.createElement('canvas'); g.width = GW; g.height = GH;
  const x = g.getContext('2d'); x.drawImage(b, 0, 0, GW, GH);
  return Array.from(x.getImageData(0, 0, GW, GH).data);
}, [asset.id, r, GW, GH]);
const SKY = [0.3, 0.02, 0.7, 0.08], GRASS = [0, 0.75, 1, 1];

const info = await (await fetch(`${base}/api/ai`)).json();
ok(info.erase.available && info.sky.available && info.subject.available, 'AI tools available ' + JSON.stringify(info));

// start without a draft from an earlier run
await fetch(`${base}/api/draft/${asset.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: null }) });
await page.goto(`${base}/#/edit/${asset.id}`);
await page.waitForFunction(() => window.__darkroom.px);
await page.waitForTimeout(500);
const p0 = await pixels();

// ------------------------------------------------------------ sky mask
await page.click('#btn-masks');
await openPanel('Masken');
await page.waitForSelector('button[data-ai="sky"]:not([disabled])');
await page.click('button[data-ai="sky"]');
ok(await page.evaluate(() => window.__darkroom.recipe.masks[0]?.type === 'sky'), 'sky mask added');
await page.waitForTimeout(300);
ok(await page.evaluate(() => window.__darkroom.ai.sky === 'ok' || (!document.querySelector('#depth-scan').classList.contains('hidden')
  && /Himmel wird erkannt/.test(document.querySelector('#depth-scan').textContent))), 'scan over the photo while the sky is detected');
await page.screenshot({ path: `${out}/ai_sky_scan.png` });
await page.waitForFunction(() => window.__darkroom.ai.sky === 'ok', null, { timeout: 90000 });
ok(await page.evaluate(() => !!window.__darkroom.maskReveal), 'found sky shown for a moment');
await page.screenshot({ path: `${out}/ai_sky_reveal.png` });
await page.waitForFunction(() => !window.__darkroom.maskReveal && document.querySelector('#depth-scan').classList.contains('hidden'), null, { timeout: 5000 });
ok(await page.isHidden('#ai-badge'), 'progress badge gone');
await page.locator('.mask-detail .slider', { hasText: 'Belichtung' }).locator('input.val').fill('-1.5');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
const p1 = await pixels();
ok(mean(p1, SKY) < mean(p0, SKY) - 25, `sky darker (${mean(p0, SKY).toFixed(0)} -> ${mean(p1, SKY).toFixed(0)})`);
ok(diff(p0, p1, GRASS) < 1.5, `meadow unchanged (${diff(p0, p1, GRASS).toFixed(2)})`);
await page.screenshot({ path: `${out}/ai_sky.png` });
// overlay shows the detected sky
await page.keyboard.press('o');
await page.waitForTimeout(300);
const po = await pixels();
ok(diff(p1, po, SKY) > 20 && diff(p1, po, GRASS) < 1.5, 'overlay on the sky only');
await page.screenshot({ path: `${out}/ai_sky_overlay.png` });
await page.keyboard.press('o');
// server render matches (mask sampled the same way)
let recipe = await page.evaluate(() => window.__darkroom.recipe);
await page.waitForTimeout(300);
const t1 = await tile(recipe);
const p1b = await pixels();
// (the preview starts from Immich's preview image: compare against the same difference without masks)
const t0 = await tile({ ...recipe, masks: [] }), d0 = diff(t0, p0);
ok(diff(t1, p1b) < d0 + 1.5, `server render matches the preview (${diff(t1, p1b).toFixed(2)}, without masks ${d0.toFixed(2)})`);
ok(mean(t1, SKY) < mean(p0, SKY) - 25, 'server render: sky darker');
// a mask that only changes the temperature (the tint stays a single value) renders on the server too
{
  const rt = { ...recipe, masks: [{ ...recipe.masks[0], adj: { temp: -40 } }] };
  const tt = await tile(rt);
  ok(tt && diff(tt, t0) > 2, 'server render with a temperature-only mask');
}
// with a lens correction the map still sits on the sky (sampled at the source position) - same on the server
await page.evaluate(() => { window.__darkroom.recipe.lens.manual = 60; window.dispatchEvent(new Event('resize')); });
await page.waitForTimeout(500);
const pl = await pixels();
const tl = await tile(await page.evaluate(() => window.__darkroom.recipe));
const tl0 = await tile({ ...(await page.evaluate(() => window.__darkroom.recipe)), masks: [] });
ok(diff(tl, pl) < diff(tl0, p0) + 2, `lens corrected: server render matches the preview (${diff(tl, pl).toFixed(2)})`);
ok(mean(tl, SKY) < mean(tl0, SKY) - 25 && diff(tl, tl0, GRASS) < 1.5, `lens corrected: the sky darker, the meadow not (${mean(tl0, SKY).toFixed(0)} -> ${mean(tl, SKY).toFixed(0)}, meadow ${diff(tl, tl0, GRASS).toFixed(2)})`);
await page.evaluate(() => { window.__darkroom.recipe.lens.manual = 0; window.dispatchEvent(new Event('resize')); });
await page.waitForTimeout(300);
// inverted: everything but the sky
await page.locator('.mask-detail label', { hasText: 'Umkehren' }).locator('input').check();
await page.waitForTimeout(400);
const pi = await pixels();
ok(diff(p0, pi, SKY) < 2 && mean(pi, GRASS) < mean(p0, GRASS) - 15, 'inverted mask: ground darker, sky as before');
await page.locator('.mask-detail label', { hasText: 'Umkehren' }).locator('input').uncheck();

// ------------------------------------------------------------ subject mask
await page.click('button[data-ai="subject"]');
await page.waitForFunction(() => window.__darkroom.ai.subject === 'ok' || window.__darkroom.ai.subject === 'error', null, { timeout: 90000 });
ok(await page.evaluate(() => window.__darkroom.ai.subject === 'ok' && window.__darkroom.recipe.masks[1]?.type === 'subject'), 'subject mask loaded');
const mapsz = await page.evaluate(() => [window.__darkroom.ai, document.querySelector('.mask-list').textContent]);
ok(mapsz[1].includes('Himmel') && mapsz[1].includes('Motiv'), 'both masks listed');
await page.waitForFunction(() => !window.__darkroom.maskReveal, null, { timeout: 5000 });

// ------------------------------------------------------------ remove an object
await page.click('#btn-heal');
await openPanel('Reparieren');
ok(await page.locator('#panels .spots select').inputValue() === 'erase', 'AI removal is the default repair mode');
ok(await page.evaluate(() => window.__darkroom.tool === 'heal' && window.__darkroom.spotOpts.mode === 'erase'), 'erase mode');
const pe0 = await pixels();
const box = await page.locator('#canvas').boundingBox();
const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
await page.evaluate(() => { window.__darkroom.eraseSize = 0.02; });
const TREE = [0.73, 0.42, 0.8, 0.62];
await page.mouse.move(...at(0.76, 0.45));
await page.mouse.down();
for (let k = 1; k <= 10; k++) await page.mouse.move(...at(0.76 + 0.004 * Math.sin(k), 0.45 + 0.015 * k));
// right after a move (the overlay is redrawn on each one) the painted trail is fully visible
const trail = await page.evaluate(() => {
  const g = document.querySelector('#local-overlay .erase-sel');
  if (!g) return null;
  const cs = getComputedStyle(g), r = g.getBoundingClientRect();
  return { op: +cs.opacity, anim: cs.animationName, w: r.width, h: r.height, paths: g.querySelectorAll('path').length };
});
ok(trail && trail.op > 0.5 && trail.anim === 'none' && trail.h > 40 && trail.paths === 2, 'red trail visible while painting ' + JSON.stringify(trail));
await page.mouse.up();
ok(await page.evaluate(() => window.__darkroom.recipe.erase.length === 1 && window.__darkroom.recipe.erase[0].strokes[0].pts.length >= 8), 'stroke recorded as one removal');
await page.waitForTimeout(500);
const busy = await page.evaluate(() => {
  const o = document.querySelector('#local-overlay');
  return { busy: !!window.__darkroom.eraseBusy, scan: !!o.querySelector('.erase-busy rect[fill^="url"] animateTransform'), mask: !!o.querySelector('mask path'),
    label: o.querySelector('.erase-label text')?.textContent || '' };
});
if (busy.busy) await page.screenshot({ path: `${out}/ai_erase_busy.png` });
await page.waitForFunction(() => window.__darkroom.pxErase && !window.__darkroom.eraseBusy, null, { timeout: 120000 });
ok(busy.busy && busy.scan && busy.mask && busy.label.includes('Wird entfernt'), 'scan effect on the painted area while removing ' + JSON.stringify(busy));
await page.waitForTimeout(100);
ok(await page.evaluate(() => !document.querySelector('#local-overlay .erase-busy')), 'scan effect gone when done');
await page.waitForTimeout(400);
const pe1 = await pixels();
ok(diff(pe0, pe1, TREE) > 3, `tree area changed (${diff(pe0, pe1, TREE).toFixed(2)})`);
ok(diff(pe0, pe1, [0, 0, 0.6, 1]) < 2.5, `rest of the preview about the same (${diff(pe0, pe1, [0, 0, 0.6, 1]).toFixed(2)})`);
ok((await page.textContent('#erase-count')).includes('1 Entfernung'), 'count in the panel');
await page.screenshot({ path: `${out}/ai_erase.png` });
// before/after: the photo without removal and masks
await page.click('#btn-before');
await page.waitForTimeout(400);
const pb = await pixels();
await page.click('#btn-before');
await page.waitForTimeout(400);
ok(diff(pb, p0) < 1.5, `before view shows the original (${diff(pb, p0).toFixed(2)})`);
ok(diff(await pixels(), pe1) < 0.5, 'after view again with the removal');
// server render with the removal
recipe = await page.evaluate(() => window.__darkroom.recipe);
const te = await tile(recipe);
ok(diff(te, pe1, TREE) < 6, `server render: removal like the preview (${diff(te, pe1, TREE).toFixed(2)})`);
const tn = await tile({ ...recipe, erase: [] });
ok(diff(te, tn, TREE) > 3, 'server render without removal differs');
ok(diff(te, tn, [0, 0, 0.6, 1]) < 0.2 && diff(te, tn, [0, 0, 1, 0.35]) < 0.2, `server render: rest of the photo untouched (${diff(te, tn, [0, 0, 0.6, 1]).toFixed(3)})`);
// second removal builds on the first
await page.mouse.move(...at(0.2, 0.85));
await page.mouse.down();
await page.mouse.move(...at(0.25, 0.86));
await page.mouse.up();
await page.waitForFunction(() => window.__darkroom.recipe.erase.length === 2 && !window.__darkroom.eraseBusy, null, { timeout: 120000 });
await page.waitForTimeout(600);
const pe2 = await pixels();
ok(diff(pe1, pe2, TREE) < 1, `first removal kept (${diff(pe1, pe2, TREE).toFixed(2)})`);
// undo, take back
await page.keyboard.press('Control+z');
await page.waitForTimeout(1200);
ok(await page.evaluate(() => window.__darkroom.recipe.erase.length === 1), 'undo removes the last removal');
ok(diff(await pixels(), pe1) < 1, 'preview back to one removal');
// draft keeps the removal
await page.waitForTimeout(1500);
const dr = await page.evaluate(async (id) => (await (await fetch(`/api/asset/${id}`)).json()).draft, asset.id);
ok(dr?.erase?.length === 1 && dr.masks?.length === 2, 'draft has removal and masks');
// presets / copied settings leave removals out
await page.evaluate(() => document.querySelector('#btn-copy')?.click());
const clip = await page.evaluate(() => window.__darkroom.clipboard);
ok(clip && !('erase' in clip) && clip.masks?.length === 2, 'copied settings without removals');
await page.locator('#panels .spots button', { hasText: 'Alle' }).click();
await page.waitForTimeout(800);
ok(await page.evaluate(() => !window.__darkroom.pxErase && window.__darkroom.recipe.erase.length === 0), 'all removals taken back');
await page.waitForFunction(() => !document.querySelector('.xfade'), null, { timeout: 3000 }).catch(() => {});
await page.waitForTimeout(200);
{ const dd = diff(await pixels(), pe0); ok(dd < 0.5, `preview without removals (${dd.toFixed(2)})`); }
// settings: where the AI runs (graphics card / processor), stored on the server
await page.click('#btn-settings');
await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
await page.waitForSelector('#ai-settings select[data-task="retouch"]');
const rows = await page.evaluate(() => [...document.querySelectorAll('#ai-settings select')].map((x) => x.dataset.task + ':' + x.value));
ok(rows.length === 3 && rows.includes('retouch:auto') && rows.includes('depth:auto'), 'settings list the three AI tasks ' + JSON.stringify(rows));
await page.selectOption('#ai-settings select[data-task="retouch"]', 'cpu');
await page.locator('#ai-settings input[data-task="retouch"]').uncheck();
await page.waitForTimeout(500);
let as = await (await fetch(`${base}/api/ai/settings`)).json();
const rt = as.tasks.find((t) => t.id === 'retouch');
ok(rt.device === 'cpu' && rt.fallback === false, 'retouch: processor, no fallback saved ' + JSON.stringify(rt));
await page.keyboard.press('Escape');
// a removal still works on the processor
await page.locator('#panels .spots select').selectOption('erase');
const rx = 0.25 + Math.random() * 0.2; // a new place each run: not from the cache, the network really runs
await page.mouse.move(...at(rx, 0.8)); await page.mouse.down(); await page.mouse.move(...at(rx + 0.03, 0.81)); await page.mouse.up();
await page.waitForFunction(() => window.__darkroom.pxErase && !window.__darkroom.eraseBusy, null, { timeout: 120000 });
as = await (await fetch(`${base}/api/ai/settings`)).json();
ok(as.tasks.find((t) => t.id === 'retouch').status.device === 'cpu', 'status: last run on the processor');
await fetch(`${base}/api/ai/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: { retouch: { device: 'auto', fallback: true } } }) });
// reopen: maps come from the server cache (quick), removal state from the draft
await page.goto(`${base}/#/library`);
await page.goto(`${base}/#/edit/${asset.id}`);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.ai.sky === 'ok', null, { timeout: 30000 });
ok(true, 'reopened, sky map loaded again');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
