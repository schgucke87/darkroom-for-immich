// GPU meter in the top bar and the graphics memory settings.
// Needs the app started with NVML_LIBRARY pointing at a fake NVML built from tests/fake_nvml.c:
//   gcc -shared -fPIC -o <dir>/libfake-nvml.so tests/fake_nvml.c
// Usage: node tests/gpumeter.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch();
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

const ld = await (await fetch(`${base}/api/server/load`)).json();
ok(ld.gpu && ld.gpu.memTotalMb === 2048 && ld.gpu.memUsedMb >= 700 && ld.gpu.util === 37 && /1050/.test(ld.gpu.name) && Array.isArray(ld.gpu.models),
  `API: graphics card read via NVML ${JSON.stringify(ld.gpu)}`);

const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => errs.push(e.message));
// this machine has no CUDA: pretend the AI settings found a card, so the graphics memory options show
await page.route('**/api/ai/settings', async (route) => {
  const r = await route.fetch();
  const j = await r.json();
  await route.fulfill({ response: r, json: { ...j, gpu: true } });
});
await page.goto(base + '/');
await page.waitForFunction(() => /GB/.test(document.querySelector('#sl-gpu')?.textContent || ''));
ok(!await page.$eval('#sl-gpu-item', (x) => x.classList.contains('hidden')), `GPU meter shown (${await page.textContent('#sl-gpu')})`);
const title = await page.$eval('#srvload', (x) => x.title);
ok(/Grafikkarte \(NVIDIA GeForce GTX 1050\): 37 % ausgelastet/.test(title) && /Modelle im Grafikspeicher: keine/.test(title), 'GPU details on hover');
await page.screenshot({ path: `${out}/gpumeter.png`, clip: { x: 0, y: 0, width: 1400, height: 50 } });
await page.evaluate(() => document.querySelector('#btn-settings').click());
await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
await page.waitForSelector('#set-gpu-keep');
ok(await page.$eval('#set-gpu-keep', (x) => x.value) === '60', 'graphics memory: released after 1 minute by default');
await page.selectOption('#set-gpu-keep', '300');
await page.waitForTimeout(400);
ok((await (await fetch(`${base}/api/ai/settings`)).json()).gpuKeep === 300, 'graphics memory setting stored on the server');
ok((await fetch(`${base}/api/ai/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ gpuKeep: 7 }) })).status === 400, 'invalid value refused');
await page.click('#gpu-release');
await page.waitForTimeout(400);
ok(/Nichts freizugeben|entfernt/.test(await page.textContent('#toast')) && /Gerade im Grafikspeicher: nichts/.test(await page.textContent('#gpu-models')), 'release now button');
await (await page.$('#ai-settings')).screenshot({ path: `${out}/gpusettings.png` });
await page.selectOption('#set-gpu-keep', '60');
await page.waitForTimeout(300);
// phone: three short lines fit the top bar
const ph = await browser.newPage({ ...devices['iPhone SE'] });
ph.on('pageerror', (e) => errs.push(e.message));
await ph.goto(base + '/');
await ph.waitForFunction(() => /GB/.test(document.querySelector('#sl-gpu')?.textContent || ''));
ok(await ph.evaluate(() => { const r = document.querySelector('#srvload').getBoundingClientRect(), b = document.querySelector('#topbar').getBoundingClientRect();
  return r.width > 0 && r.top >= b.top && r.bottom <= b.bottom; }), 'phone: CPU / RAM / GPU fit the top bar');
await ph.screenshot({ path: `${out}/gpumeter_phone.png`, clip: { x: 0, y: 0, width: 375, height: 60 } });
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
