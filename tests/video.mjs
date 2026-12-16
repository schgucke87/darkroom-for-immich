// Videos and live photos: library tiles, playing in the viewer, the live photo's motion,
// the simple video editor (trim, rotate, crop, colour, speed) and saving a version.
// Needs a fresh mock started with MOCK_VIDEOS=1.
// Usage: node tests/video.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const watch = (page) => { page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); }); };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const lib = (page, n) => page.waitForFunction((k) => document.body.dataset.view === 'library' && !window.__darkroom.lib.loading && document.querySelectorAll('#grid .cell').length === k, n);

// ---------------------------------------------------------------- desktop
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await ctx.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2, libAspect: false })); });
const page = await ctx.newPage();
watch(page);
page.on('dialog', (d) => d.accept());
await page.goto(base + '/');
await lib(page, 5);
const clip = page.locator('.cell[title="CLIP_0004.mp4"]');
const live = page.locator('.cell[title="LIVE_0005.jpg"]');
ok(await clip.locator('.media-badge').textContent() === '0:04', 'video tile: length badge');
ok((await live.locator('.media-badge').textContent()) === 'LIVE', 'live photo tile: LIVE badge');
ok(await page.locator('.cell[title="LIVE_0005.mov"]').count() === 0, 'the live photo\'s motion part is not a tile of its own');
await page.screenshot({ path: `${out}/video_library.png` });

// filter: only videos / only photos
await page.click('#btn-filter');
await page.selectOption('#filter-panel select >> nth=0', 'video');
await lib(page, 1);
ok(await page.locator('#grid .cell').getAttribute('title') === 'CLIP_0004.mp4', 'filter: only videos');
await page.selectOption('#filter-panel select >> nth=0', 'photo');
await lib(page, 4);
ok(true, 'filter: only photos');
await page.selectOption('#filter-panel select >> nth=0', '');
await lib(page, 5);
await page.click('#btn-filter');

// viewer: the video plays
await clip.click();
await page.waitForFunction(() => document.body.dataset.view === 'viewer' && !document.querySelector('#v-video').classList.contains('hidden'));
await page.waitForFunction(() => document.querySelector('#v-video').currentTime > 0.3, null, { timeout: 15000 });
ok(await page.isVisible('#v-vbar') && (await page.textContent('#v-time')).includes('/ 0:04'), 'viewer: video plays, controls with the length');
const vb = await page.locator('#v-video').boundingBox();
ok(Math.abs(vb.width / vb.height - 16 / 9) < 0.02, 'viewer: video in its aspect ratio');
const centred = (pg) => pg.evaluate(() => { const v = document.querySelector('#v-video').getBoundingClientRect(), i = document.querySelector('#v-img').getBoundingClientRect(), s = document.querySelector('#v-stage').getBoundingClientRect();
  const fs = parseFloat(document.querySelector('#v-stage').style.getPropertyValue('--fs-h')) || 0; // (the photo sits above the filmstrip)
  return Math.abs(v.left - i.left) < 2 && Math.abs(v.top - i.top) < 2 && Math.abs(v.width - i.width) < 2 && Math.abs((v.left + v.right) / 2 - (s.left + s.right) / 2) < 2 && Math.abs((v.top + v.bottom) / 2 - (s.top + s.bottom - fs) / 2) < 2; });
ok(await centred(page), 'viewer: video centred, over the still');
await page.screenshot({ path: `${out}/video_viewer.png` });
await page.click('#v-play');
ok(await page.evaluate(() => document.querySelector('#v-video').paused), 'pause button');
await page.locator('#v-seek').evaluate((i) => { i.value = '750'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); });
await page.waitForTimeout(300);
ok(await page.evaluate(() => Math.abs(document.querySelector('#v-video').currentTime - 3) < 0.3), 'seek bar');
await page.click('#v-mute');
ok(await page.evaluate(() => document.querySelector('#v-video').muted && JSON.parse(localStorage.getItem('darkroom-settings')).videoMuted), 'sound off is remembered');
await page.click('#v-mute');
await page.keyboard.press(' ');
await page.waitForTimeout(200);
ok(await page.evaluate(() => !document.querySelector('#v-video').paused), 'space: play');
// next item: the live photo (newest first) -> no video bar, LIVE button
await page.keyboard.press('ArrowLeft');
await page.waitForFunction(() => document.querySelector('#v-img').dataset.id === location.hash.split('/')[2] && location.hash.includes('/view/'));
await page.waitForFunction(() => window.__darkroom.vAsset?.live);
ok(await page.evaluate(() => document.querySelector('#v-video').classList.contains('hidden') && document.querySelector('#v-video').paused), 'leaving the video stops it');
ok(await page.isVisible('#v-live') && await page.isHidden('#v-vbar'), 'live photo: LIVE button, no video bar');
await page.click('#v-live');
await page.waitForFunction(() => document.querySelector('#v-stage').classList.contains('live-playing') && document.querySelector('#v-video').currentTime > 0.2, null, { timeout: 15000 });
ok(await page.evaluate(() => document.querySelector('#v-video').src.includes('/api/video/')), 'live photo: the motion plays');
await page.screenshot({ path: `${out}/video_live.png` });
await page.waitForFunction(() => !document.querySelector('#v-stage').classList.contains('live-playing'), null, { timeout: 10000 });
ok(true, 'live photo: back to the still at the end');
// a live photo is a photo: "Bearbeiten" opens the photo editor
await page.click('#btn-view-edit');
await page.waitForFunction(() => document.body.dataset.view === 'develop');
ok(true, 'live photo: photo editor');
await page.goBack();
await page.waitForFunction(() => document.body.dataset.view === 'viewer');

