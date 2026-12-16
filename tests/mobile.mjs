// Mobile UI test (phone emulation, touch gestures) against the mock Immich.
// Usage: node tests/mobile.mjs <outdir>   – needs a fresh mock (no saved edits yet).
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
const page = await ctx.newPage();
// Darkroom's own preview (its size depends on the device); the Immich preview has its own test
await page.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ source: 'darkroom', v: 2 })); });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console ' + m.text()); });
const cdp = await ctx.newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
const S = (expr) => page.evaluate(expr);
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.waitForTimeout(800);
ok(await S(() => document.body.classList.contains('mobile')), 'mobile class set');
await page.waitForFunction(() => /%/.test(document.querySelector('#sl-cpu').textContent));
ok(await S(() => { const r = document.querySelector('#srvload').getBoundingClientRect(), g = document.querySelector('#btn-settings').getBoundingClientRect();
  return r.width > 0 && r.right <= g.left && r.height <= 44; }), 'server meter shown on the phone, fits the top bar');
await page.tap('#srvload');
await page.waitForTimeout(300);
ok(/Darkroom: CPU/.test(await S(() => document.querySelector('#toast').textContent)), 'tap on the meter shows the details');
await shot('1-library');
const proxyReq = page.waitForRequest((r) => r.url().includes('/api/proxy/'));
await page.locator('.cell[title$=".CR2"]').first().click();
await page.click('#btn-view-edit'); // library -> viewer -> editor
ok((await proxyReq).url().includes('size=1280'), 'proxy requested at 1280');
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe, null, { timeout: 60000 });
await page.waitForTimeout(800);
ok(await S(() => window.__darkroom.px.w <= 1280 && window.__darkroom.px.h <= 1280), 'proxy size <= 1280');
await shot('2-develop-light');

// drag the exposure row with the mouse (relative drag)
const row = page.locator('.slider', { has: page.locator('label', { hasText: /^Belichtung$/ }) });
const bb = await row.boundingBox();
await page.mouse.move(bb.x + 40, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + 80, bb.y + bb.height / 2, { steps: 5 });
await page.mouse.move(bb.x + 100, bb.y + bb.height / 2, { steps: 5 });
await page.mouse.up();
const ev = await S(() => window.__darkroom.recipe.exposure);
ok(ev > 0.5 && ev < 3, `relative drag exposure=${ev}`);
// double tap resets
await row.locator('label').tap(); await page.waitForTimeout(80); await row.locator('label').tap();
await page.waitForTimeout(200);
ok(await S(() => window.__darkroom.recipe.exposure) === 0, 'double tap resets');

for (const c of ['color', 'mix', 'grading', 'effects', 'detail', 'curve', 'presets']) {
  await page.locator(`#m-bar [data-cat=${c}]`).tap();
  await page.waitForTimeout(250);
  await shot(`3-cat-${c}`);
}
ok(await S(() => !document.querySelector('#develop > .side.left').offsetParent === false), 'presets sheet visible');
await page.locator('#m-bar [data-act=auto]').tap();
await page.waitForTimeout(300);
ok(await S(() => window.__darkroom.recipe.exposure !== 0), 'auto tone');

// crop
await page.locator('#m-bar [data-cat=crop]').tap();
await page.waitForTimeout(400);
ok(await S(() => window.__darkroom.tool === 'crop'), 'crop tool active');
await shot('4-crop');
const ne = await page.locator('#overlay rect.hit[data-h=nw]').boundingBox();
await touch('touchStart', [[ne.x + ne.width / 2, ne.y + ne.height / 2]]);
for (let i = 1; i <= 6; i++) await touch('touchMove', [[ne.x + ne.width / 2 + i * 10, ne.y + ne.height / 2 + i * 10]]);
await touch('touchEnd', []);
const crop = await S(() => window.__darkroom.recipe.geometry.crop);
ok(crop[0] > 0.02 && crop[1] > 0.02, `crop handle by touch ${crop.map((v) => v.toFixed(3))}`);
await page.waitForTimeout(800);
await page.getByRole('button', { name: 'Fertig' }).tap();
await page.waitForTimeout(300);
ok(await S(() => window.__darkroom.tool === null && window.__darkroom.mcat === 'presets'), 'crop done returns to previous category ' + await S(() => JSON.stringify([window.__darkroom.tool, window.__darkroom.mcat, window.__darkroom.prevCat])));
await page.locator('#m-bar [data-cat=light]').tap();

// pinch zoom
const st = await page.locator('#stage').boundingBox();
const cx = st.x + st.width / 2, cy = st.y + st.height / 2;
await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx - 30 - i * 15, cy], [cx + 30 + i * 15, cy]]);
await touch('touchEnd', []);
await page.waitForTimeout(300);
const z = await S(() => window.__darkroom.zoom);
ok(typeof z === 'number', `pinch zoom -> ${z}`);
await page.waitForTimeout(1500);
await shot('5-pinched');
// double tap -> fit
await page.touchscreen.tap(cx, cy); await page.waitForTimeout(100); await page.touchscreen.tap(cx, cy);
await page.waitForTimeout(300);
ok(await S(() => window.__darkroom.zoom === 'fit'), 'double tap back to fit');

