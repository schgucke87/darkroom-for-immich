// "Auto verbessern" for a selection in steps: check all, denoise all, masks of all, then the
// sliders; the same result as photo by photo; the setting (off, photos per block), stopping.
// Needs a fresh mock and the app with DENOISE_MODEL.
// Usage: node tests/autosteps.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const get = async (p) => (await fetch(base + p)).json();
const send = async (p, b, method = 'POST') => { const r = await fetch(base + p, { method, headers: H, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n && !a.isTrashed).id;
const cr2 = by('IMG_0001.CR2'), nef = by('DSC_0002.NEF'), jpg = by('PHONE_0003.jpg'), ids = [cr2, jpg, nef];
const dngs = async () => { const st = await state(); return Object.values(st.assets).filter((a) => !a.isTrashed && st.meta[`${a.id}:darkroom`]?.merged?.kind === 'denoise').map((a) => ({ id: a.id, src: st.meta[`${a.id}:darkroom`].merged.sources[0] })); };
const etas = [];
const run = async (body, during) => {
  const j = (await send('/api/auto/batch', body)).body, seen = [];
  let prog = 0, back = false;
  for (const t0 = Date.now(); Date.now() - t0 < 200000; await pause(60)) {
    const t = (await get('/api/tasks')).tasks.find((x) => x.key === `auto-${j.id}`);
    if (!t) continue;
    if (t.state !== 'running') return { seen, t, back };
    if (t.progress < prog - 1e-9) back = true;
    prog = t.progress;
    if (t.eta != null) etas.push({ eta: t.eta, at: Date.now() });
    const s = /(?:Block (\d+) von \d+ · )?Schritt (\d) von 4: (\S+)/.exec(t.text);
    const k = s ? `${s[1] || 1}.${s[2]}` : null;
    if (k && seen.at(-1) !== k) seen.push(k);
    await during?.(t, j);
  }
  return { seen };
};
const recipes = async (list) => Promise.all(list.map(async (i) => { const r = await get(`/api/asset/${i}`); return JSON.stringify(r.draft); }));

ok(JSON.stringify((await get('/api/server/settings')).auto) === '{"steps":true,"block":25}', 'on at first, 25 photos per block');
ok((await send('/api/server/settings', { auto: { steps: true, block: 7 } }, 'PUT')).status === 400, 'other block sizes refused');
const prof = { id: 'x', nr: 'iso', nrIso: 100, sky: 60, subject: 40, background: 30 };
for (const [i, iso] of [[cr2, 3200], [nef, 6400]]) await fetch(`${mock}/mock/exif/${i}`, { method: 'PUT', headers: H, body: JSON.stringify({ iso }) });

let early = 0;
const within = {}; // progress values seen while the same photo was being denoised
const a = await run({ ids, profile: prof }, async (t) => { const w = /Entrauschen (\d+) von/.exec(t.text); if (w) (within[w[1]] ||= new Set()).add(t.progress); if (/Schritt [12]/.test(t.text) && (await get(`/api/asset/${jpg}`)).draft) early++; });
ok(a.seen.join() === [...a.seen].sort().join() && a.seen.includes('1.2'), 'one step after the other: ' + a.seen.join(' '));
ok(!a.back, 'the progress never goes back');
ok(Object.values(within).length === 2 && Object.values(within).every((v) => v.size >= 4), 'and moves on while one photo is denoised: ' + Object.values(within).map((v) => [...v].map((x) => (x * 100).toFixed(1)).join(' ')).join(' | '));
ok(etas.length && etas.every((e) => Number.isFinite(e.eta) && e.eta >= 0 && e.eta < 600), `time left shown (${etas.length} times, first ${etas[0]?.eta} s, last ${etas.at(-1)?.eta} s)`);
ok(!early, 'the JPEG is finished in the last step, not before the denoising');
const d1 = await dngs();
ok(d1.length === 2 && d1.some((d) => d.src === cr2) && d1.some((d) => d.src === nef), 'both RAWs denoised, once each');
ok(/3 Fotos als Entwurf · 2 davon KI-entrauscht/.test(a.t.text), 'end: ' + a.t.text);
const files = [d1.find((d) => d.src === cr2).id, jpg, d1.find((d) => d.src === nef).id];
const r1 = await recipes(files);
ok(r1.every((r) => r && r !== 'null'), 'all have a draft');

// photo by photo: the same
for (const i of files) await fetch(`${base}/api/draft/${i}`, { method: 'DELETE' });
ok((await send('/api/server/settings', { auto: { steps: false, block: 25 } }, 'PUT')).body.auto.steps === false, 'switched off');
const b = await run({ ids, profile: prof });
ok(!b.seen.length && (await dngs()).length === 2, 'off: no steps; the denoised files are used again');
const r2 = await recipes(files);
const cmp = (x, y) => { const strip = (s) => s.replace(/"id":"[^"]*"/g, ''); return strip(x) === strip(y); };
ok(r1.every((r, i) => cmp(r, r2[i])), 'the same settings either way');

// stop between the steps
await send('/api/server/settings', { auto: { steps: true, block: 10 } }, 'PUT');
let stopped = false;
const c = await run({ ids, profile: { ...prof, contrast: 5 } }, async (t, j) => { if (!stopped) { stopped = true; await send(`/api/auto/batch/${j.id}/cancel`, {}); } });
ok(/abgebrochen/.test(c.t.text) && !/3 Fotos/.test(c.t.text), 'stopped: ' + c.t.text);

// the setting
const page = await (await chromium.launch()).newPage({ viewport: { width: 1200, height: 900 } });
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
await page.click('#btn-settings');
await page.evaluate(() => { document.querySelector('#steps-settings').closest('details').open = true; });
await page.waitForSelector('#set-steps-block');
ok(await page.isChecked('#set-steps') && await page.inputValue('#set-steps-block') === '10', 'settings show it');
await page.selectOption('#set-steps-block', '50');
let blk = 0;
for (const t0 = Date.now(); blk !== 50 && Date.now() - t0 < 8000; await pause(100)) blk = (await get('/api/server/settings')).auto.block;
ok(blk === 50, 'and change it: ' + blk);
await page.locator('#steps-settings').scrollIntoViewIfNeeded();
await page.screenshot({ path: out + '/autosteps.png' });
await page.context().browser().close();
