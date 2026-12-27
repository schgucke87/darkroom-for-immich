// Printing (dialog, pages, PDF, system dialog) and the direct download in the viewer (needs a fresh mock).
// Usage: node tests/print.mjs <outdir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const open = async (opt) => {
  const ctx = await browser.newContext({ acceptDownloads: true, ...opt }), page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) errs.push(m.text()); });
  await page.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  return page;
};
const pdfInfo = (buf) => { const t = buf.toString('latin1'); return { n: (t.match(/\/Type \/Page\b(?!s)/g) || []).length, box: t.match(/\/MediaBox \[([^\]]+)\]/)?.[1].trim().split(/\s+/).map(Number) }; };
const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;

// ---- layouts
const page = await open({ viewport: { width: 1400, height: 900 } });
await page.goto(base + '/');
await page.waitForSelector('.cell img');
const L = await page.evaluate(async () => {
  const { layoutOf } = await import('/static/js/print.js'), f = (o) => layoutOf({ paper: 'a4', land: false, layout: '1', margin: 5, ...o });
  return { one: f({}), six: f({ layout: '6', land: true }), s10: f({ layout: 's10x15' }), big: f({ layout: 's13x18', paper: '10x15' }), pass: f({ layout: 's35x45', paper: '10x15' }), exact: f({ layout: 's10x15', paper: '10x15' }) };
});
const inside = (l) => l.cells.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= l.paper[0] + 0.1 && y + h <= l.paper[1] + 0.1);
ok(L.one.cells.length === 1 && L.six.cells.length === 6 && Object.values(L).every(inside), 'cells inside the paper');
ok(L.s10.cells.length === 2 && L.s10.cells[0][2] * L.s10.cells[0][3] === 15000, `two 10x15 on A4 (${JSON.stringify(L.s10.cells)})`);
ok(!L.big.cells.length && L.exact.cells.length === 1 && L.pass.cells.length >= 4, `too large: none; passport photos on 10x15: ${L.pass.cells.length}`);

// ---- dialog from the selection
await page.click('#btn-select');
await page.click('.cell[title="PHONE_0003.jpg"]');
await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('#sel-print');
await page.waitForSelector('#pr-page');
const drawn = () => { const c = document.querySelector('#pr-page'), d = c.getContext('2d').getImageData(c.width / 2 - 20, c.height / 2 - 20, 40, 40).data; return new Set(d).size > 20; };
ok(await page.waitForFunction(drawn, null, { timeout: 15000 }).then(() => true, () => false), 'preview shows the photo');
ok(/2 Seiten/.test(await page.textContent('#pr-status')), 'two pages: ' + await page.textContent('#pr-status'));
await page.selectOption('#pr-caption', 'name');
await page.screenshot({ path: `${out}/print-dialog.png` });
await page.click('#pr-go');
await page.waitForFunction(() => window.__printed === 1, null, { timeout: 120000 });
const root = await page.evaluate(() => [...document.querySelectorAll('#print-root img')].map((i) => [i.naturalWidth, i.naturalHeight, i.src]));
ok(root.length === 2 && root.every((r) => r[0] === 2480 && r[1] === 3508), 'pages of 300 dpi in the print view ' + JSON.stringify(root.map((r) => r.slice(0, 2))));
ok(await page.isVisible('#pr-page') && !(await page.isVisible('#print-root')), 'the page on the screen stays as it is');
let sys = pdfInfo(await page.pdf({ preferCSSPageSize: true, printBackground: false }));
ok(sys.n === 2 && near(sys.box[2], 595) && near(sys.box[3], 842), 'system print: exactly 2 pages A4 ' + JSON.stringify(sys));
sys = pdfInfo(await page.pdf({ format: 'Letter' }));
ok(sys.n === 2, 'other paper in the system dialog: still 2 pages');
fs.writeFileSync(`${out}/print-page.jpg`, Buffer.from(await (await fetch(root[0][2])).arrayBuffer()));
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#pr-pdf')]);
const pdf = pdfInfo(fs.readFileSync(await dl.path()));
ok(/^Druck-.*\.pdf$/.test(dl.suggestedFilename()) && pdf.n === 2 && near(pdf.box[2], 595.3, 0.5) && near(pdf.box[3], 841.9, 0.5), 'PDF in the exact size ' + JSON.stringify(pdf));
fs.copyFileSync(await dl.path(), `${out}/print.pdf`);
// other settings: made anew
await page.selectOption('#pr-paper', '10x15'); await page.selectOption('#pr-layout', 's35x45'); await page.fill('#pr-copies', '2');
await page.screenshot({ path: `${out}/print-pass.png` });
await page.click('#pr-go');
await page.waitForFunction(() => window.__printed === 2, null, { timeout: 120000 });
sys = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
ok(sys.n === 1 && near(sys.box[2], 283.5) && near(sys.box[3], 425.2), 'passport photos: one page 10x15 ' + JSON.stringify(sys));
// borderless: another paper of nearly the same shape in the system's dialog gets no white strips
await page.selectOption('#pr-layout', '1'); await page.selectOption('#pr-margin', '0'); await page.selectOption('#pr-mode', '1'); await page.selectOption('#pr-caption', '');
ok(/Randlos/.test(await page.textContent('#pr-status')), 'borderless: the printer setting is mentioned');
const edges = async (w, h) => {
  await page.setViewportSize({ width: w, height: h }); await page.emulateMedia({ media: 'print' });
  const shot = (await page.screenshot()).toString('base64');
  await page.emulateMedia({ media: null }); await page.setViewportSize({ width: 1400, height: 900 });
  return page.evaluate(async (d) => {
    const i = new Image(); i.src = 'data:image/png;base64,' + d; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const white = (...r) => { const a = x.getImageData(...r).data; let n = 0; for (let k = 0; k < a.length; k += 4) if (a[k] > 250 && a[k + 1] > 250 && a[k + 2] > 250) n++; return n / (a.length / 4); };
    return Math.max(white(0, 0, 1, c.height), white(c.width - 1, 0, 1, c.height), white(0, 0, c.width, 1), white(0, c.height - 1, c.width, 1));
  }, shot);
};
for (const [p, w, h] of [['10x15', 378, 559], ['selphy', 378, 559], ['10x15', 378, 567]]) {
  await page.selectOption('#pr-paper', p);
  const n = await page.evaluate(() => window.__printed);
  await page.click('#pr-go');
  await page.waitForFunction((k) => window.__printed > k, n, { timeout: 120000 });
  const e = await edges(w, h);
  ok(e < 0.02, `borderless ${p} on ${w}x${h}: no white edge (${e})`);
}
sys = pdfInfo(await page.pdf({ width: '100mm', height: '148mm' }));
ok(sys.n === 4, 'borderless: as many pages as before ' + JSON.stringify(sys));
await page.selectOption('#pr-margin', '5'); await page.selectOption('#pr-mode', '0');
await page.selectOption('#pr-layout', 's13x18');
ok(await page.isDisabled('#pr-go') && /passt nicht/.test(await page.textContent('#pr-status')), 'photo larger than the paper: said, not printed');
await page.locator('.print-dialog .actions button', { hasText: 'Abbrechen' }).click();
const bad = await fetch(base + '/api/print', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['x'], paper: [210, 297], cells: [[0, 0, 900, 10]] }) });
ok(bad.status === 400, 'wrong layout refused');

