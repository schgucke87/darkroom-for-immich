// Background tasks in the top bar: denoise running in the background (indicator, list with
// progress, done message, open the result), an export (download from the list), a scan
// (to its tool), saving at the same time, hiding finished ones. Needs a fresh mock and the
// app started with DENOISE_MODEL (as for tests/denoise.mjs).
// Usage: node tests/tasks.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const badge = () => page.$eval('#jobs', (e) => ({ hidden: e.classList.contains('hidden'), idle: e.classList.contains('idle'), text: e.textContent.trim() }));

await page.goto(base + '/');
await page.waitForSelector('.cell img');
ok((await badge()).hidden, 'nothing running: no indicator');
const t0 = await (await fetch(base + '/api/tasks')).json();
ok(Array.isArray(t0.tasks) && !t0.tasks.length, 'no tasks at the start');

// ---- denoise, the dialog closed: goes on in the background
await page.click('#btn-select');
await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('#sel-denoise');
await page.waitForSelector('.merge-dialog input[type=range]');
await page.click('.merge-dialog .actions .primary');
await page.waitForFunction(() => /Im Hintergrund/.test(document.querySelector('.merge-dialog .actions')?.textContent || ''));
await page.click('.merge-dialog .actions button:has-text("Im Hintergrund weiter")');
await page.waitForFunction(() => { const e = document.querySelector('#jobs'); return !e.classList.contains('hidden') && /Entrauschen/.test(e.textContent); }, null, { timeout: 15000 });
ok(true, 'indicator: ' + (await badge()).text);
await page.click('#jobs');
await page.waitForSelector('#jobs-pop:not(.hidden) .jp-task');
const row = await page.$eval('#jobs-pop .jp-task', (r) => ({ cls: r.className, name: r.querySelector('.jp-name').textContent, bar: !!r.querySelector('.jp-bar') }));
ok(/Entrauschen/.test(row.name) && (row.cls.includes('run') ? row.bar : true), 'in the list: ' + row.name);
if (row.cls.includes('run')) {
  const tb = await page.$eval('.cell[title="IMG_0001.CR2"]', (c) => c.querySelector('.task-badge')?.textContent || '');
  ok(/Entrauschen/.test(tb), 'badge on the photo being denoised: ' + tb);
}
await page.screenshot({ path: `${out}/tasks_running.png` });
// done: a message, the row stays with "Öffnen"
await page.waitForFunction(() => /Entrauschen: fertig/.test(document.querySelector('#toast').textContent), null, { timeout: 300000 });
ok(true, 'message when done: ' + (await page.textContent('#toast')));
await page.waitForSelector('#jobs-pop .jp-task.ok button:has-text("Öffnen")');
let b = await badge();
ok(!b.hidden && b.idle && b.text.includes('✓'), 'indicator stays quietly: ' + b.text);
await page.screenshot({ path: `${out}/tasks_done.png` });
const nr = await byName('IMG_0001-Enhanced-NR.dng');
await page.click('#jobs-pop .jp-task.ok button:has-text("Öffnen")');
await page.waitForFunction((id) => location.hash === `#/edit/${id}`, nr.id);
ok(true, 'Öffnen: the denoised DNG in develop');
await page.goto(base + '/#/');
await page.waitForSelector('.cell img');
await page.waitForFunction(() => !document.querySelector('#jobs').classList.contains('hidden'));
ok(true, 'finished task still listed after a reload');

// ---- an export and a scan started elsewhere (e.g. on the phone) appear too
const ids = Object.values((await state()).assets).filter((a) => a.type === 'IMAGE' && /\.jpe?g$/i.test(a.originalFileName)).slice(0, 2).map((a) => a.id);
const dl = await (await fetch(base + '/api/download', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids, format: 'jpeg', quality: 80 }) })).json();
await fetch(base + '/api/fakeraw/scan', { method: 'POST' });
await page.evaluate(() => window.__darkroomTasks.refresh());
await page.click('#jobs');
await page.waitForSelector(`#jobs-pop .jp-task[data-key="dl-${dl.id}"]`);
await page.waitForSelector(`#jobs-pop .jp-task[data-key="dl-${dl.id}"] a:has-text("Herunterladen")`, { timeout: 120000 });
const href = await page.getAttribute(`#jobs-pop .jp-task[data-key="dl-${dl.id}"] a`, 'href');
const f = await fetch(base + href);
ok(f.ok && (await f.arrayBuffer()).byteLength > 1000, 'export: download from the list');
await page.waitForSelector('#jobs-pop .jp-task[data-key="fake-scan"]', { timeout: 60000 });
ok(true, 'RAW scan listed: ' + await page.textContent('#jobs-pop .jp-task[data-key="fake-scan"] .jp-st'));
await page.waitForSelector('#jobs-pop .jp-task[data-key="fake-scan"].ok', { timeout: 120000 });
await page.click('#jobs-pop .jp-task[data-key="fake-scan"] button:has-text("Anzeigen")');
await page.waitForFunction(() => location.hash === '#/tools/fakeraw');
ok(await page.$eval('#jobs-pop', (x) => x.classList.contains('hidden')), 'Anzeigen: to the tool, list closed');

