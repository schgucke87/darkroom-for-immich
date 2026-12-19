// The dot at the top shows what Immich works on (thumbnails, machine learning, faces …): a
// pulsing count, a click lists the queues; Immich 2.4+ (/queues), older (/jobs), no admin key.
// Usage: node tests/immichqueues.mjs <outdir>   (fresh mock)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const browser = await chromium.launch();
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const setQ = (b) => fetch(mock + '/mock/queues', { method: 'PUT', headers: H, body: JSON.stringify(b) });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async () => (await fetch(base + '/api/immich-queues')).json();

// server side
await setQ({ mode: 'new', counts: {} });
let r = await api();
ok(r.available && !r.busy && r.queues.length === 0, 'idle: nothing to do');
await setQ({ counts: { thumbnailGeneration: { active: 2, waiting: 1200 }, smartSearch: { active: 1, waiting: 30 }, backgroundTask: { active: 1 } } });
await pause(4200);
r = await api();
ok(r.busy && r.pending === 1233 && r.queues.map((q) => q.label).join() === 'Miniaturen,Smart Search (KI)', 'busy (Immich 2.4+): ' + JSON.stringify(r.queues.map((q) => [q.label, q.active, q.waiting])));
await setQ({ mode: 'legacy' });
await pause(4200);
r = await api();
ok(r.available && r.pending === 1233, 'older Immich (/jobs): the same');
await setQ({ mode: 'forbidden' });
await pause(4200);
r = await api();
ok(!r.available && /Admin/.test(r.reason), 'no admin key: why - ' + r.reason);

// the dot
for (const [name, vp, mobile] of [['desktop', { width: 1400, height: 900 }, false], ['phone', { width: 412, height: 915 }, true]]) {
  await setQ({ mode: 'new', counts: { thumbnailGeneration: { active: 2, waiting: 1200 }, smartSearch: { active: 1, waiting: 30 } } });
  await pause(4200);
  const page = await browser.newPage({ viewport: vp, isMobile: mobile, hasTouch: mobile });
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(base + '/');
  await page.waitForSelector('#conn.busy', { timeout: 15000 });
  ok((await page.textContent('#conn')) === '1.233', `${name}: count on the dot (${await page.textContent('#conn')})`);
  ok(/Miniaturen: 1\.202/.test(await page.getAttribute('#conn', 'title')), `${name}: tooltip ` + (await page.getAttribute('#conn', 'title')).replace(/\n/g, ' | '));
  const bx = await page.$eval('#conn', (c) => { const r = c.getBoundingClientRect(); return { r: r.right, w: r.width, vw: innerWidth }; });
  ok(bx.r <= bx.vw && bx.w > 20, `${name}: visible in the bar (${JSON.stringify(bx)})`);
  await page.click('#conn');
  await page.waitForSelector('#imq-pop:not(.hidden) .imq-row');
  const rows = await page.$$eval('#imq-pop .imq-row', (rs) => rs.map((x) => x.textContent));
  ok(rows.length === 2 && /Miniaturen.*2 in Arbeit · 1\.200 warten/.test(rows[0]), `${name}: list ` + rows.join(' | '));
  await page.screenshot({ path: `${out}/immichqueues-${name}.png` });
  await page.mouse.click(vp.width / 2, vp.height - 40);
  ok(await page.$eval('#imq-pop', (p) => p.classList.contains('hidden')), `${name}: closes on a tap outside`);
  // done: back to the green dot
  await setQ({ counts: {} });
  await pause(4200);
  await page.evaluate(() => window.__darkroomImq.refresh());
  await page.waitForSelector('#conn.ok:not(.busy)', { timeout: 10000 });
  ok((await page.textContent('#conn')) === '', `${name}: idle again, just the dot`);
  await page.close();
}
// no admin key: the dot stays green, the list says why
await setQ({ mode: 'forbidden' });
await pause(4200);
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto(base + '/');
await page.waitForSelector('#conn.ok');
await page.waitForTimeout(1000);
ok(!(await page.$('#conn.busy')), 'no admin key: plain green dot');
await page.click('#conn');
await page.waitForSelector('#imq-reason');
ok(/queue\.read/.test(await page.textContent('#imq-reason')), 'explains the key: ' + (await page.textContent('#imq-reason')).slice(0, 80));
await setQ({ mode: 'new', counts: {} });
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