// ---------------------------------------------------------------- video editor
await page.keyboard.press('ArrowRight');
await page.waitForFunction(() => window.__darkroom.vAsset?.video && location.hash.includes('/view/'));
const vid = await page.evaluate(() => window.__darkroom.vid);
await page.click('#btn-view-edit');
await page.waitForFunction((id) => location.hash === `#/video/${id}` && document.body.dataset.view === 'vedit', vid);
await page.waitForFunction(() => document.querySelector('#ve-video').readyState >= 1 && document.querySelectorAll('#ve-panel .ve-sec').length >= 5);
ok(await page.isVisible('#ve-save') && await page.isHidden('#m-nav'), 'video editor with "Speichern"');
const fr0 = await page.locator('#ve-frame').boundingBox();
ok(Math.abs(fr0.width / fr0.height - 16 / 9) < 0.02, 'preview frame 16:9');
// rotate + crop
await page.click('#ve-panel button:text("⟳ 90°")');
let fr = await page.locator('#ve-frame').boundingBox();
ok(Math.abs(fr.width / fr.height - 9 / 16) < 0.02, 'rotated: portrait frame');
await page.click('#ve-panel button:text-is("1:1")');
fr = await page.locator('#ve-frame').boundingBox();
ok(Math.abs(fr.width / fr.height - 1) < 0.02, 'crop 1:1');
// colour -> SVG filter
await page.locator('.ve-slider', { hasText: 'Sättigung' }).locator('input').evaluate((i) => { i.value = '-100'; i.dispatchEvent(new Event('input', { bubbles: true })); });
ok(await page.evaluate(() => document.querySelector('#ve-video').style.filter.includes('ve-filter')), 'colour: preview filter on');
ok(await page.evaluate(() => { const v = document.querySelector('#ve-matrix').getAttribute('values').split(' ').map(Number); return Math.abs(v[0] - 0.2126) < 1e-3 && Math.abs(v[1] - 0.7152) < 1e-3; }), 'saturation -100: grey matrix');
// trim with the handles: drag the start to ~25 %, the end to ~75 %
const tb = await page.locator('#ve-track').boundingBox();
await page.mouse.move(tb.x + 1, tb.y + tb.height / 2); await page.mouse.down(); await page.mouse.move(tb.x + tb.width * 0.25, tb.y + tb.height / 2, { steps: 4 }); await page.mouse.up();
await page.mouse.move(tb.x + tb.width - 1, tb.y + tb.height / 2); await page.mouse.down(); await page.mouse.move(tb.x + tb.width * 0.75, tb.y + tb.height / 2, { steps: 4 }); await page.mouse.up();
const cut = await page.evaluate(() => [...document.querySelectorAll('#ve-panel input[type=number]')].map((i) => +i.value));
ok(Math.abs(cut[0] - 1) < 0.15 && Math.abs(cut[1] - 3) < 0.15, 'trim handles: ' + JSON.stringify(cut));
await page.click('#ve-panel button:text-is("2×")');
ok((await page.textContent('#ve-len')).includes('1,0 s'), 'length after speed 2×: ' + await page.textContent('#ve-len'));
ok(await page.isEnabled('#ve-reset'), 'changes: Verwerfen active');
await page.screenshot({ path: `${out}/video_editor.png` });
await page.click('#ve-save');
await page.waitForFunction(() => !document.querySelector('#ve-save').classList.contains('busy') && /gespeichert|fehlgeschlagen/.test(document.querySelector('.toast')?.textContent || ''), null, { timeout: 120000 });
const toastText = await page.textContent('.toast');
ok(/Version 1 gespeichert/.test(toastText), 'saved: ' + toastText.slice(0, 80));
let st = await state();
const edit = Object.values(st.assets).find((a) => a.originalFileName === 'CLIP_0004_edit.mp4');
ok(edit && edit.type === 'VIDEO', 'new video in Immich');
const stack = Object.values(st.stacks).find((s) => s.assets.includes(vid) && s.assets.length > 1);
ok(stack && stack.primaryAssetId === edit.id, 'stacked on the original');
ok(!st.assets[vid].isTrashed, 'original untouched');
// the file: square, ~1 s, from 1 s
const bytes = Buffer.from(await (await fetch(`${mock}/api/assets/${edit.id}/original`, { headers: { 'x-api-key': 'test-key' } })).arrayBuffer());
const fs = await import('node:fs'); const cp = await import('node:child_process');
fs.writeFileSync(`${out}/video_out.mp4`, bytes);
const pr = JSON.parse(cp.execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', `${out}/video_out.mp4`]).toString());
const vs = pr.streams.find((x) => x.codec_type === 'video');
ok(vs.width === vs.height && vs.width >= 350, `file: square ${vs.width}×${vs.height}`);
ok(Math.abs(+pr.format.duration - 1) < 0.2, 'file: length ~1 s (' + pr.format.duration + ')');
ok(await page.locator('#ve-panel li', { hasText: 'Version 1' }).count() === 1 && await page.isDisabled('#ve-reset'), 'versions list, nothing left to save');
// opening the version opens the original with that version
await page.evaluate((id) => { location.hash = `#/video/${id}`; }, edit.id);
await page.waitForFunction((id) => location.hash === `#/video/${id}` && document.querySelector('#ve-panel li.current')?.textContent.includes('Version 1'), vid);
ok(true, 'a saved version opens its original');
// quick trim only (no re-encode), as a new version
await page.click('#ve-panel li:has-text("Neue Version vom Original")');
await page.locator('#ve-panel input[type=number] >> nth=0').fill('0.5');
await page.locator('#ve-panel input[type=number] >> nth=0').press('Enter');
ok((await page.textContent('#ve-hint')).includes('ohne Neuberechnung'), 'only trimmed: quick');
await page.click('#ve-save');
await page.waitForFunction(() => /Version 2 gespeichert|fehlgeschlagen/.test(document.querySelector('.toast')?.textContent || ''), null, { timeout: 60000 });
ok((await page.textContent('.toast')).includes('Version 2'), 'quick trim saved as version 2');
st = await state();
ok(Object.values(st.assets).filter((a) => a.originalFileName.startsWith('CLIP_0004_edit') && !a.isTrashed).length === 2, 'two versions');
// back arrow -> viewer
await page.click('#m-back');
await page.waitForFunction(() => document.body.dataset.view === 'viewer');
ok(true, 'back arrow: viewer');
await ctx.close();

// ---------------------------------------------------------------- phone
{
  const c2 = await browser.newContext({ ...devices['Pixel 7'] });
  await c2.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2 })); });
  const p = await c2.newPage();
  watch(p);
  await p.goto(base + '/');
  await lib(p, 5);
  await p.tap('.cell[title^="CLIP_0004"]'); // the stack now shows the saved version
  await p.waitForFunction(() => document.body.dataset.view === 'viewer' && document.querySelector('#v-video').readyState >= 1);
  await p.waitForTimeout(500);
  ok(await p.isVisible('#v-vbar') && await p.isVisible('#m-nav'), 'phone: video bar and the bottom navigation');
  const bar = await p.locator('#v-vbar').boundingBox(), nav = await p.locator('#m-nav').boundingBox();
  ok(bar.y + bar.height <= nav.y, 'phone: video bar above the navigation');
  ok(await centred(p), 'phone: video centred');
  await p.screenshot({ path: `${out}/video_viewer_phone.png` });
  // tap on the video: pause
  const playing = await p.evaluate(() => !document.querySelector('#v-video').paused);
  await p.tap('#v-stage', { position: { x: 200, y: 200 } });
  await p.waitForTimeout(200);
  ok(await p.evaluate((was) => document.querySelector('#v-video').paused === was, playing), 'phone: tap toggles play/pause');
  await p.tap('#btn-view-edit');
  await p.waitForFunction(() => document.body.dataset.view === 'vedit' && document.querySelectorAll('#ve-panel .ve-sec').length >= 5);
  await p.waitForTimeout(400);
  const top = await p.$$eval('#topbar > *, #ve-tools > *', (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().right));
  ok(Math.max(...top) <= 413, 'phone: top bar fits');
  await p.screenshot({ path: `${out}/video_editor_phone.png` });
  // live photo: hold to play
  await p.goBack(); await p.waitForFunction(() => document.body.dataset.view === 'viewer');
  await p.goBack(); await lib(p, 5);
  await p.tap('.cell[title="LIVE_0005.jpg"]');
  await p.waitForFunction(() => document.body.dataset.view === 'viewer' && window.__darkroom.vAsset?.live && !document.querySelector('#v-img').classList.contains('loading'));
  const cdp = await c2.newCDPSession(p);
  const sb = await p.locator('#v-stage').boundingBox();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sb.x + sb.width / 2, y: sb.y + sb.height / 2, id: 1 }] });
  await p.waitForFunction(() => document.querySelector('#v-stage').classList.contains('live-playing'), null, { timeout: 5000 });
  ok(true, 'phone: holding a live photo plays it');
  ok(await centred(p), 'phone: live motion over the still');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(200);
  ok(await p.evaluate(() => !document.querySelector('#v-stage').classList.contains('live-playing')), 'phone: letting go stops it');
  await c2.close();
}

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
