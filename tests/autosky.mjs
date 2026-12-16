// Auto profile "Himmel zurückholen": the automatic adds an AI sky mask that darkens
// the sky; undo removes it; profiles without sky leave no mask; server render agrees.
// Needs the real models like tests/airetouch.mjs (DEPTH_MODEL at least) and alps.jpg in MOCK_DIR.
// Usage: node tests/autosky.mjs <outdir>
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
const box = (a, b, f) => {
  let s = 0, n = 0;
  for (let y = Math.floor(b[1] * GH); y < Math.ceil(b[3] * GH); y++) for (let x = Math.floor(b[0] * GW); x < Math.ceil(b[2] * GW); x++) {
    const i = (y * GW + x) * 4; s += f(a, i); n++;
  }
  return s / n;
};
const mean = (a, b) => box(a, b, (a, i) => (a[i] + a[i + 1] + a[i + 2]) / 3);
const diff = (a, c, b = [0, 0, 1, 1]) => box(a, b, (a, i) => (Math.abs(a[i] - c[i]) + Math.abs(a[i + 1] - c[i + 1]) + Math.abs(a[i + 2] - c[i + 2])) / 3);
const tile = (r) => page.evaluate(async ([id, r, GW, GH]) => {
  const res = await fetch(`/api/tile/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: r, region: [0, 0, 1, 1], scale: 0.25 }) });
  const b = await createImageBitmap(await res.blob());
  const g = document.createElement('canvas'); g.width = GW; g.height = GH;
  const x = g.getContext('2d'); x.drawImage(b, 0, 0, GW, GH);
  return Array.from(x.getImageData(0, 0, GW, GH).data);
}, [asset.id, r, GW, GH]);
const SKY = [0.3, 0.02, 0.7, 0.08], GRASS = [0, 0.75, 1, 1];
const autoMask = () => page.evaluate(() => (window.__darkroom.recipe.masks || []).find((m) => m.auto) || null);
const pick = async (id) => {
  await page.locator('.auto-more').click();
  await page.locator(`#auto-menu .ap-pick[data-id=${id}]`).click();
};

await fetch(`${base}/api/draft/${asset.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: null }) });
await page.goto(`${base}/#/edit/${asset.id}`);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.aiInfo);
await page.waitForTimeout(500);

// ---- "Natürlich": no AI masks (the reference below)
await pick('natural');
await page.waitForTimeout(800);
ok(!(await autoMask()), '"Natürlich" adds no AI mask');
const pStd = await pixels();
await page.locator('.auto-btn').click(); // undo first
await page.waitForTimeout(300);

// ---- Standard: sky (clear, a little cooler), subject and background masks
await pick('std');
await page.waitForFunction(() => ['sky', 'subject', 'background'].every((k) => (window.__darkroom.recipe.masks || []).some((m) => m.auto === k)), null, { timeout: 90000 });
const fxLit = () => page.evaluate(() => { const c = document.querySelector('#fx-canvas'); if (!c || c.classList.contains('hidden')) return 0;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n; });
await page.waitForTimeout(450);
const litC = await fxLit();
ok(litC > 100, `effect: the outline of what the AI found runs round (${litC} px lit)`);
await page.screenshot({ path: `${out}/fx-contour.png` });
const sm = await page.evaluate(() => window.__darkroom.recipe.masks.find((m) => m.auto === 'sky'));
ok(sm.adj.dehaze > 0 && sm.adj.clarity > 0 && sm.adj.temp < 0, `Standard: sky mask ${JSON.stringify(sm.adj)}`);
await page.locator('.auto-btn').click(); // undo
await page.waitForTimeout(300);

// ---- "Himmel zurückholen": the AI finds the sky, a mask darkens it
await pick('sky');
await page.waitForFunction(() => (window.__darkroom.recipe.masks || []).some((m) => m.auto === 'sky'), null, { timeout: 90000 });
await page.waitForTimeout(1500);
const m = await page.evaluate(() => window.__darkroom.recipe.masks.find((m) => m.auto === 'sky'));
ok(m.type === 'sky' && m.name === 'Himmel (Auto)', 'sky mask added by the automatic');
ok(m.adj.exposure < 0 && m.adj.highlights < 0 && m.adj.saturation > 0, `sky adjustments ${JSON.stringify(m.adj)}`);
const pSky = await pixels();
ok(mean(pSky, SKY) < mean(pStd, SKY) - 5, `sky darker than with Standard (${mean(pStd, SKY).toFixed(0)} -> ${mean(pSky, SKY).toFixed(0)})`);
ok(await page.evaluate(() => window.__darkroom.history.some((x) => /^Auto: Himmel.*\(Himmel zurückholen\)$/.test(x.label))), 'history step for the sky');
ok(await page.locator('.auto-btn.on').count() === 1, 'Auto button stays pressed after the sky came in');
await page.screenshot({ path: `${out}/autosky.png` });

// server render agrees with the preview
const recipe = await page.evaluate(() => window.__darkroom.recipe);
const t1 = await tile({ ...recipe, masks: recipe.masks.filter((q) => q.auto === 'sky') }), t0 = await tile({ ...recipe, masks: [] });
ok(mean(t1, SKY) < mean(t0, SKY) - 5, `server render: sky darker (${mean(t0, SKY).toFixed(0)} -> ${mean(t1, SKY).toFixed(0)})`);
ok(diff(t1, t0, GRASS) < 3, `server render: meadow nearly unchanged (${diff(t1, t0, GRASS).toFixed(2)})`);

// ---- applying again: still one auto mask (replaced, not added)
await pick('sky');
await page.waitForTimeout(1500);
ok(await page.evaluate(() => window.__darkroom.recipe.masks.filter((m) => m.auto === 'sky').length) === 1, 'second run replaces the auto mask');

// ---- undo takes the mask away too
await page.locator('.auto-btn').click();
await page.waitForTimeout(400);
ok(!(await autoMask()), 'undo removes the sky mask');

// ---- a profile without sky after one with: mask goes
await pick('sky');
await page.waitForFunction(() => (window.__darkroom.recipe.masks || []).some((m) => m.auto), null, { timeout: 30000 });
await pick('natural');
await page.waitForTimeout(800);
ok(!(await autoMask()), '"Natürlich" (no sky) removes the auto sky mask');

// ---- portraits: subject mask (lighter, softer), background mask (inverted, darker)
await pick('portrait-dark');
await page.waitForFunction(() => ['subject', 'background'].every((k) => (window.__darkroom.recipe.masks || []).some((m) => m.auto === k)), null, { timeout: 90000 });
await page.waitForTimeout(500);
const pm = await page.evaluate(() => window.__darkroom.recipe.masks.filter((m) => m.auto));
const bg = pm.find((m) => m.auto === 'background'), subj = pm.find((m) => m.auto === 'subject');
ok(bg && bg.type === 'subject' && bg.invert === true && bg.adj.exposure < -0.3 && bg.name === 'Hintergrund (Auto)', `background mask ${JSON.stringify(bg?.adj)}`);
ok(subj && !subj.invert && subj.adj.exposure > 0 && subj.adj.texture < 0 && subj.adj.texture >= -20 && subj.adj.clarity > 0 && subj.adj.temp <= 8, `subject mask (plastic, skin not warmed by default) ${JSON.stringify(subj?.adj)}`);
const pDark = await pixels();
ok(mean(pDark, SKY) < mean(pStd, SKY) - 10 && mean(pDark, GRASS) < mean(pStd, GRASS) - 5, `background darker (sky ${mean(pStd, SKY).toFixed(0)} -> ${mean(pDark, SKY).toFixed(0)})`);
ok(await page.evaluate(() => window.__darkroom.history.some((x) => /^Auto: (Himmel, )?Motiv, Hintergrund \(Portrait dunkler Hintergrund\)$/.test(x.label))), 'history step names both masks');
await page.screenshot({ path: `${out}/autoportrait-dark.png` });
// saving works with these masks (background: blacks / whites without contrast)
const tDark = await tile(await page.evaluate(() => window.__darkroom.recipe));
ok(mean(tDark, SKY) < mean(t0, SKY) - 10, 'server render with the background mask works');

// ---- bokeh: depth from the AI, focus on the subject, amount 25
// the pulse starts with the result and lasts 1.6 s: the page itself watches the effect layer
await page.evaluate(() => { window.__fxMax = 0; const look = () => { const c = document.querySelector('#fx-canvas');
  if (c && !c.classList.contains('hidden') && c.width) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0;
    for (let i = 3; i < d.length; i += 16) if (d[i] > 40) n++; window.__fxMax = Math.max(window.__fxMax, n * 4); }
  if (!window.__fxStop) setTimeout(look, 60); }; look(); });
await pick('portrait-dark-bokeh');
await page.waitForFunction(() => window.__darkroom.recipe.lensBlur.amount > 0, null, { timeout: 120000 });
await page.waitForFunction(() => window.__darkroom.history.some((x) => /Unschärfe/.test(x.label)), null, { timeout: 120000 });
await page.waitForTimeout(700);
const litP = await page.evaluate(() => { window.__fxStop = true; return window.__fxMax; });
ok(litP > 30, `effect: focus pulse where the blur focuses (${litP} px lit)`);
const lb = await page.evaluate(() => window.__darkroom.recipe.lensBlur);
// (in alps.jpg the subject AI finds the strip of village / trees in the middle)
ok(lb.amount === 25 && lb.fx > 0.03 && lb.fx < 0.65 && lb.fy > 0.4 && lb.fy < 0.6, `lens blur focused on the subject ${JSON.stringify(lb)}`);
ok(await page.evaluate(() => ['subject', 'background'].every((k) => window.__darkroom.recipe.masks.some((m) => m.auto === k))), 'masks of the portrait profile too');
ok(await page.evaluate(() => window.__darkroom.history.some((x) => /^Auto: (Himmel, )?Motiv, Hintergrund, Unschärfe/.test(x.label))), 'history step names the blur');
const tB = await tile(await page.evaluate(() => window.__darkroom.recipe));
ok(diff(tB, tDark, GRASS) > 0.5, `server render: the near meadow blurred (${diff(tB, tDark, GRASS).toFixed(2)})`);
await page.locator('.auto-btn').click(); // undo
await page.waitForTimeout(400);
ok(await page.evaluate(() => window.__darkroom.recipe.lensBlur.amount === 0 && !window.__darkroom.recipe.masks.some((m) => m.auto)), 'undo removes blur and masks');
await pick('portrait');
await page.waitForTimeout(1500);
const pm2 = await page.evaluate(() => window.__darkroom.recipe.masks.filter((m) => m.auto).map((m) => m.auto));
ok(pm2.includes('subject') && !pm2.includes('background'), `Portrait Studio: subject, no background mask (${pm2})`);

// ---- editor: KI badge on the sky slider
await page.locator('.auto-more').click();
await page.locator('#btn-auto-new').click();
ok((await page.locator('#auto-menu .ap-ai .ap-ki').allTextContents()).join() === 'KI,KI,KI,KI', 'sky, subject, background and blur sliders marked as AI');
await page.screenshot({ path: `${out}/autosky-edit.png` });
await page.locator('#auto-menu button', { hasText: 'Abbrechen' }).click();

ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await browser.close();
