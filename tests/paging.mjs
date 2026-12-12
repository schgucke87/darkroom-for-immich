// Loading more photos while scrolling, with filters the server checks itself (RAW):
// no photo may come twice, also after opening one and going back.
// Needs a fresh mock started with MOCK_BULK=2400 MOCK_BULK_RAWS=30: 2400 more photos, only the
// 30 oldest of them RAW, so the first answers for the RAW filter hold just the 2 newest RAWs.
// Usage: node tests/paging.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await ctx.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2 })); });
const page = await ctx.newPage();
page.on('pageerror', (e) => errs.push(e.message));

const idle = () => page.waitForFunction(() => document.body.dataset.view === 'library' && !window.__darkroom.lib.loading);
/** scroll down until everything is loaded; returns [cells, distinct ids] */
async function loadAll() {
  for (let i = 0; i < 60; i++) {
    await idle();
    if (await page.evaluate(() => !window.__darkroom.lib.next)) break;
    await page.evaluate(() => document.querySelector('#grid-more').scrollIntoView());
    await page.waitForTimeout(250);
  }
  await idle();
  return page.$$eval('#grid .cell', (cs) => [cs.length, new Set(cs.map((c) => c.dataset.id)).size]);
}

await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
let [n, distinct] = await loadAll();
ok(n === 2403 && distinct === 2403, `no filter: ${n} tiles, ${distinct} different`);

await page.click('#btn-filter');
await page.locator('#filter-panel label', { hasText: 'Dateityp' }).locator('select').selectOption('raw');
await page.waitForTimeout(300);
// no scrolling here: with few matches the list end stays in view and the search must go on by itself
await page.waitForFunction(() => !window.__darkroom.lib.loading && !window.__darkroom.lib.next && document.querySelectorAll('#grid .cell').length > 2, null, { timeout: 30000 }).catch(() => {});
ok(await page.locator('#grid .cell').count() === 32, 'RAW filter: rare RAWs far down are found without scrolling: ' + await page.locator('#grid .cell').count());
[n, distinct] = await loadAll();
ok(n === 32 && distinct === 32, `RAW filter: ${n} tiles, ${distinct} different`);
const ids = await page.evaluate(() => window.__darkroom.lib.items.map((a) => a.id));
ok(new Set(ids).size === ids.length, 'RAW filter: no photo twice in the list');
await page.click('#btn-filter');

// open a photo far down, go back with the arrow at the top left
const cell = page.locator('#grid .cell').nth(20);
await cell.scrollIntoViewIfNeeded();
const opened = await cell.getAttribute('data-id');
await cell.click();
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
await page.waitForTimeout(400);
await page.click('#m-back');
await idle();
await page.waitForTimeout(800); // scrolling back to the photo may load more
[n, distinct] = await loadAll();
ok(n === 32 && distinct === 32, `back from the viewer: ${n} tiles, ${distinct} different`);
ok(await page.locator(`#grid .cell[data-id="${opened}"]`).count() === 1, 'the opened photo once');

// same via the editor
await page.locator('#grid .cell').nth(28).click();
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
await page.click('#btn-view-edit');
await page.waitForFunction(() => document.body.dataset.view === 'develop');
await page.click('#m-back');
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
await page.click('#m-back');
await idle();
await page.waitForTimeout(800);
[n, distinct] = await loadAll();
ok(n === 32 && distinct === 32, `back from the editor: ${n} tiles, ${distinct} different`);
await page.screenshot({ path: `${out}/paging_raw.png` });

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
