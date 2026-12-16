// Filmstrip in the viewer and the editor: folds out (F or its tab), shows the photos before and
// after, a click opens one, the choice is kept, the next page is loaded near the end.
// Needs a fresh mock with more photos than one page: MOCK_BULK=300.
// Usage: node tests/filmstrip.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const watch = (page) => { page.on('pageerror', (e) => errs.push(e.message)); };
const shown = (page) => page.waitForFunction(() => document.body.dataset.view === 'viewer' && document.querySelector('#v-img').dataset.id === location.hash.split('/')[2]
  && !document.querySelector('#v-img').classList.contains('loading'));
const strip = (page) => page.evaluate(() => {
  const b = document.querySelector('#filmstrip'), cur = b?.querySelector('.fs-item.current');
  const sr = b?.querySelector('.fs-strip')?.getBoundingClientRect(), cr = cur?.getBoundingClientRect();
  return { parent: b?.parentNode?.id, open: b?.classList.contains('open'), n: b?.querySelectorAll('.fs-item').length || 0, cur: cur?.dataset.id,
    centred: sr && cr ? Math.abs((cr.left + cr.right) / 2 - (sr.left + sr.right) / 2) < 60 : false, h: sr?.height || 0, w: sr?.width || 0 };
});

// ---------------------------------------------------------------- desktop viewer
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
watch(page);
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
const order = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
await page.click(`.cell[data-id="${order[50]}"]`);
await shown(page);
let f = await strip(page);
ok(f.parent === 'v-stage' && !f.open && f.n === 0, `viewer: folded strip at the bottom (${JSON.stringify(f)})`);
await page.keyboard.press('f');
await page.waitForTimeout(300);
f = await strip(page);
ok(f.open && f.n >= 40 && f.cur === order[50] && f.centred, `F: open, photos around the current one, current marked and centred (${JSON.stringify(f)})`);
await page.screenshot({ path: `${out}/filmstrip-viewer.png` });
const overlap = (sel) => page.evaluate((sel) => {
  const f = document.querySelector('#filmstrip').getBoundingClientRect(), p = document.querySelector(sel).getBoundingClientRect();
  return { photoBottom: Math.round(p.bottom), stripTop: Math.round(f.top), ok: p.bottom <= f.top + 1 && p.height > 50 };
}, sel);
let ov = await overlap('#v-img');
ok(ov.ok, `viewer: the photo stays above the open strip ${JSON.stringify(ov)}`);
await page.keyboard.press('f'); await page.waitForTimeout(300);
ov = await overlap('#v-img');
ok(ov.ok, `viewer: … and above the folded strip ${JSON.stringify(ov)}`);
await page.keyboard.press('f'); await page.waitForTimeout(300);
// the versions box / video bar moves above it
await page.click(`#filmstrip .fs-item[data-id="${order[52]}"]`);
await shown(page);
ok(await page.evaluate((id) => location.hash === `#/view/${id}`, order[52]), 'click: that photo in the viewer');
f = await strip(page);
ok(f.cur === order[52], 'strip follows');
await page.keyboard.press('ArrowRight');
await shown(page);
ok((await strip(page)).cur === order[53], 'arrow keys: strip follows');
// kept after a reload
await page.reload();
await shown(page);
await page.waitForTimeout(300);
ok((await strip(page)).open, 'open state kept');

// ---------------------------------------------------------------- editor
await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, order[3]);
await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && S.recipe; }, order[3], { timeout: 90000 });
await page.waitForTimeout(300);
f = await strip(page);
ok(f.parent === 'stage' && f.open && f.cur === order[3], `editor: the strip at the bottom of the photo (${JSON.stringify(f)})`);
await page.screenshot({ path: `${out}/filmstrip-editor.png` });
ov = await overlap('#canvas');
ok(ov.ok, `editor: the photo stays above the strip ${JSON.stringify(ov)}`);
await page.click(`#filmstrip .fs-item[data-id="${order[2]}"]`);
await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && S.recipe; }, order[2], { timeout: 90000 });
ok(await page.evaluate(() => window.__darkroom.navDir) === -1, 'click on an earlier photo: opened, going back');
// near the end of the loaded list: the next page comes
const n0 = await page.evaluate(() => window.__darkroom.lib.items.length);
const more = await page.evaluate(() => !!window.__darkroom.lib.next);
const lastId = await page.evaluate(() => { const it = window.__darkroom.lib.items.filter((a) => !a.video); return it[it.length - 3].id; });
await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, lastId);
await page.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.recipe, lastId, { timeout: 90000 });
if (more) {
  await page.waitForFunction((n) => window.__darkroom.lib.items.length > n, n0, { timeout: 20000 }).catch(() => {});
  ok(await page.evaluate((n) => window.__darkroom.lib.items.length > n, n0), `near the end: next page loaded (${n0} → ${await page.evaluate(() => window.__darkroom.lib.items.length)})`);
} else ok(false, 'mock has only one page (start it with MOCK_BULK=300)');
// fold away with the tab
await page.click('#filmstrip .fs-head');
await page.waitForTimeout(200);
f = await strip(page);
ok(!f.open && f.n === 0, 'tab: folded away');
await page.close();

// ---------------------------------------------------------------- phone
{
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  watch(p);
  await p.goto(base + '/');
  await p.waitForSelector('#grid .cell img');
  await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.filmstrip = true; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
  await p.reload();
  await p.waitForSelector('#grid .cell img');
  await p.tap(`.cell[data-id="${order[4]}"]`);
  await shown(p);
  await p.waitForTimeout(300);
  const fm = await strip(p);
  const vw = await p.evaluate(() => innerWidth);
  ok(fm.open && fm.n > 5 && fm.w <= vw + 1 && fm.h < 90, `phone: strip fits (${JSON.stringify(fm)})`);
  // scrolling the strip does not swipe to another photo
  const box = await p.locator('#filmstrip .fs-strip').boundingBox();
  await p.touchscreen.tap(box.x + 5, box.y + box.height / 2).catch(() => {});
  await p.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await p.evaluate(() => { const s = document.querySelector('#filmstrip .fs-strip'); s.scrollLeft += 200; });
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${out}/filmstrip-phone.png` });
  const t = await p.locator(`#filmstrip .fs-item[data-id="${order[6]}"]`);
  await t.scrollIntoViewIfNeeded();
  await t.tap();
  await shown(p);
  ok(await p.evaluate((id) => location.hash === `#/view/${id}`, order[6]), 'phone: tap opens the photo');
  await ctx.close();
}

ok(errs.length === 0, `no page errors ${JSON.stringify(errs)}`);
await browser.close();
