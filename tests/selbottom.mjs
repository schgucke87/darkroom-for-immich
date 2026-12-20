// Phone, selecting: the selection bar floats over the photos - scrolled to the very end, the last
// photos must still be tappable (not under the bar). Usage: node tests/selbottom.mjs <outdir> (MOCK_BULK=60)
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
for (const [name, dev] of [['phone', devices['Pixel 7']], ['small phone', devices['iPhone SE']]]) {
  const page = await (await browser.newContext({ ...dev })).newPage();
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell img');
  await page.click('#btn-select');
  await page.waitForSelector('#sel-bar:not(.hidden)');
  // to the very end (all pages loaded)
  for (let k = 0; k < 30; k++) {
    await page.evaluate(() => { const w = document.querySelector('#grid-wrap'); w.scrollTop = w.scrollHeight; });
    await page.waitForTimeout(250);
    if (/Fotos$/.test((await page.textContent('#grid-more')).trim())) break;
  }
  await page.evaluate(() => { const w = document.querySelector('#grid-wrap'); w.scrollTop = w.scrollHeight; });
  await page.waitForTimeout(400);
  const res = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#grid .cell')];
    const maxB = Math.max(...cells.map((c) => c.getBoundingClientRect().bottom));
    const last = cells.filter((c) => c.getBoundingClientRect().bottom > maxB - 2); // the bottom row
    const bar = document.querySelector('#sel-bar').getBoundingClientRect();
    window.__lastRow = last.map((c) => c.dataset.id);
    return { n: cells.length, barH: Math.round(bar.height), barTop: Math.round(bar.top), hits: last.map((c) => { const r = c.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const el = document.elementFromPoint(x, y); return { bottom: Math.round(r.bottom), free: !!el && el.closest('.cell') === c }; }) };
  });
  ok(res.hits.every((h) => h.free && h.bottom <= res.barTop), `${name}: the last photos are above the bar and tappable ${JSON.stringify(res)}`);
  ok(res.barH < 140, `${name}: the bar stays small (${res.barH} px)`);
  const last = await page.evaluate(() => window.__lastRow[window.__lastRow.length - 1]);
  await page.tap(`#grid .cell[data-id="${last}"]`);
  ok(/1 ausgewählt/.test(await page.textContent('#sel-count')), `${name}: tapping the last one selects it`);
  await page.screenshot({ path: `${out}/selbottom-${name.replace(' ', '-')}.png` });
  await page.close();
}
await browser.close();
