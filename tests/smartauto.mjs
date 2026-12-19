// "KI-Automatik": scene from Immich's ML service (tests/mock_ml.py on :3003), faces from Immich,
// the settings field for the address. Needs a fresh mock and the ML mock running.
// Usage: node tests/smartauto.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const ml = process.env.ML || 'http://localhost:3003';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const st = await (await fetch(mock + '/mock/state', { headers: H })).json();
const idOf = (n) => Object.entries(st.assets).find(([, a]) => a.originalFileName === n)[0];
const cr2 = idOf('IMG_0001.CR2'), nef = idOf('DSC_0002.NEF');
const setScene = (scene) => fetch(ml + '/mock/scene', { method: 'POST', headers: H, body: JSON.stringify({ scene }) });
const R = () => page.evaluate(() => { const r = window.__darkroom.recipe; return { vibrance: r.vibrance, dehaze: r.dehaze, temp: r.temp, shadows: r.shadows, n: (r.masks || []).length }; });

// 1. settings: the address, tested
await page.goto(base + '/');
await page.waitForSelector('.cell img');
// (each step picks its profile; the editor starts with Standard so nothing is recognised ahead)
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.autoDefault = 'last'; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
await page.reload();
await page.waitForSelector('.cell img');
await page.evaluate(() => document.querySelector('#btn-settings').click());
await page.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
await page.waitForSelector('#set-ml-url');
await page.fill('#set-ml-url', 'http://localhost:3003');
await page.press('#set-ml-url', 'Enter');
await page.waitForFunction(() => /Erreichbar/.test(document.querySelector('#ml-status').textContent));
ok(/ViT-B-32__openai \(Immich-Einstellungen\)/.test(await page.textContent('#ml-status')), `address stored and tested: ${await page.textContent('#ml-status')}`);
ok((await (await fetch(base + '/api/server/settings')).json()).mlUrl === 'http://localhost:3003', 'stored on the server');
await (await page.$('#ml-settings')).screenshot({ path: `${out}/mlsettings.png` });
await page.fill('#set-ml-url', 'http://localhost:3999');
await page.click('#ml-test');
await page.waitForFunction(() => /Nicht erreichbar/.test(document.querySelector('#ml-status').textContent));
ok(true, 'a wrong address is reported');
await page.fill('#set-ml-url', 'http://localhost:3003');
await page.press('#set-ml-url', 'Enter');
await page.waitForFunction(() => /Erreichbar/.test(document.querySelector('#ml-status').textContent));
await page.click('.modal .actions button');

// 2. landscape photo: compared with Standard more vibrance and dehaze
await setScene('landscape');
const open = async (id) => {
  await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, id);
  await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && !S.px.quick && S.recipe; }, id, { timeout: 90000 });
  await page.waitForTimeout(300);
};
const pick = async (pid) => {
  await page.click('.auto-more');
  await page.click(`.ap-pick[data-id="${pid}"]`);
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__darkroom.autoSmartP);
  await page.waitForTimeout(500);
};
await open(cr2);
await pick('std');
const std = await R();
await pick('smart');
const land = await R();
const hist = await page.textContent('#history');
ok(/KI-Automatik: Landschaft/.test(await page.textContent('#toast')) || /KI: Landschaft/.test(hist), `landscape recognised (${await page.textContent('#toast')})`);
ok(land.vibrance > std.vibrance, `landscape: more vibrance than Standard (${land.vibrance} > ${std.vibrance})`);
ok(/Auto \(KI: Landschaft\)/.test(hist), 'history names what was recognised');
await page.waitForTimeout(3500); // (the toast is gone by now)
ok(/Erkannt: Landschaft/.test(await page.textContent('#ah-status')), `the recognised scene stays shown under the Auto button (${await page.textContent('#ah-status')})`);
ok(/KI-Automatik/.test(await page.textContent('#ah-prof')), 'big Auto button names the profile');
await page.screenshot({ path: `${out}/auto-hero.png` });
await pick('smart-bokeh');
await page.evaluate(() => window.__darkroom.autoAiP);
ok(!(await page.evaluate(() => window.__darkroom.recipe.lensBlur?.amount || 0)), '+ Unschärfe, landscape: nothing blurred');

// 3. the same photo as a sunset: keeps the warm mood (less neutralised than Standard)
await page.evaluate((id) => fetch(`/api/scene/${id}`), cr2);
await setScene('sunset');
await fetch(base + '/api/server/settings', { method: 'PUT', headers: H, body: JSON.stringify({ mlUrl: 'http://localhost:3003' }) });
await page.evaluate(() => window.__darkroom && 0);
// (a new photo: the scene is cached per photo)
await open(nef);
await pick('std');
const std2 = await R();
await pick('smart');
const sun = await R();
ok(/Sonnenuntergang/.test(await page.textContent('#toast')), `sunset recognised (${await page.textContent('#toast')})`);
ok(sun.temp > std2.temp && sun.vibrance > std2.vibrance, `sunset: warmer, more vibrance (temp ${sun.temp} vs ${std2.temp}, vibrance ${sun.vibrance} vs ${std2.vibrance})`);
// a second click takes it back
await page.click('.auto-btn');
await page.waitForTimeout(400);
ok(/zurückgenommen/.test(await page.textContent('#toast')), 'second click: back');

