// Settings -> "Auto verbessern": the profile list (rename, clone, edit, hide, create, delete, reset),
// the own standard profile for many photos, and the button first in the selection bar.
// Usage: node tests/autoprofiles.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const server = async () => (await fetch(base + '/api/auto-presets')).json();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const openBox = async (p = page) => {
  await p.click('#btn-settings');
  await p.evaluate(() => { document.querySelector('#modal details[data-g=auto]').open = true; });
  await p.waitForSelector('#ap-box .ap-item');
};
const close = () => page.click('#modal .actions button.primary >> text=Fertig');
const row = (id) => page.locator(`#ap-box .ap-item[data-id="${id}"]`);
const opts = (sel) => page.$$eval(`${sel} option`, (os) => os.map((o) => o.value));
const settle = () => page.waitForTimeout(350);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await openBox();
ok(await page.locator('#ap-box .ap-item').count() === 17, 'all built-in profiles listed');
await page.locator('#modal details[data-g=auto]').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${out}/profiles.png` });

// a slow answer about the profiles must not undo a change made meanwhile
await close();
await page.route('**/api/auto-presets', async (r) => { if (r.request().method() !== 'GET') return r.continue(); const a = await r.fetch(); await new Promise((f) => setTimeout(f, 900)); await r.fulfill({ response: a }); });
await openBox();
await row('cool').locator('.ap-t-hide').click();
await page.waitForTimeout(1500);
ok(/ausgeblendet/.test(await row('cool').textContent()), 'a late answer of the server does not undo a change');
await page.unroute('**/api/auto-presets');
await row('cool').locator('.ap-t-hide').click(); await settle();

// hide / show
await row('pop').locator('.ap-t-hide').click(); await settle();
ok((await server()).hidden.join() === 'pop' && /ausgeblendet/.test(await row('pop').textContent()), 'hidden: stored, still in this list');
ok(!(await opts('#set-auto-default')).includes('pop') && !(await opts('#set-auto-batch')).includes('pop'), 'hidden: not offered in the choices');
// rename a built-in one
await row('warm').locator('.ap-t-rename').click();
await page.fill('.ap-rename-in', 'Kräftig');
await page.click('.ap-rename-ok');
ok(!(await server()).presets.length, 'a name in use is refused');
await page.fill('.ap-rename-in', 'Abendsonne');
await page.press('.ap-rename-in', 'Enter'); await settle();
let sv = await server();
ok(sv.presets.length === 1 && sv.presets[0].id === 'warm' && sv.presets[0].name === 'Abendsonne' && sv.presets[0].warmth === 20, 'renamed, values kept');
ok(sv.hidden.join() === 'pop', 'hidden ones stay hidden');
// clone the KI-Automatik: it stays a KI profile
await row('smart').locator('.ap-t-clone').click(); await settle();
ok(await page.inputValue('.ap-rename-in') === 'KI-Automatik (Kopie)', 'clone: the name can be typed at once');
await page.fill('.ap-rename-in', 'Serie');
await page.press('.ap-rename-in', 'Enter'); await settle();
sv = await server();
const serie = sv.presets.find((p) => p.name === 'Serie');
ok(serie && serie.smart === true && serie.id !== 'smart' && !serie.builtin, 'clone stored as an own KI profile');
// edit
await row(serie.id).locator('.ap-t-edit').click();
await page.waitForSelector('#ap-box .ap-form');
await page.$eval('#ap-box input[data-k=vibrance]', (r) => { r.value = '150'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.selectOption('#ap-box #ap-nr', 'iso');
ok(await page.isVisible('#ap-box #ap-nr-iso'), 'edit form: denoise settings');
await page.screenshot({ path: `${out}/profile-form.png` });
await page.click('#ap-box #ap-save'); await settle();
const s2 = (await server()).presets.find((p) => p.id === serie.id);
ok(s2.vibrance === 150 && s2.nr === 'iso' && s2.smart === true, 'edited values stored');
// create
await page.click('#ap-new');
await page.click('#ap-box #ap-save');
ok(await page.locator('#ap-box .ap-form').count() === 1, 'create: a name is needed');
await page.fill('#ap-box #ap-name', 'Mein Profil');
await page.click('#ap-box #ap-save'); await settle();
sv = await server();
const mine = sv.presets.find((p) => p.name === 'Mein Profil');
ok(mine && mine.tone === 50, 'created');
// standard profile for many photos
ok(await page.inputValue('#set-auto-batch') === '', 'many photos: as chosen in the editor, until set');
await page.selectOption('#set-auto-batch', serie.id); await settle();
ok((await (await fetch(base + '/api/shared-settings')).json()).autoBatch === serie.id, 'kept on the server for all devices');
await close();
// selection bar
await page.click('#btn-select');
await page.locator('#grid .cell').first().click();
ok(await page.$eval('#sel-bar .sel-actions', (e) => e.firstElementChild.id) === 'sel-auto', '"Auto verbessern" is the first button');
ok(/gradient/.test(await page.$eval('#sel-auto', (e) => getComputedStyle(e).backgroundImage)), '… in the blue of the editor');
await page.screenshot({ path: `${out}/selbar.png` });
await page.click('#sel-auto');
ok(await page.inputValue('#bauto-profile') === serie.id, 'the dialog starts with the profile for many photos');
ok(!(await opts('#bauto-profile')).includes('pop'), 'hidden ones are not offered there');
await page.click('#modal .actions button >> text=Abbrechen');
// the editor keeps its own start profile
await page.evaluate(() => { location.hash = `#/edit/${document.querySelector('#grid .cell').dataset.id}`; });
await page.waitForFunction(() => window.__darkroom?.px && window.__darkroom.recipe);
ok(await page.evaluate(() => window.__darkroom.autoPresets.active) === 'smart', 'the editor starts with its own standard profile');
await page.click('#ah-more');
const ids = await page.$$eval('#auto-menu .ap-pick', (b) => b.map((x) => x.dataset.id));
ok(!ids.includes('pop') && ids.includes(serie.id) && ids.includes(mine.id), 'editor list: without the hidden one, with the new ones');
await page.click('#btn-auto-manage');
await page.waitForSelector('#ap-box .ap-item');
ok(await page.isVisible('#ap-box .ap-list'), '"Profile verwalten" opens the settings there');
// sort: the clone stands below its original; drag, arrow keys, reset
const order = () => page.$$eval('#ap-box .ap-item', (r) => r.map((x) => x.dataset.id));
let o = await order();
ok(o.indexOf(serie.id) === o.indexOf('smart') + 1, 'a clone comes right below its original');
const grip = async (id) => { await row(id).locator('.ap-grip').scrollIntoViewIfNeeded(); const b = await row(id).locator('.ap-grip').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
await page.locator('#ap-box .ap-list').evaluate((e) => e.scrollIntoView({ block: 'start' }));
const [gx, gy] = await grip('smart-nr'), [, ty] = await grip('std');
await page.mouse.move(gx, gy); await page.mouse.down(); await page.mouse.move(gx, gy - 30, { steps: 3 }); await page.mouse.move(gx, ty - 12, { steps: 8 });
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/profiles-sort.png` });
await page.mouse.up(); await settle();
o = await order();
ok(o[0] === 'smart-nr' && (await server()).order.join() === o.join(), 'dragged to the top and stored: ' + o.slice(0, 4).join());
await row('smart-nr').locator('.ap-grip').focus();
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await settle();
o = await order();
ok(o[2] === 'smart-nr' && (await server()).order[2] === 'smart-nr', 'arrow keys move it');
const visible = o.filter((x) => x !== 'pop');
ok((await opts('#set-auto-batch')).slice(1).join() === visible.join(), 'the choices follow the order');
await close();
await page.click('#ah-more');
ok((await page.$$eval('#auto-menu .ap-pick', (b) => b.map((x) => x.dataset.id))).join() === visible.join(), 'the list in the editor too');
await page.click('#btn-auto-manage');
await page.waitForSelector('#ap-box .ap-item');

// delete (it was the one for many photos) / reset
await row(serie.id).locator('.ap-t-del').click(); await settle();
ok(!(await server()).presets.some((p) => p.id === serie.id) && await page.inputValue('#set-auto-batch') === '', 'deleted; the choice for many photos is free again');
await row('warm').locator('.ap-t-reset').click(); await settle();
ok(!(await server()).presets.some((p) => p.id === 'warm') && /Warm/.test(await row('warm').textContent()), 'reset to the original');
ok(!(await server()).order.includes(serie.id), 'the deleted one is gone from the order');
await page.click('#ap-order-reset'); await settle();
ok(!(await server()).order.length && (await order())[0] === 'std' && await page.isHidden('#ap-order-reset'), 'order reset');
await row('pop').locator('.ap-t-hide').click(); await settle();
ok(!(await server()).hidden.length && (await opts('#set-auto-default')).includes('pop'), 'shown again');
await page.close();
// an older app version does not know "hidden": it stays
await fetch(base + '/api/auto-presets', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active: null, presets: [], hidden: ['bw'] }) });
await fetch(base + '/api/auto-presets', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active: null, presets: [] }) });
ok((await server()).hidden.join() === 'bw', 'hidden kept when an old app stores');
// phone
const mp = await (await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 })).newPage();
mp.on('pageerror', (e) => errs.push(e.message));
await mp.goto(base + '/');
await mp.waitForSelector('#grid .cell img');
await openBox(mp);
await mp.locator('#ap-box .ap-list').scrollIntoViewIfNeeded();
const wide = await mp.evaluate(() => { const box = document.querySelector('#modal details[data-g=auto]'), R = box.getBoundingClientRect().right; return [...box.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > R + 1).map((e) => e.tagName + '#' + e.id + '.' + e.className); });
ok(!wide.length, 'phone: nothing sticks out ' + wide.join(' '));
const lines = await mp.evaluate(() => new Set([...document.querySelectorAll('#ap-box .ap-item')][0].querySelectorAll('.ap-tools button').values().map((b) => Math.round(b.getBoundingClientRect().top))).size);
ok(lines === 1, 'phone: the buttons of a built-in profile fit in one line');
await mp.screenshot({ path: `${out}/profiles-phone.png` });
{ // with a finger: the list must not scroll away under it
  await mp.locator('#ap-box h4').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const b = await mp.locator('#ap-box .ap-grip').first().boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
  const cdp = await mp.context().newCDPSession(mp), t = (type, yy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: yy == null ? [] : [{ x, y: yy }] });
  await t('touchStart', y); for (let k = 1; k <= 8; k++) { await t('touchMove', y + k * 14); await mp.waitForTimeout(30); } await mp.waitForTimeout(100); await mp.screenshot({ path: `${out}/profiles-phone.png` }); await t('touchEnd');
  await mp.waitForTimeout(400);
  const so = (await server()).order;
  ok(so.length && so[0] !== 'std' && so.includes('std'), 'phone: sorted with a finger ' + so.slice(0, 3).join());
}
await mp.click('#modal .actions button >> text=Fertig');
await mp.click('#btn-select');
await mp.locator('#grid .cell').first().tap();
await mp.screenshot({ path: `${out}/selbar-phone.png` });
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
