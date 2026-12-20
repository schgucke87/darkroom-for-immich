// Swiping quickly through photos in the editor (phone) while they load slowly: never the photo
// before coming back, never an empty stage, no "RAW wird entwickelt" left from the last photo.
// Usage: node tests/fastswipe.mjs <outdir>   (mock with MOCK_BULK=40 MOCK_BULK_RAWS=40: RAW photos)
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const cdp = await ctx.newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.evaluate(() => { location.hash = `#/edit/${window.__darkroom.lib.items[3].id}`; });
await page.waitForFunction(() => window.__darkroom.px && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 60000 });
await page.waitForTimeout(1500);
// from now on the RAW development is slow (a busy server): each photo is editable at once on
// Immich's preview ("RAW wird entwickelt…"), the real one comes later - swiping meanwhile
await page.route(/\/api\/proxy\//, async (route) => { await new Promise((r) => setTimeout(r, 1800)); route.continue(); });
// what the stage shows, every 40 ms
await page.evaluate(() => {
  const S = window.__darkroom, vis = (el) => el && !el.classList.contains('hidden') && getComputedStyle(el).visibility !== 'hidden';
  window.__log = [];
  window.__t = setInterval(() => {
    const cv = document.querySelector('#canvas'), pk = document.querySelector('#peek'), pc = document.querySelector('#peek-cur');
    window.__log.push({ t: performance.now(), id: S.id, canvas: cv.style.visibility !== 'hidden', moving: !!cv.style.transform, pxId: S.pxId,
      cur: vis(pc) ? pc.dataset.id : null, nb: vis(pk) ? pk.dataset.id : null, quick: vis(document.querySelector('#quick-badge')), swiping: S.swiping || false });
  }, 40);
});
const box = await page.locator('#stage').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
const swipe = async (dir) => { // dir 1: to the next photo (finger to the left)
  await touch('touchStart', [[cx + dir * 120, cy]]);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', [[cx + dir * 120 - dir * i * 45, cy]]); await page.waitForTimeout(12); }
  await touch('touchEnd', []);
};
const ids = await page.evaluate(() => window.__darkroom.lib.items.map((a) => a.id));
const start = await page.evaluate(() => window.__darkroom.id);
const i0 = ids.indexOf(start);
// three quick swipes to the left neighbour (earlier photo), then one half swipe that snaps back
for (let k = 0; k < 3; k++) {
  await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.pxId === window.__darkroom.id, null, { timeout: 30000 });
  await page.waitForTimeout(150);
  await swipe(-1);
  await page.waitForTimeout(260);
}
await touch('touchStart', [[cx - 100, cy]]);
for (let i = 1; i <= 3; i++) { await touch('touchMove', [[cx - 100 + i * 20, cy]]); await page.waitForTimeout(30); }
await page.waitForTimeout(200);
await touch('touchEnd', []);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.pxId === window.__darkroom.id && document.querySelector('#stage-msg').classList.contains('hidden')
  && document.querySelector('#canvas').style.visibility !== 'hidden', null, { timeout: 60000 });
await page.waitForTimeout(600);
const log = await page.evaluate(() => { clearInterval(window.__t); return window.__log; });
const want = ids[i0 - 3];
const now = await page.evaluate(() => window.__darkroom.id);
ok(now === want, `three photos further (at ${ids.indexOf(now)}, from ${i0})`);
console.log('   ids seen', [...new Set(log.map((s) => ids.indexOf(s.id)))].join(' '), 'quick at end', JSON.stringify(log.slice(-2)));
// the canvas only ever shows the photo that is open (still, not moving with a finger)
const stale = log.filter((s) => s.canvas && !s.moving && s.pxId && s.pxId !== s.id);
ok(!stale.length, `never the photo before shown again (${stale.length} of ${log.length} samples${stale[0] ? ': ' + JSON.stringify(stale[0]) : ''})`);
const empty = log.filter((s) => !s.canvas && !s.cur && !s.nb);
ok(!empty.length, `never an empty stage (${empty.length}${empty[0] ? ': ' + JSON.stringify(empty[0]) : ''})`);
const wrongCur = log.filter((s) => !s.canvas && s.cur && s.cur !== s.id && !s.nb);
ok(!wrongCur.length, `while loading: the preview of the photo being opened (${wrongCur.length})`);
ok(log.some((s) => s.quick), 'the photos were opened on the preview first (RAW development pending while swiping)');
const done = await page.waitForFunction(() => document.querySelector('#quick-badge').classList.contains('hidden'), null, { timeout: 30000 }).then(() => true, () => false);
ok(done, '"RAW wird entwickelt" goes once the last photo is developed');


// a swipe long after the one before: the earlier swipe's safety net (15 s) must not uncover the
// stage while this photo loads (it showed the photo before for a moment)
await page.unroute(/\/api\/proxy\//);
await page.route(/\/api\/(proxy|asset)\//, async (route) => { await new Promise((r) => setTimeout(r, 2500)); route.continue(); });
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.pxId === window.__darkroom.id, null, { timeout: 30000 });
await swipe(1);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.pxId === window.__darkroom.id && document.querySelector('#canvas').style.visibility !== 'hidden', null, { timeout: 30000 });
const tFirst = Date.now();
await page.waitForTimeout(14600 - 3000);
await page.evaluate(() => { window.__log = []; window.__t = setInterval(() => { const S = window.__darkroom, cv = document.querySelector('#canvas');
  window.__log.push({ id: S.id, canvas: cv.style.visibility !== 'hidden', moving: !!cv.style.transform, pxId: S.pxId }); }, 30); });
while (Date.now() - tFirst < 14600 - 2600) await page.waitForTimeout(50);
await swipe(1); // its photo loads slowly: still loading when the first swipe's 15 s are over
await page.waitForTimeout(5000);
const log2 = await page.evaluate(() => { clearInterval(window.__t); return window.__log; });
const stale2 = log2.filter((s) => s.canvas && !s.moving && s.pxId && s.pxId !== s.id);
ok(!stale2.length, `a swipe 15 s later: the photo before not uncovered while loading (${stale2.length} of ${log2.length})`);
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
