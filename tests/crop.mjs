// Crop: "Original" is the default ratio, two fingers move the frame and make it bigger/smaller
// (keeping its ratio), the ratio chooser follows a photo already cut to another ratio.
// Usage: node tests/crop.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 850 }, hasTouch: true });
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const cdp = await ctx.newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
const ready = () => page.waitForFunction(() => window.__darkroom.px && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 90000 });
// crop in pixels of the oriented photo, and the photo's own ratio
const geo = () => page.evaluate(() => {
  const S = window.__darkroom, g = S.recipe.geometry, rot = g.rot % 2;
  const w1 = rot ? S.px.h : S.px.w, h1 = rot ? S.px.w : S.px.h;
  return { crop: g.crop.slice(), r: (g.crop[2] * w1) / (g.crop[3] * h1), orig: w1 / h1 };
});
const frame = () => page.$eval('#overlay .frame', (f) => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });

await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.locator('.cell').first().click(); await page.click('#btn-view-edit');
await ready();
const id0 = await page.evaluate(() => window.__darkroom.id);
await page.click('#btn-crop');
ok(await page.inputValue('#aspect') === 'orig', 'ratio: Original by default');

// a corner drag keeps the photo's ratio
let f = await frame();
await page.mouse.move(f.x + f.w - 1, f.y + f.h - 1);
await page.mouse.down();
await page.mouse.move(f.x + f.w * 0.6, f.y + f.h * 0.9, { steps: 6 });
await page.mouse.up();
let g = await geo();
ok(g.crop[2] < 0.95 && Math.abs(g.r / g.orig - 1) < 0.01, `corner drag keeps the original ratio (${g.r.toFixed(3)} / ${g.orig.toFixed(3)})`);

// two fingers: smaller, then moved, ratio kept
f = await frame();
let cx = f.x + f.w / 2, cy = f.y + f.h / 2;
const g0 = await geo();
await touch('touchStart', [[cx - 100, cy], [cx + 100, cy]]);
for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 100 + i * 6, cy], [cx + 100 - i * 6, cy]]); await page.waitForTimeout(16); }
await touch('touchEnd', []);
g = await geo();
ok(Math.abs(g.crop[2] / g0.crop[2] - 104 / 200) < 0.03 && Math.abs(g.r / g.orig - 1) < 0.01, `pinch: frame smaller (${(g.crop[2] / g0.crop[2]).toFixed(2)}), same ratio`);
const g1 = g;
f = await frame(); cx = f.x + f.w / 2; cy = f.y + f.h / 2;
await touch('touchStart', [[cx - 60, cy], [cx + 60, cy]]);
for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 60 - i * 8, cy - i * 5], [cx + 60 - i * 8, cy - i * 5]]); await page.waitForTimeout(16); }
await touch('touchEnd', []);
g = await geo();
ok(g.crop[0] < g1.crop[0] - 0.02 && g.crop[1] < g1.crop[1] - 0.01 && Math.abs(g.crop[2] / g1.crop[2] - 1) < 0.02, 'two fingers moved: frame follows, same size');
// spread: bigger, but never past the photo
f = await frame(); cx = f.x + f.w / 2; cy = f.y + f.h / 2;
await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]);
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx - 40 - i * 60, cy], [cx + 40 + i * 60, cy]]); await page.waitForTimeout(16); }
await touch('touchEnd', []);
g = await geo();
ok(g.crop[2] > 0.95 && g.crop[0] >= 0 && g.crop[0] + g.crop[2] <= 1.0001 && g.crop[1] + g.crop[3] <= 1.0001, `spread: up to the whole photo (${g.crop.map((v) => v.toFixed(3))})`);
await page.screenshot({ path: `${out}/crop_pinch.png` });

// 1:1 chosen: stays for this photo, the next photo starts with Original
await page.selectOption('#aspect', '1');
g = await geo();
ok(Math.abs(g.r - 1) < 0.01, 'square chosen');
await page.keyboard.press('Enter');
await page.click('#btn-crop');
ok(await page.inputValue('#aspect') === '1', 'reopened: still 1 : 1');
await page.keyboard.press('Enter');
await page.keyboard.press('ArrowRight');
await page.waitForFunction((id) => window.__darkroom.id !== id, id0);
await ready();
await page.click('#btn-crop');
ok(await page.inputValue('#aspect') === 'orig', 'next photo: Original');
await page.keyboard.press('Escape');
// back to the square one after a reload: the chooser reads the crop
await page.goto(base + '/#/edit/' + id0);
await page.reload();
await ready();
await page.waitForFunction((id) => window.__darkroom.id === id, id0);
await page.click('#btn-crop');
ok(await page.inputValue('#aspect') === '1', 'a photo cut square: chooser shows 1 : 1');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await b.close();
