// "Auto verbessern" for many photos (selection), as drafts and saved; full-size
// developments one at a time on the server (needs a fresh mock).
// Usage: node tests/batchauto.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const versionsOf = (st, id) => st.meta[`${id}:darkroom`]?.versions || [];
const asset = async (id) => (await fetch(`${base}/api/asset/${id}`)).json();

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const cells = await page.$$eval('.cell', (cs) => cs.map((c) => ({ id: c.dataset.id, name: c.title })));
const pick = cells.filter((c) => /\.(CR2|NEF|jpg)$/i.test(c.name)).slice(0, 3);
ok(pick.length === 3 && pick.some((c) => /CR2|NEF/.test(c.name)), `three photos incl. RAW: ${pick.map((c) => c.name).join(', ')}`);

let key = null;
const select = async (list) => {
  await page.waitForSelector('#btn-select', { state: 'visible' });
  await page.click('#btn-select');
  for (const c of list) await page.click(`.cell[data-id="${c.id}"]`);
  await page.click('#sel-auto');
  await page.waitForSelector('#bauto-profile');
};
// 1. as drafts
await select(pick);
ok(await page.$eval('#bauto-draft', (x) => x.checked), 'default: draft (auto-save is off)');
await page.selectOption('#bauto-profile', { label: 'Natürlich' });
await page.click('#bauto-go');
// in the background: the library stays, the task list shows it, the photo being worked on has a badge
await page.waitForFunction(() => (window.__darkroomTasks.list || []).some((t) => t.kind === 'auto' && t.state === 'running'));
key = await page.evaluate(() => window.__darkroomTasks.list.find((t) => t.kind === 'auto' && t.state === 'running').key);
ok(['', '#/'].includes(await page.evaluate(() => location.hash)) && await page.isVisible('#library'), 'stays in the library (no editor)');
await page.waitForSelector('#jobs:not(.hidden)');
ok(/Auto verbessern|Aufgaben/.test(await page.textContent('#jobs')), 'indicator in the top bar: ' + (await page.textContent('#jobs')).trim());
await page.waitForSelector('.cell .task-badge:not(.wait)', { timeout: 60000 });
const badges = await page.$$eval('.cell .task-badge', (bs) => bs.map((b) => b.closest('.cell').dataset.id + ':' + b.textContent));
ok(badges.some((b) => /Auto …/.test(b)) && pick.some((c) => badges.some((b) => b.startsWith(c.id))), 'badge on the photo being worked on: ' + badges.join(', '));
await page.click('#jobs');
await page.waitForSelector(`#jobs-pop:not(.hidden) .jp-row[data-key="${key}"]`);
ok(/von 3/.test(await page.textContent(`.jp-row[data-key="${key}"]`)), 'task row: ' + (await page.textContent(`.jp-row[data-key="${key}"] .jp-st`)));
await page.screenshot({ path: `${out}/batchauto.png` });
await page.keyboard.press('Escape'); await page.mouse.click(300, 600);
await page.waitForFunction(() => /Auto verbessern: fertig/.test(document.querySelector('#toast').textContent), null, { timeout: 300000 });
ok(/3 Fotos als Entwurf/.test(await page.textContent('#toast')), `done: ${await page.textContent('#toast')}`);
ok(['', '#/'].includes(await page.evaluate(() => location.hash)), 'still in the library');
await page.waitForTimeout(300);
ok(!(await page.$('.cell .task-badge')), 'no badges left');
const marked = await page.$$eval('.cell .tag.draft', (x) => x.map((t) => t.closest('.cell').dataset.id));
ok(pick.every((c) => marked.includes(c.id)), `drafts marked in the library (${marked.length})`);
ok(/3 Entwürfe/.test(await page.textContent('#btn-drafts-save')), 'drafts button: ' + (await page.textContent('#btn-drafts-save')));
ok(await page.evaluate((k) => window.__darkroomTasks.list.some((t) => t.key === k && t.state === 'done'), key), 'task list: done');
let auto = 0;
for (const c of pick) {
  const a = await asset(c.id);
  const r = a.draft || {};
  console.log('  ', c.name, JSON.stringify({ e: r.exposure, c: r.contrast, v: r.vibrance, s: r.saturation, sh: r.shadows }));
  if (r.exposure !== undefined && (r.exposure !== 0 || r.vibrance > 0 || r.contrast !== 0)) auto++;
}
ok(auto === 3, `all three have an automatic draft (${auto})`);
let st = await state();
ok(pick.every((c) => !versionsOf(st, c.id).length), 'drafts only: nothing saved to Immich');