// 3b. a slow recognition: the button shows at once that something is going on, a toast says so
await fetch(ml + "/mock/scene", { method: "POST", headers: H, body: JSON.stringify({ scene: 'landscape', delay: 2.5 }) });
// a photo of its own, which nothing has looked at yet (a copy of a phone photo)
const orig = Buffer.from(await (await fetch(`${mock}/api/assets/${idOf('PHONE_0003.jpg')}/original`, { headers: H })).arrayBuffer());
const fd = new FormData();
fd.append('assetData', new Blob([orig, Buffer.from([0])]), 'PHONE_0099.jpg');
fd.append('fileCreatedAt', '2024-05-01T10:00:00Z'); fd.append('fileModifiedAt', '2024-05-01T10:00:00Z');
const slow = (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, slow);
await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && S.recipe; }, slow, { timeout: 90000 });
await page.waitForTimeout(1200); // looking at the photo for a moment
const t0 = Date.now();
await page.click('.auto-btn');
await page.waitForTimeout(150);
const busy = await page.evaluate(() => document.querySelector('.auto-btn').classList.contains('busy'));
await page.waitForTimeout(300);
const scan = await page.evaluate(() => { const e = document.querySelector('#depth-scan'); return { on: !e.classList.contains('hidden'), txt: e.textContent }; });
ok(scan.on && /Motiv wird erkannt/.test(scan.txt), `scan overlay on the photo while the subject is recognised ${JSON.stringify(scan)}`);
const msg = await page.textContent('#toast');
// the photo was asked for on opening: the click reuses that request instead of starting over
await page.evaluate(() => window.__darkroom.autoSmartP);
const took = Date.now() - t0;
await page.evaluate(() => window.__darkroom.autoAiP);
await page.waitForTimeout(100);
ok(busy, 'busy: the Auto button is marked straight after the click');
ok(/erkannt/.test(msg), `a toast says right away that the subject is being recognised (${msg})`);
ok(took < 2400, `recognition started when the photo opened (result ${took} ms after the click, service takes 2500)`);
ok(!(await page.evaluate(() => document.querySelector('.auto-btn').classList.contains('busy'))), 'busy mark gone when done');
await page.waitForTimeout(200);
ok(await page.evaluate(() => document.querySelector('#depth-scan').classList.contains('hidden')), 'scan overlay gone when done');

await fetch(ml + "/mock/scene", { method: "POST", headers: H, body: JSON.stringify({ scene: 'landscape' }) });

// 4. faces from Immich make a portrait, even without the ML service
const phone = idOf('PHONE_0003.jpg');
await fetch(`${mock}/mock/faces/${phone}`, { method: 'PUT', headers: H, body: JSON.stringify([{ x1: 0.35, y1: 0.15, x2: 0.65, y2: 0.55 }]) });
await fetch(base + '/api/server/settings', { method: 'PUT', headers: H, body: JSON.stringify({ mlUrl: '' }) });
const sc = await (await fetch(`${base}/api/scene/${phone}`)).json();
ok(sc.source === 'basic' && sc.faces.count === 1 && sc.faces.maxArea > 0.1, `API: faces from Immich ${JSON.stringify(sc.faces)}`);
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForTimeout(500);
await page.reload();
await page.waitForSelector('.cell img');
const open2 = async (id) => {
  await page.evaluate((id) => { location.hash = `#/edit/${id}`; }, id);
  await page.waitForFunction((id) => { const S = window.__darkroom; return S.id === id && S.px && S.recipe; }, id, { timeout: 90000 });
  await page.waitForTimeout(300);
};
await open2(phone);
await pick('std');
const std3 = await R();
await pick('smart');
const por = await R();
ok(/Porträt/.test(await page.textContent('#toast')), `portrait from the faces, without the ML service (${await page.textContent('#toast')})`);
ok(por.vibrance < std3.vibrance && por.temp > std3.temp, `portrait: gentler colours, a little warmer (vibrance ${por.vibrance} < ${std3.vibrance}, temp ${por.temp} > ${std3.temp})`);
// KI-Automatik + Unschärfe: with a portrait the background goes out of focus
await pick('smart-bokeh');
await page.evaluate(() => window.__darkroom.autoAiP);
await page.waitForTimeout(500);
const lbP = await page.evaluate(() => window.__darkroom.recipe.lensBlur?.amount || 0);
ok(lbP > 10, `+ Unschärfe, portrait: background blurred (amount ${lbP})`);
const por2 = await R();
ok(por2.vibrance === por.vibrance && por2.temp === por.temp, 'otherwise the same as the KI-Automatik');
// a photo without faces and without the service: plain Standard
await fetch(`${mock}/mock/faces/${phone}`, { method: 'PUT', headers: H, body: '[]' });
await page.reload();
await page.waitForSelector('#history');
await open2(phone);
await pick('smart');
ok(/ohne Immich-KI – Standard/.test(await page.textContent('#toast')), `nothing to go by: Standard (${await page.textContent('#toast')})`);

// 5. auto for many photos with the KI profile waits for the recognition
await fetch(base + '/api/server/settings', { method: 'PUT', headers: H, body: JSON.stringify({ mlUrl: 'http://localhost:3003' }) });
await setScene('food');
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForSelector('#btn-select', { state: 'visible' });
await page.click('#btn-select');
await page.click(`.cell[data-id="${phone}"]`);
await page.click('#sel-auto');
await page.selectOption('#bauto-profile', 'smart');
await page.click('#bauto-go');
await page.waitForFunction(() => /Auto verbessern: fertig/.test(document.querySelector('#toast').textContent), null, { timeout: 120000 });
const dr = await (await fetch(`${base}/api/asset/${phone}`)).json();
ok(dr.draft && dr.draft.temp > std3.temp, `draft made with the recognised scene (food: warmer, temp ${dr.draft?.temp} > ${std3.temp})`);
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
