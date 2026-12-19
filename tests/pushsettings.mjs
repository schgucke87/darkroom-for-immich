// ⚙ Einstellungen → Benachrichtigungen: per device on/off and the kind; the subscription reaches
// the server (the browser's push service is replaced by a stand-in subscription here).
// Usage: node tests/pushsettings.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
await ctx.grantPermissions(['notifications'], { origin: base });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
// a stand-in for the browser's push service: a subscription with real keys, a made-up endpoint
await page.addInitScript(() => {
  const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let sub = null;
  const fake = async () => {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const ep = 'https://push.invalid/send/' + Math.random().toString(36).slice(2);
    return { endpoint: ep, toJSON: () => ({ endpoint: ep, keys: { p256dh: b64(raw), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } }), unsubscribe: async () => { sub = null; return true; } };
  };
  window.__pushKey = null;
  if (window.PushManager) {
    PushManager.prototype.getSubscription = async function () { return sub; };
    PushManager.prototype.subscribe = async function (o) { window.__pushKey = o.applicationServerKey.length; sub = await fake(); return sub; };
  }
});
await page.goto(base + '/');
await page.waitForSelector('#grid .cell');
const info = await (await fetch(base + '/api/push')).json();
ok(info.available && info.publicKey.length > 80, 'server: push available, public key');
await page.click('#btn-settings');
await page.click('details[data-g="notify"] summary');
await page.waitForSelector('#notify-mode', { timeout: 10000 });
ok(await page.$eval('#notify-mode', (s) => s.value) === '', 'off at first');
ok(await page.isHidden('#notify-test'), 'no test button while off');
await page.selectOption('#notify-mode', 'all');
await page.waitForFunction(() => /eingeschaltet/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
ok(await page.evaluate(() => window.__pushKey) === 65, 'subscribed with the server\'s key');
let sub = await page.evaluate(() => navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).then((s) => s.endpoint));
let st = await (await fetch(`${base}/api/push?endpoint=${encodeURIComponent(sub)}`)).json();
ok(st.mode === 'all' && st.devices === 1, 'server: this device, "when all are done"');
ok(await page.isVisible('#notify-test') && /auch wenn die App geschlossen ist/.test(await page.textContent('#notify-status')), 'test button and hint: ' + (await page.textContent('#notify-status')));
await page.screenshot({ path: `${out}/pushsettings.png` });
await page.selectOption('#notify-mode', 'each');
await page.waitForTimeout(600);
st = await (await fetch(`${base}/api/push?endpoint=${encodeURIComponent(sub)}`)).json();
ok(st.mode === 'each' && st.devices === 1, 'kind changed, still one device');
// the test message: the made-up push service is not reachable - the app says so
await page.click('#notify-test');
await page.waitForFunction(() => /Test/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
ok(/nicht angenommen|gesendet/.test(await page.textContent('#toast')), 'test: ' + (await page.textContent('#toast')));
// settings open again: shows what this device has
await page.keyboard.press('Escape');
await page.click('#btn-settings');
if (!(await page.$eval('details[data-g="notify"]', (d) => d.open))) await page.click('details[data-g="notify"] summary');
await page.waitForSelector('#notify-mode');
await page.waitForFunction(() => document.querySelector('#notify-mode').value === 'each', null, { timeout: 5000 }).catch(() => {});
ok(await page.$eval('#notify-mode', (s) => s.value) === 'each', 'reopened: the choice of this device');
await page.selectOption('#notify-mode', '');
await page.waitForTimeout(600);
st = await (await fetch(`${base}/api/push`)).json();
ok(st.devices === 0, 'off: unsubscribed on the server');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
