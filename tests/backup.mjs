// Backup of what only Darkroom keeps: drafts, presets, Auto profiles, server/AI/device settings.
// Settings (automatic every N days, keep K), back up now, export (download), import (upload)
// with a safety backup before, restore from the list, pruning of old automatic backups.
// Needs a fresh app (fresh.sh). Usage: node tests/backup.mjs <outdir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const ID1 = '11111111-1111-4111-8111-111111111111', ID2 = '22222222-2222-4222-8222-222222222222';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
const api = (url, opts = {}) => page.evaluate(async ([url, opts]) => {
  const r = await fetch(url, { method: opts.method || 'GET', headers: opts.json ? { 'content-type': 'application/json' } : {}, body: opts.json ? JSON.stringify(opts.json) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [url, opts]);

// ---- state to back up
await api(`/api/draft/${ID1}`, { method: 'PUT', json: { recipe: { exposure: 0.7 } } });
await api('/api/presets', { method: 'PUT', json: [{ name: 'Meine Vorgabe', recipe: { contrast: 12 } }] });
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.aiFx = 'pulse'; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
await page.reload(); // the app reads its settings when it starts
await page.waitForSelector('#grid .cell');

// ---- settings page
await page.click('#btn-settings');
await page.click('.set-group[data-g=backup] summary');
await page.waitForSelector('#bk-on');
ok(await page.isChecked('#bk-on') && await page.inputValue('#bk-days') === '7' && await page.inputValue('#bk-keep') === '10', 'defaults: automatic, every 7 days, keep 10');
await page.fill('#bk-days', '3'); await page.press('#bk-days', 'Tab');
await page.waitForFunction(() => document.querySelector('#bk-days')?.value === '3' && /nächste|erste/.test(document.querySelector('#backup-settings').textContent));
await page.fill('#bk-keep', '2'); await page.press('#bk-keep', 'Tab');
await page.waitForTimeout(400);
let st = (await api('/api/backup')).body;
ok(st.settings.days === 3 && st.settings.keep === 2, 'settings stored ' + JSON.stringify(st.settings));
ok((await api('/api/backup/settings', { method: 'PUT', json: { days: 0 } })).status === 400, 'nonsense refused');

// the device settings reach the server (for backups)
await page.evaluate(async () => { await fetch('/api/client-settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: localStorage.getItem('darkroom-settings') }); });

// ---- back up now
await page.click('#bk-now');
await page.waitForSelector('.bk-item');
st = (await api('/api/backup')).body;
ok(st.backups.length === 1 && !st.backups[0].auto, 'manual backup listed ' + JSON.stringify(st.backups.map((b) => b.name)));

// ---- export (download)
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#bk-export')]);
const exp = path.join(out, 'darkroom-backup-export.zip');
await dl.saveAs(exp);
const zipText = fs.readFileSync(exp).toString('latin1');
ok(/^darkroom-backup-\d{8}-\d{6}\.zip$/.test(dl.suggestedFilename()) && zipText.includes('manifest.json') && zipText.includes(`drafts/${ID1}.json`) && zipText.includes('presets.json') && zipText.includes('client_settings.json'),
  'export: a zip with manifest, drafts, presets, device settings ' + dl.suggestedFilename());

// ---- change things, then import the exported file
await api(`/api/draft/${ID1}`, { method: 'PUT', json: { recipe: null } });
await api(`/api/draft/${ID2}`, { method: 'PUT', json: { recipe: { exposure: -1 } } });
await api('/api/presets', { method: 'PUT', json: [] });
const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bk-import')]);
await fc.setFiles(exp);
await page.waitForSelector('#modal-box h3:has-text("wiederherstellen")');
await page.uncheck('#modal-box input[type=checkbox]'); // keep this device's settings for now
// the backup has the shared settings: the page reloads to use them
await Promise.all([page.waitForEvent('load', { timeout: 15000 }), page.click('#modal-box .actions .primary').then(() =>
  page.waitForFunction(() => /Wiederhergestellt: 1 Entwurf/.test(document.body.textContent), null, { timeout: 15000 }))]);
await page.waitForSelector('#grid .cell');
const d1 = await api(`/api/drafts`);
const pr = (await api('/api/presets')).body;
st = (await api('/api/backup')).body;
ok(pr.length === 1 && pr[0].name === 'Meine Vorgabe', 'presets back');
ok(JSON.stringify(d1.body).includes(ID1) && JSON.stringify(d1.body).includes(ID2), 'drafts merged: the backup\'s back, today\'s kept ' + JSON.stringify(d1.body).slice(0, 200));
ok(st.backups.some((b) => b.label === 'vor-import'), 'the state before is backed up first');
await page.screenshot({ path: `${out}/backup-settings.png` });

// ---- not a backup
const bad = await page.evaluate(async () => (await fetch('/api/backup/import', { method: 'POST', body: new Blob(['hello']) })).status);
ok(bad === 400, 'a file that is no backup is refused (' + bad + ')');
const slip = await page.evaluate(async () => (await fetch('/api/backup/file/..%2F..%2Fsession.key')).status);
ok(slip === 404, 'no files outside the backup folder (' + slip + ')');

// ---- restore from the list, replacing drafts, with the device settings
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.aiFx = 'off'; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
const manual = st.backups.find((b) => !b.auto && !b.label);
await page.click('#btn-settings');
await page.click(`.bk-item[data-name="${manual.name}"] button:has-text("Wiederherstellen")`);
await page.selectOption('#modal-box select', 'replace');
await Promise.all([page.waitForEvent('load', { timeout: 15000 }), page.click('#modal-box .actions .primary')]);
await page.waitForSelector('#grid .cell');
const d2 = JSON.stringify((await api('/api/drafts')).body);
ok(d2.includes(ID1) && !d2.includes(ID2), 'drafts replaced');
ok(await page.evaluate(() => JSON.parse(localStorage.getItem('darkroom-settings')).aiFx) === 'pulse', 'device settings taken from the backup (page reloaded)');

// ---- pruning: only the newest K automatic backups stay; manual ones stay
const bdir = st.dir;
for (const n of ['20200101-000000', '20200102-000000', '20200103-000000']) fs.writeFileSync(path.join(bdir, `darkroom-backup-${n}-auto.zip`), fs.readFileSync(exp));
await api('/api/backup/settings', { method: 'PUT', json: { keep: 2 } });
st = (await api('/api/backup')).body;
const autos = st.backups.filter((b) => b.auto).map((b) => b.name);
ok(autos.length === 2 && !autos.some((n) => n.includes('20200101')) && st.backups.some((b) => !b.auto && !b.label), 'old automatic backups pruned, manual kept ' + JSON.stringify(st.backups.map((b) => b.name)));
// delete from the list
await page.click('#btn-settings');
await page.waitForSelector('.bk-item');
const n0 = await page.$$eval('.bk-item', (x) => x.length);
await page.click('.bk-item button[title=Löschen]');
await page.waitForFunction((n) => document.querySelectorAll('.bk-item').length === n - 1, n0);
ok(true, 'a backup deleted from the list');

// ---- shared settings: changed on one device, the next device (another browser) has them; the view stays per device
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
await page.click('#btn-settings');
await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; }));
await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/shared-settings') && r.request().method() === 'PUT'), page.selectOption('#set-aifx', 'wave')]);
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings')); s.thumbSize = 6; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
const other = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await other.goto(base + '/');
await other.waitForSelector('#grid .cell');
await other.waitForFunction(() => JSON.parse(localStorage.getItem('darkroom-settings') || '{}').aiFx === 'wave', null, { timeout: 5000 }).catch(() => {});
const os = await other.evaluate(() => JSON.parse(localStorage.getItem('darkroom-settings') || '{}'));
ok(os.aiFx === 'wave' && os.thumbSize !== 6, 'shared setting on the other device, its view its own ' + JSON.stringify([os.aiFx, os.thumbSize]));
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