// 2. saved, cancel: the photos already started (several at a time, AUTO_WORKERS) are finished, the rest stays
// (photo by photo; in steps: tests/autosteps.mjs)
await fetch(`${base}/api/server/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ auto: { steps: false, block: 25 } }) });
await select(pick);
await page.check('#bauto-save');
await page.click('#bauto-go');
await page.waitForFunction(() => (window.__darkroomTasks.list || []).some((t) => t.kind === 'auto' && t.state === 'running' && t.assets?.length));
key = await page.evaluate(() => window.__darkroomTasks.list.find((t) => t.kind === 'auto' && t.state === 'running').key);
await page.click('#jobs');
await page.click(`.jp-row[data-key="${key}"] .jp-cancel`);
const job = await (await fetch(`${base}/api/auto/batch/${key.slice(5)}/cancel`, { method: 'POST' })).json(); // (again: what had started by then)
const started = job.ids.slice(0, job.i), rest = job.ids.slice(job.i);
ok(started.length >= 1 && rest.length >= 1, `cancelled with ${started.length} started, ${rest.length} not`);
await page.mouse.click(300, 600);
await page.waitForFunction((k) => window.__darkroomTasks.list.some((t) => t.key === k && t.state !== 'running'), key, { timeout: 300000 });
const ctext = await page.evaluate((k) => window.__darkroomTasks.list.find((t) => t.key === k).text, key);
ok(new RegExp(`^${started.length} Fotos? werden gespeichert · abgebrochen`).test(ctext), `cancelled, the started ones finished: ${ctext}`);
for (let t = Date.now(); Date.now() - t < 180000 && !started.every((id) => versionsOf(st, id).length);) { await page.waitForTimeout(1000); st = await state(); } // saved by the server's queue
await page.waitForFunction(() => window.__darkroomJobs.state && !window.__darkroomJobs.state.pending, null, { timeout: 180000 });
await page.waitForTimeout(1500);
st = await state();
ok(started.every((id) => versionsOf(st, id).length === 1) && rest.every((id) => !versionsOf(st, id).length), 'the started ones saved to Immich, the others untouched');
for (const id of rest) ok((await asset(id)).draft, 'the others keep their draft from before');

// 3. the queue window: tap the indicator, see what is saved / waits, take one out
const n0 = Object.fromEntries(pick.map((c) => [c.id, versionsOf(st, c.id).length]));
for (const [i, c] of pick.entries()) {
  await fetch(`${base}/api/draft/${c.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { exposure: 0.2 + i * 0.1, contrast: 10 } }) });
}
const order = [pick[1], pick[2], pick[0]];
await page.evaluate((ids) => window.__darkroomJobs.add(ids), order.map((c) => c.id));
await page.waitForFunction(() => !document.querySelector('#jobs').classList.contains('hidden'));
await page.click('#jobs');
await page.waitForSelector('#jobs-pop:not(.hidden) .jp-row.run', { timeout: 20000 });
const rows = await page.$$eval('.jp-row', (rs) => rs.map((r) => `${r.className.split(' ')[1]}:${r.querySelector('.jp-name').textContent}`));
ok(rows.some((r) => r.startsWith('run:')) && rows.filter((r) => r.startsWith('wait:')).length === 2, `queue window: one being saved, two waiting (${rows.join(', ')})`);
ok(await page.$$eval('.jp-row img', (is) => is.every((i) => /\/api\/thumb\//.test(i.src))), 'with thumbnails');
await page.screenshot({ path: `${out}/queuewin.png`, clip: { x: 900, y: 0, width: 600, height: 400 } });
const last = order[2];
await page.click(`.jp-row.wait[data-id="${last.id}"] .jp-x`);
await page.waitForTimeout(400);
ok(!(await page.$$eval('.jp-row.wait', (rs) => rs.map((r) => r.dataset.id))).includes(last.id), 'taken out of the queue');
await page.waitForFunction(() => !window.__darkroomJobs.state.pending, null, { timeout: 180000 });
await page.waitForTimeout(800);
const done = await page.$$eval('.jp-row.ok', (rs) => rs.map((r) => r.dataset.id));
ok(done.includes(order[0].id) && done.includes(order[1].id) && !done.includes(last.id), 'window shows the saved ones');
st = await state();
ok(versionsOf(st, order[0].id).length >= 1 && versionsOf(st, last.id).length === n0[last.id] && (await asset(last.id)).draft, 'the one taken out was not saved, its draft stays');
await page.mouse.click(300, 600);
ok(await page.$eval('#jobs-pop', (x) => x.classList.contains('hidden')), 'closes on a tap outside');

// 4. two saves at once: the server develops one after the other
const t0 = Date.now();
const body = () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { exposure: 0.3 }, format: 'jpeg', quality: 90, mode: 'duplicate' }) });
const res = await Promise.all(pick.slice(0, 2).map((c) => fetch(`${base}/api/export/${c.id}`, body()).then((r) => r.json())));
const busy = await (await fetch(`${base}/api/server/load`)).json();
ok(res.every((r) => r.width > 0), `two saves at once both done (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
ok(busy.developing === 0 && busy.maxDeveloping === 1, `never more than one full-size development at a time (${JSON.stringify({ d: busy.developing, max: busy.maxDeveloping })})`);
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
