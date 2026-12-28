// Rechen-Helfer in the app: settings (test, save, wrong key, off), KI-Entrauschen computed by it.
// Starts helper/helper.py itself (on the processor).  Needs a fresh mock, DENOISE_MODEL for the app, PYTHON.
// Usage: node tests/helperui.mjs <outdir>
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const KEY = 'abcd-efgh-jkmn-pqrs', PORT = 20000 + Math.floor(Math.random() * 9000);
const run = () => spawn(process.env.PYTHON || 'python3', ['-I', new URL('../helper/helper.py', import.meta.url).pathname, '--console', '--cpu', '--key', KEY, '--port', String(PORT), '--data', mkdtempSync(tmpdir() + '/hp-')], { stdio: 'ignore' });
let hp = run();
process.on('exit', () => hp.kill());
const get = async (p) => (await fetch(base + p)).json();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const settings = async (p) => {
  await p.click('#btn-settings');
  await p.evaluate(() => { document.querySelector('#modal details[data-g=ai]').open = true; });
  await p.waitForSelector('#helper-url');
};
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await settings(page);
const say = () => page.textContent('#helper-state');
ok(/^Aus/.test(await say()) && !await page.isChecked('#helper-on'), 'off at first');
await page.fill('#helper-url', `127.0.0.1:${PORT}`);
await page.fill('#helper-key', 'falsch-falsch');
await page.click('#helper-test');
await page.waitForFunction(() => /Klappt/.test(document.querySelector('#helper-state').textContent), null, { timeout: 20000 });
ok(/Falscher Schlüssel/.test(await say()) && !(await get('/api/helper')).on, 'wrong key: said and not saved: ' + await say());
await page.fill('#helper-key', KEY);
await page.click('#helper-test');
await page.waitForFunction(() => /Verbunden|Klappt/.test(document.querySelector('#helper-state').textContent), null, { timeout: 60000 });
ok(/24-Megapixel-Foto in etwa/.test(await say()), 'connected: ' + await say());
ok(await page.isChecked('#helper-on') && await page.inputValue('#helper-key') === '' && await page.getAttribute('#helper-key', 'placeholder') === 'gespeichert', 'saved and switched on, the key is not shown');
await page.locator('#helper-settings').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${out}/helper.png` });
const h = await get('/api/helper');
ok(h.on && h.ready?.name && !JSON.stringify(h).includes(KEY), 'server: ready, key not given out');
await page.keyboard.press('Escape');

const denoise = async (name) => {
  await page.goto(base + '/'); await page.reload();
  await page.waitForSelector('.cell img');
  await page.click('#btn-select');
  await page.click(`.cell[title="${name}"]`);
  await page.click('#sel-denoise');
  await page.waitForSelector('.merge-dialog input[type=range]');
  const hint = await page.textContent('.merge-dialog .hint');
  await page.click('.merge-dialog .actions .primary');
  await page.waitForFunction(() => /Fertig|Fehlgeschlagen/.test(document.querySelector('.merge-dialog .hint')?.textContent || ''), null, { timeout: 120000 });
  return [hint, await page.textContent('.merge-dialog .hint'), (await get('/api/ai/settings')).tasks.find((t) => t.id === 'denoise').status.device];
};
let r = await denoise('IMG_0001.CR2');
ok(/Helfer „/.test(r[0]) && /Fertig/.test(r[1]) && r[2] === 'helper', 'denoised by the helper: ' + JSON.stringify(r));
hp.kill();
await new Promise((res) => setTimeout(res, 6000));
r = await denoise('DSC_0002.NEF');
ok(!/Helfer/.test(r[0]) && /Fertig/.test(r[1]) && r[2] === 'cpu', 'helper gone: computed on the server ' + JSON.stringify(r));

const m = await browser.newPage({ viewport: { width: 412, height: 839 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile' });
await m.goto(base + '/');
await m.waitForSelector('.cell img');
await settings(m);
ok(/nicht erreichbar/.test(await m.textContent('#helper-state')), 'phone: says why it is not used');
ok(await m.evaluate(() => [...document.querySelectorAll('#helper-settings *')].every((e) => e.getBoundingClientRect().right <= innerWidth)), 'phone: nothing sticks out');
await m.locator('#helper-settings').scrollIntoViewIfNeeded();
await m.screenshot({ path: `${out}/helper-phone.png` });
await m.click('#helper-on');
await m.waitForFunction(() => /^Aus/.test(document.querySelector('#helper-state').textContent));
ok(!(await get('/api/helper')).on, 'switched off');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
process.exit();