// long press -> before
await touch('touchStart', [[cx, cy]]);
await page.waitForTimeout(600);
ok(await S(() => window.__darkroom.before === true), 'hold shows before');
await shot('6-before');
await touch('touchEnd', []);
await page.waitForTimeout(100);
ok(await S(() => window.__darkroom.before === false), 'release shows after');

// swipe to next photo
const id0 = await S(() => window.__darkroom.id);
await touch('touchStart', [[cx + 100, cy]]);
for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx + 100 - i * 30, cy]]);
await touch('touchEnd', []);
await page.waitForTimeout(500);
const id1 = await S(() => window.__darkroom.id);
ok(id0 !== id1, 'swipe opened neighbour');
await page.waitForFunction(() => window.__darkroom.px, null, { timeout: 60000 });
await page.waitForTimeout(800);
await page.goBack();
await page.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.px, id0, { timeout: 60000 });

// save
await page.locator('#btn-save-more').tap();
await page.waitForSelector('#save-menu:not(.hidden)');
await shot('7-save');
await page.locator('#save-menu button', { hasText: 'Speichern' }).first().tap();
await page.waitForFunction(() => !window.__darkroom.saving && /gespeichert/i.test(document.querySelector('#toast').textContent), null, { timeout: 90000 });
ok(/gespeichert/i.test(await page.locator('#toast').textContent()), 'saved from mobile');

// the small arrow next to Auto: choose the profile
{
  const first = await S(() => { const bar = document.querySelector('#m-bar'), a = bar.querySelector('[data-act=auto]'); return { first: bar.firstElementChild === a, dl: a.getBoundingClientRect().left - bar.getBoundingClientRect().left }; });
  ok(first.first && first.dl < 8, `Auto is the first button, at the left ${JSON.stringify(first)}`);
  await S(() => { document.querySelector('#m-bar').scrollLeft = 400; });
  await page.waitForTimeout(150);
  const stay = await S(() => { const bar = document.querySelector('#m-bar').getBoundingClientRect(), a = document.querySelector('#m-bar [data-act=auto]').getBoundingClientRect(), m = document.querySelector('#m-bar [data-act=auto-more]').getBoundingClientRect();
    const top = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)?.closest('button');
    return { left: Math.round(a.left - bar.left), arrow: Math.round(m.left - a.right), onTop: top?.dataset.act === 'auto' }; });
  ok(stay.left < 8 && stay.onTop && Math.abs(stay.arrow) < 4, `bar scrolled: Auto and its arrow stay at the left ${JSON.stringify(stay)}`);
  await shot('8-auto-left');
  await S(() => { document.querySelector('#m-bar').scrollLeft = 0; });
  const r = await S(() => { const a = document.querySelector('#m-bar [data-act=auto]').getBoundingClientRect(), m = document.querySelector('#m-bar [data-act=auto-more]').getBoundingClientRect();
    return { gap: m.left - a.right, w: m.width, vis: m.width > 0 && m.height > 0 }; });
  ok(r.vis && r.w < 40 && Math.abs(r.gap) < 12, `arrow right next to Auto ${JSON.stringify(r)}`);
  await page.locator('#m-bar [data-act=auto-more]').tap();
  await page.waitForSelector('#auto-menu');
  ok(await page.locator('#auto-menu.sheet').count() === 1, 'arrow opens the profile sheet');
  await shot('8-auto-arrow');
  await page.locator('#auto-menu .ap-pick[data-id=warm]').tap();
  await page.waitForTimeout(400);
  ok(await S(() => window.__darkroom.autoPresets.active) === 'warm', 'profile chosen from the sheet');
}
// the controls when the editor opens: as set
{
  const eid = await S(() => window.__darkroom.id);
  const setSheet = async (v) => {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForSelector('.cell img');
    await page.locator('#btn-settings').tap();
    await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
    await page.waitForSelector('#set-msheet');
    await page.selectOption('#set-msheet', v);
    await page.locator('.modal .actions button').tap();
    await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, eid);
    await page.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.px, eid, { timeout: 60000 });
    await page.waitForTimeout(300);
    return S(() => document.querySelector('#develop').dataset.cat);
  };
  ok(await setSheet('closed') === '', 'setting "Zugeklappt": editor opens with the photo only');
  await shot('8-sheet-closed');
  ok(await setSheet('light') === 'light', 'setting "Aufgeklappt": the light controls open');
  await page.locator('#m-bar [data-cat=color]').tap();
  await page.waitForTimeout(200);
  ok(await setSheet('last') === 'color', 'setting "Wie zuletzt": as it was');
}

// landscape
await page.setViewportSize({ width: 915, height: 412 });
await page.waitForTimeout(600);
ok(await S(() => document.body.classList.contains('mobile')), 'landscape phone still mobile');
await shot('8-landscape');
await page.locator('#m-back').tap();
await page.waitForTimeout(600);
await page.setViewportSize({ width: 412, height: 915 });
await page.locator('#tools').evaluate(() => { location.hash = '#/tools'; });
await page.waitForTimeout(1500);
await shot('9-tools');
// desktop unaffected
await page.setViewportSize({ width: 1400, height: 900 });
await page.waitForTimeout(400);
ok(!(await S(() => document.body.classList.contains('mobile'))), 'wide window uses desktop layout');
ok(!errs.length, 'no page errors' + (errs.length ? ':\n' + errs.join('\n') : ''));
await browser.close();
