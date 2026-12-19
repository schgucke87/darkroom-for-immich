// "Auto verbessern" on the server gives what the Auto button in the editor gives: the same photos and
// profiles, once in the browser (WebGL), once on the server (POST /api/auto/test, numpy), values
// compared. Plus: the tables (profiles, scenes) are the same in app.js and app/auto.py.
// Needs a fresh mock. Usage: node tests/autoserver.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
// the editor on the server's preview (as RAW always is; JPEG otherwise starts from Immich's preview)
await ctx.addInitScript(() => localStorage.setItem('darkroom-settings', JSON.stringify({ source: 'server', preview: '2048', v: 2 })));
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

await page.goto(base + '/');
await page.waitForSelector('.cell img');

// 1. the tables
const js = await page.evaluate(() => {
  const A = window.__darkroomAuto;
  return { AUTO_DEF: A.AUTO_DEF, AUTO_PARAMS: A.AUTO_PARAMS.map(({ k, min, max, step }) => ({ k, min, max, step })), SCENE_ADJ: A.SCENE_ADJ(), SCENE_LABEL: A.SCENE_LABEL() };
});
const py = await (await fetch(base + '/api/auto/constants')).json();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const k of ['AUTO_DEF', 'AUTO_PARAMS', 'SCENE_ADJ', 'SCENE_LABEL']) ok(same(js[k], py[k]), `${k}: the same in app.js and auto.py`);

// 2. the automatic itself
const cells = await page.$$eval('.cell', (cs) => cs.map((c) => ({ id: c.dataset.id, name: c.title })));
const photos = cells.filter((c) => /\.(CR2|NEF|jpg|JPG|heic)$/i.test(c.name)).slice(0, 4);
ok(photos.length >= 3, 'photos: ' + photos.map((p) => p.name).join(', '));
const profIds = ['std', 'natural', 'punchy', 'bw', 'portrait-dark-bokeh', 'smart', 'smart-bokeh'];
// what the recognition could say (the same for browser and server): a portrait, a landscape, a night shot
const SCENES = [
  { source: 'ml', scenes: [{ key: 'portrait', p: 0.7 }], faces: { count: 1, maxArea: 0.05, sumArea: 0.05 } },
  { source: 'ml', scenes: [{ key: 'landscape', p: 0.6 }, { key: 'sunset', p: 0.3 }], faces: { count: 0 } },
  { source: 'exif', scenes: [], faces: { count: 0 }, exif: { iso: 6400, exposureSeconds: 0.1 } },
];
const TOL = { exposure: 0.06, contrast: 3, highlights: 4, shadows: 4, whites: 4, blacks: 4, dehaze: 2, vibrance: 3, saturation: 0, temp: 2, tint: 2 };
let worst = {}, n = 0, bad = [];
for (const [pi, ph] of photos.entries()) {
  const scene = SCENES[pi % SCENES.length];
  await page.evaluate(([id, sc]) => { window.__darkroomAuto.setScene(id, sc); location.hash = `#/edit/${id}`; }, [ph.id, scene]);
  await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && !S.px.quick && S.recipe && S.info; }, ph.id, { timeout: 120000 });
  await page.waitForTimeout(300);
  for (const pid of profIds) {
    const r = await page.evaluate(async ([pid, sc]) => {
      const S = window.__darkroom, A = window.__darkroomAuto;
      const prof = A.profiles().find((p) => p.id === pid);
      const before = JSON.parse(JSON.stringify(S.recipe));
      S.autoUndo = null;
      A.autoTone(prof, { force: true, silent: true });
      if (S.autoSmartP) await S.autoSmartP;
      if (S.autoAiP) await S.autoAiP;
      const after = JSON.parse(JSON.stringify(S.recipe));
      S.recipe = before; // back for the next profile
      return { prof, before, after, scene: prof.smart ? sc : null, smart: prof.smart ? A.smartProfile(prof, sc) : null, iso: +S.info?.exif?.iso || 0 };
    }, [pid, scene]);
    const sv = await (await fetch(`${base}/api/auto/test/${ph.id}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipe: r.before, profile: r.prof, iso: r.iso, size: 2048, scene: r.scene }) })).json();
    const a = r.after, b = sv.recipe;
    const diffs = [];
    if (r.smart && JSON.stringify(Object.fromEntries(Object.entries(r.smart).sort())) !== JSON.stringify(Object.fromEntries(Object.entries(sv.profile).sort()))) diffs.push(`profile ${JSON.stringify(r.smart)} / ${JSON.stringify(sv.profile)}`);
    const lbA = a.lensBlur || {}, lbB = b.lensBlur || {};
    for (const k of ['amount', 'focus', 'range', 'fx', 'fy']) if (Math.abs((lbA[k] ?? 0) - (lbB[k] ?? 0)) > (k === 'fx' || k === 'fy' ? 0.02 : 2)) diffs.push(`lensBlur.${k} ${lbA[k]}/${lbB[k]}`);
    for (const [k, tol] of Object.entries(TOL)) {
      const d = Math.abs((a[k] ?? 0) - (b[k] ?? 0));
      worst[k] = Math.max(worst[k] || 0, d);
      if (d > tol) diffs.push(`${k} ${a[k]}/${b[k]}`);
    }
    if (JSON.stringify(a.sharpen) !== JSON.stringify(b.sharpen) || JSON.stringify(a.nr) !== JSON.stringify(b.nr)) diffs.push(`detail ${JSON.stringify([a.sharpen, a.nr])}/${JSON.stringify([b.sharpen, b.nr])}`);
    const mk = (r) => (r.masks || []).filter((m) => m.auto).map((m) => m.auto).join(',');
    if (mk(a) !== mk(b)) diffs.push(`masks ${mk(a)}/${mk(b)}`);
    else for (const [i, m] of (a.masks || []).filter((x) => x.auto).entries()) {
      const m2 = b.masks.filter((x) => x.auto)[i];
      for (const k of Object.keys(m.adj)) {
        const d = Math.abs(m.adj[k] - m2.adj[k]);
        worst['mask.' + k] = Math.max(worst['mask.' + k] || 0, d);
        if (d > (k === 'exposure' ? 0.06 : 3)) diffs.push(`${m.auto}.${k} ${m.adj[k]}/${m2.adj[k]}`);
      }
    }
    n++;
    console.log(`   ${ph.name} ${pid}: e ${a.exposure}/${b.exposure} c ${a.contrast}/${b.contrast} hl ${a.highlights}/${b.highlights} sh ${a.shadows}/${b.shadows} w ${a.whites}/${b.whites} b ${a.blacks}/${b.blacks} v ${a.vibrance}/${b.vibrance} t ${a.temp}/${b.temp} ${mk(a) ? 'masks ' + mk(a) + '/' + mk(b) : ''}${lbA.amount ? ` blur ${lbA.amount}@${lbA.focus}/${lbB.amount}@${lbB.focus}` : ''}`);
    if (diffs.length) bad.push(`${ph.name} ${pid}: ${diffs.join(', ')}`);
  }
}
console.log('   largest differences: ' + JSON.stringify(worst));
ok(!bad.length, `browser and server agree on ${n} photo/profile pairs` + (bad.length ? ': ' + bad.join(' | ') : ''));
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