// ---- editor: the photo as it is now
const ph = await byName('PHONE_0003.jpg');
await page.goto(`${base}/#/edit/${ph.id}`);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.id);
await page.evaluate(() => { window.__darkroom.recipe.saturation = -100; });
await page.keyboard.press('Control+p');
await page.waitForSelector('#pr-page');
const gray = (d) => { let s = 0; for (let i = 0; i < d.length; i += 4) s = Math.max(s, Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2])); return s; };
ok(gray(await page.evaluate(() => { const c = document.querySelector('#pr-page'); return Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data); })) < 12, 'preview shows the unsaved edit');
await page.selectOption('#pr-layout', '1');
const n0 = await page.evaluate(() => window.__printed);
await page.click('#pr-go');
await page.waitForFunction((n) => window.__printed > n, n0, { timeout: 120000 });
const px = await page.evaluate(async () => { const i = document.querySelector('#print-root img'), c = document.createElement('canvas'); c.width = c.height = 100; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 100, 100); return Array.from(x.getImageData(0, 0, 100, 100).data); });
ok(gray(px) < 12, 'printed with the unsaved edit');
await page.locator('.print-dialog .actions button', { hasText: 'Abbrechen' }).click();

// ---- viewer: direct download, original and version
const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const v = await post(`/api/export/${ph.id}`, { recipe: { exposure: 0.4 }, stack: true, mode: 'duplicate' });
const phone = await open({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
for (const [p, id, how] of [[page, ph.id, 'click'], [page, v.editId, 'key'], [phone, v.editId, 'click']]) {
  await p.goto(`${base}/#/view/${id}`);
  await p.waitForSelector('#v-btn-dl', { state: 'visible' });
  await p.waitForTimeout(500);
  const [d] = await Promise.all([p.waitForEvent('download'), how === 'key' ? p.keyboard.press('d') : p.click('#v-btn-dl')]);
  const got = fs.readFileSync(await d.path()), want = Buffer.from(await (await fetch(`${mock}/api/assets/${id}/original`, { headers: H })).arrayBuffer());
  const name = Object.values((await state()).assets).find((a) => a.id === id).originalFileName;
  ok(got.equals(want) && d.suggestedFilename() === name, `direct download, the file itself: ${d.suggestedFilename()} (${got.length} bytes)`);
}
// ---- phone
await phone.waitForTimeout(400);
const bar = await phone.evaluate(() => { const r = [...document.querySelectorAll('#topbar button')].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect()); return { right: Math.max(...r.map((x) => x.right)), left: Math.min(...r.map((x) => x.left)), over: r.some((a, i) => r.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)) }; });
ok(bar.left >= 0 && bar.right <= 360 && !bar.over, 'viewer buttons fit on a narrow phone ' + JSON.stringify(bar));
await phone.screenshot({ path: `${out}/viewer-phone.png` });
await phone.click('#v-btn-print');
await phone.waitForSelector('#pr-page');
await phone.waitForTimeout(700);
await phone.screenshot({ path: `${out}/print-phone.png` });
await phone.click('#pr-go');
await phone.waitForFunction(() => window.__printed === 1, null, { timeout: 60000 });
ok(await phone.evaluate(() => document.documentElement.scrollWidth <= 360), 'print from the phone');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
