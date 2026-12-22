// Security headers: every answer carries them (app, API, static files, refusals), and the app
// works under its Content-Security-Policy - no blocked script, style, image, connection or worker
// anywhere (library, viewer, editor, map, settings, video, compare, import, tools).
// Usage: node tests/csp.mjs <outdir>   (fresh mock, MOCK_VIDEOS=1 for the video part)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
// headers
for (const p of ['/', '/static/js/app.js', '/api/status', '/sw.js', '/static/icons/logo.svg', '/api/does-not-exist']) {
  const r = await fetch(base + p, { redirect: 'manual' });
  const h = (k) => r.headers.get(k) || '';
  ok(/frame-ancestors 'none'/.test(h('content-security-policy')) && /script-src 'self'(;|$)/.test(h('content-security-policy')) && h('x-frame-options') === 'DENY'
    && h('x-content-type-options') === 'nosniff' && h('referrer-policy') && h('permissions-policy'), `headers on ${p} (${r.status})`);
}
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [], violations = [];
const watch = async (page) => {
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) violations.push(m.text().slice(0, 200)); });
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`Refused to load ${e.blockedURI} (${e.violatedDirective}) - Content Security Policy`)));
};
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await watch(page);
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
// viewer, versions, info
const first = await page.$eval('#grid .cell', (c) => c.dataset.id);
await page.click(`#grid .cell[data-id="${first}"]`);
await page.waitForTimeout(1500);
await page.keyboard.press('i').catch(() => {});
await page.waitForTimeout(500);
// editor (WebGL, panels, location map, auto, masks)
await page.goto(`${base}/#/edit/${first}`);
await page.waitForFunction(() => window.__darkroom.px, null, { timeout: 60000 });
await page.waitForTimeout(1500);
await page.click('#ah-btn').catch(() => {});
await page.waitForTimeout(2500);
await page.screenshot({ path: `${out}/csp-editor.png` });
// settings (all groups open)
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await page.click('#btn-settings');
await page.$$eval('#modal details.set-group', (ds) => ds.forEach((d) => { d.open = true; }));
await page.waitForTimeout(1500);
await page.keyboard.press('Escape');
// compare, albums, tools, import
await page.waitForSelector('#modal.hidden', { state: 'attached' }).catch(() => {});
if (!(await page.$('#modal.hidden'))) await page.click('#modal .actions .primary').catch(() => {});
await page.click('#btn-select');
const ids = await page.evaluate(() => window.__darkroom.lib.items.filter((a) => !a.video).slice(0, 2).map((a) => a.id));
for (const i of ids) await page.click(`#grid .cell[data-id="${i}"]`);
await page.click('#sel-compare');
await page.waitForSelector('#compare .cmp-pane img');
await page.waitForTimeout(1000);
await page.keyboard.press('Escape');
await page.click('#btn-select').catch(() => {});
for (const h of ['#/albums', '#/tools', '#/tools/rotation', '#/tools/fakeraw']) { await page.goto(base + '/' + h); await page.waitForTimeout(1200); }
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await page.click('#btn-import').catch(() => {});
await page.waitForTimeout(800);
await page.keyboard.press('Escape');
// video, if there is one
const vid = await page.evaluate(() => window.__darkroom.lib.items.find((a) => a.video)?.id);
if (vid) { await page.goto(`${base}/#/view/${vid}`); await page.waitForTimeout(2500); await page.goto(`${base}/#/video/${vid}`); await page.waitForTimeout(2500); }
ok(!violations.length, `no Content-Security-Policy violation (${violations.length}${violations.length ? ': ' + [...new Set(violations)].slice(0, 4).join(' | ') : ''})`);
ok(!errs.length, 'no page errors ' + JSON.stringify(errs.slice(0, 3)));
await browser.close();