// ---- saving and another task at the same time: "2 Aufgaben"
await page.goto(base + '/#/');
await page.waitForSelector('.cell img');
await page.evaluate(async (id) => {
  window.__darkroomJobs.state = { queue: [], running: id, done: 0, failed: [], saved: [], pending: 1, seq: -5, names: {} };
  window.__darkroomTasks.set([{ key: 'x', kind: 'denoise', label: 'Entrauschen', state: 'running', progress: 0.4, text: 'Rechnet' }]);
}, ids[0]);
b = await badge();
ok(b.text === '2 Aufgaben' && !b.idle, 'saving + denoise: ' + b.text);
await page.click('#jobs');
const secs = await page.$$eval('#jobs-pop .jp-sec', (l) => l.map((x) => x.textContent));
ok(secs.includes('Speichern in Immich') && await page.$('#jobs-pop .jp-task .jp-bar i[style*="40%"]'), 'list: the task with its progress, then saving');
await page.evaluate(() => { window.__darkroomJobs.state = null; window.__darkroomTasks.set([{ key: 'x', kind: 'auto', label: 'Auto verbessern', state: 'running', progress: 0.1234, photos: 200, text: '' }]); });
ok(/12,3 %/.test((await badge()).text), 'many photos: one decimal, ' + (await badge()).text);
await page.click('body', { position: { x: 300, y: 600 } });
await page.evaluate(() => { window.__darkroomJobs.state = null; window.__darkroomTasks.refresh(); });

// ---- hide the finished ones
await page.waitForFunction(() => window.__darkroomTasks.list.length && window.__darkroomTasks.list.every((t) => t.state !== 'running'));
await page.click('#jobs');
await page.click('#jp-clear');
await page.waitForFunction(() => document.querySelector('#jobs').classList.contains('hidden'));
ok(!(await (await fetch(base + '/api/tasks')).json()).tasks.length, 'Fertige ausblenden: list empty, indicator gone');

// phone: the indicator shows the percentage only
const ph = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
ph.on('pageerror', (e) => errs.push(e.message));
await ph.goto(base + '/');
await ph.waitForSelector('.cell img');
await ph.evaluate(() => window.__darkroomTasks.set([{ key: 'y', kind: 'denoise', label: 'Entrauschen', state: 'running', progress: 0.25, text: '' }]));
ok((await ph.textContent('#jobs')).trim() === '25 %', 'phone: short indicator');
// ---- time left (the server knows now how long a photo takes: the next one shows the time left from the start)
{
  await page.goto(base + '/#/');
  await page.waitForSelector('.cell img');
  if (await page.$('#jobs-pop.hidden')) await page.click('#jobs');
  const j = await (await fetch(base + '/api/denoise', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [(await byName('DSC_0002.NEF')).id], options: { stack: false } }) })).json();
  let eta = null, shown = '';
  for (const t = Date.now(); Date.now() - t < 120000;) {
    const x = (await (await fetch(base + '/api/tasks')).json()).tasks.find((k) => k.key === `merge-${j.id}`);
    if (x && x.state !== 'running') break;
    eta ??= x?.eta ?? null;
    await page.evaluate(() => window.__darkroomTasks.refresh());
    await page.waitForTimeout(60);
    if (!shown && await page.$('.jp-task.run .jp-eta')) await page.screenshot({ path: `${out}/tasks_eta.png` });
    shown ||= await page.evaluate(() => document.querySelector('.jp-task.run .jp-eta')?.textContent || '');
  }
  await page.waitForFunction(() => document.querySelector('#jobs').classList.contains('idle'), null, { timeout: 30000 });
  ok(eta != null && eta >= 0, 'second denoise: time left ' + eta + ' s');
  ok(/noch|gleich/.test(shown), 'in the list: ' + shown);
}
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
