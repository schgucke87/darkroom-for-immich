// Auto profiles: choose built-in ones, create / edit / delete own ones with a live
// preview, persistence on the server, long press on the phone.
// Usage: node tests/autopresets.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const server = async () => (await fetch(base + '/api/auto-presets')).json();
const assets = Object.values((await state()).assets);
const jpg = assets.find((a) => a.originalFileName === 'PHONE_0003.jpg');
const KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dehaze', 'vibrance'];

const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
await page.addInitScript(() => localStorage.setItem('darkroom-settings', JSON.stringify({ prefetch: 'off', autoDefault: 'last', v: 2 })));
const S = (fn, arg) => page.evaluate(fn, arg);
const vals = () => S((k) => Object.fromEntries(k.map((x) => [x, window.__darkroom.recipe[x]])), KEYS);
const open = async () => {
  await page.goto(`${base}/#/edit/${jpg.id}`);
  await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
  await page.waitForTimeout(400);
};
const pick = async (id) => {
  await page.locator('.auto-more').click();
  await page.locator(`#auto-menu .ap-pick[data-id=${id}]`).click();
  await page.waitForTimeout(400);
};
const setRange = (k, v) => S(([k, v]) => {
  const r = document.querySelector(`#auto-menu input[type=range][data-k=${k}]`);
  r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true }));
}, [k, v]);

await open();
// ---- the menu lists the built-in profiles, Standard is active
await page.locator('.auto-more').click();
await page.waitForSelector('#auto-menu');
const names = await page.locator('#auto-menu .ap-pick').evaluateAll((b) => b.map((x) => x.dataset.id));
ok(names.join() === 'std,smart,smart-bokeh,smart-nr,natural,punchy,sky,bright,moody,warm,cool,pop,portrait,portrait-bokeh,portrait-dark,portrait-dark-bokeh,bw', `built-in profiles listed (${names})`);
ok(await page.locator('#auto-menu .ap-pick.current').getAttribute('data-id') === 'std', 'Standard is active');
await page.screenshot({ path: `${out}/auto-menu.png` });
await page.mouse.click(700, 450); // outside: closes
ok(!(await page.locator('#auto-menu').count()), 'list closes on an outside click');

// ---- Auto with Standard, click again = undo
await page.locator('.auto-btn').click();
await page.waitForTimeout(300);
const std = await vals();
ok(std.exposure !== 0 || std.contrast !== 0, `Standard applied ${JSON.stringify(std)}`);
// detail from ISO: a JPEG without ISO counts as ISO 100: a little sharpening, no noise reduction
const det = await S(() => ({ sh: window.__darkroom.recipe.sharpen, nr: window.__darkroom.recipe.nr, temp: window.__darkroom.recipe.temp, tint: window.__darkroom.recipe.tint }));
ok(det.sh.amount === 15 && det.sh.masking === 20 && det.nr.luma === 0, `JPEG detail from ISO ${JSON.stringify(det)}`);
ok(Number.isInteger(det.temp) && Math.abs(det.temp) < 70 && Math.abs(det.tint) < 45, `white balance set softly (${det.temp}/${det.tint})`);
await page.locator('.auto-btn').click();
await page.waitForTimeout(200);
ok(Object.values(await vals()).every((v) => v === 0), 'second click takes it back');
ok(await S(() => { const r = window.__darkroom.recipe; return r.sharpen.amount === 0 && r.temp === 0 && r.tint === 0; }), '… including white balance and detail');

// ---- choosing a built-in profile applies it and is remembered on the server
await page.locator('.auto-more').click();
await page.locator('#auto-menu .ap-pick[data-id=punchy]').click();
await page.waitForTimeout(400);
const punchy = await vals();
const punchyRest = await S(() => JSON.stringify(['temp', 'tint', 'sharpen', 'nr'].map((k) => window.__darkroom.recipe[k])));
ok(punchy.vibrance >= std.vibrance && punchy.dehaze >= std.dehaze, `"Kräftig" is more colourful (vib ${std.vibrance} → ${punchy.vibrance})`);
ok((await server()).active === 'punchy', 'active profile stored on the server');

// ---- new profile: live preview without history entries, cancel restores
const hist0 = await S(() => window.__darkroom.history.length);
await page.locator('.auto-more').click();
await page.locator('#btn-auto-new').click();
await page.waitForSelector('#auto-menu.ap-edit');
ok(await page.locator('#auto-menu input[data-k=vibrance]').inputValue() === '170', 'new profile starts from the active one');
await setRange('ev', 0.5);
await page.waitForTimeout(500);
const prev = await vals();
ok(prev.exposure > punchy.exposure + 0.2, `live preview: brighter (${punchy.exposure} → ${prev.exposure})`);
ok(await S(() => window.__darkroom.history.length) === hist0, 'preview adds no history steps');
await page.mouse.click(700, 450); // clicking the photo keeps the editor open
ok(await page.locator('#auto-menu.ap-edit').count() === 1, 'editor stays open while looking at the photo');
await page.screenshot({ path: `${out}/auto-edit.png` });
await page.locator('#auto-menu button', { hasText: 'Abbrechen' }).click();
await page.waitForTimeout(200);
ok(JSON.stringify(await vals()) === JSON.stringify(punchy), 'cancel restores the sliders');

// ---- validation: name required and unique
await page.locator('.auto-more').click();
await page.locator('#btn-auto-new').click();
await page.locator('#ap-save').click();
ok(await page.locator('#auto-menu.ap-edit').count() === 1 && !(await server()).presets.length, 'empty name is refused');
await page.locator('#ap-name').fill('kräftig');
await page.locator('#ap-save').click();
ok(!(await server()).presets.length, 'duplicate name is refused');

// ---- save "Landschaft": own values, active, one history step
await page.locator('#ap-name').fill('Landschaft');
for (const [k, v] of Object.entries({ ev: 0, contrast: 0, highlights: 100, shadows: 100, whites: 100, blacks: 100, dehaze: 100 })) await setRange(k, v);
await setRange('ev', 0.5);
await setRange('vibrance', 0);
await setRange('detail', 0);
await setRange('noise', 0);
await setRange('wb', 0);
await setRange('sky', 0);
await S(() => { const c = document.querySelector('#ap-scene'); c.checked = false; c.dispatchEvent(new Event('change')); });
await page.waitForTimeout(300);
await page.locator('#ap-save').click();
await page.waitForTimeout(500);
let sv = await server();
const land = sv.presets[0];
ok(sv.presets.length === 1 && land.name === 'Landschaft' && sv.active === land.id, 'profile saved and active');
ok(land.ev === 0.5 && land.vibrance === 0 && land.scene === false && land.dehaze === 100 && land.detail === 0 && land.wb === 0 && land.sky === 0, `stored values ${JSON.stringify(land)}`);
const lv = await vals();
ok(lv.vibrance === 0 && lv.exposure > std.exposure + 0.3 && lv.exposure < std.exposure + 1.2, `applied: exposure ${std.exposure} → ${lv.exposure}, vibrance 0`);
ok(await S(() => window.__darkroom.history.length) === hist0 + 1, 'saving adds one history step');
ok(await S(() => JSON.stringify(['temp', 'tint', 'sharpen', 'nr'].map((k) => window.__darkroom.recipe[k]))) === punchyRest, 'white balance and detail off: left as they were');
ok(await S(() => window.__darkroom.history.at(-1).label) === 'Auto (Landschaft)', 'history label names the profile');

// ---- after a reload Auto uses "Landschaft", same result
await S(() => { const r = window.__darkroom.recipe; ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dehaze', 'vibrance'].forEach((k) => { r[k] = 0; }); });
await page.reload();
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
await page.waitForTimeout(500);
ok((await page.locator('.auto-btn').getAttribute('title')).includes('Landschaft'), 'button names the active profile after a reload');
await page.locator('.auto-btn').click();
await page.waitForTimeout(300);
const again = await vals();
ok(again.vibrance === 0 && Math.abs(again.exposure - lv.exposure) < 0.02, `same result after reload (${again.exposure})`);

// ---- edit: rename
await page.locator('.auto-more').click();
ok(await page.locator('#auto-menu .ap-pick.current').getAttribute('data-id') === land.id, 'own profile marked active');
await page.locator(`#auto-menu .ap-act[aria-label="Landschaft bearbeiten"]`).click();
ok(await page.locator('#ap-name').inputValue() === 'Landschaft' && await page.locator('#auto-menu input[data-k=ev]').inputValue() === '0.5', 'editor shows the stored values');
await page.locator('#ap-name').fill('Berge');
await page.locator('#ap-save').click();
await page.waitForTimeout(400);
sv = await server();
ok(sv.presets.length === 1 && sv.presets[0].name === 'Berge' && sv.presets[0].id === land.id, 'renamed in place');

// ---- delete
await page.locator('.auto-more').click();
await page.locator('#auto-menu .ap-del').click();
await page.waitForTimeout(400);
sv = await server();
ok(!sv.presets.length && sv.active === null, 'deleted; back to Standard');
ok(await page.locator('#auto-menu .ap-pick.current').getAttribute('data-id') === 'std', 'menu shows Standard active');
await page.keyboard.press('Escape');
ok(!(await page.locator('#auto-menu').count()), 'Escape closes');

// ---- colour: Schwarz-Weiß, Pop, Warm / Kühl
await pick('bw');
ok(await S(() => window.__darkroom.recipe.saturation) === -100, 'Schwarz-Weiß: saturation −100');
const grey = await S(() => { const c = document.querySelector('#canvas'); const g = document.createElement('canvas'); g.width = 64; g.height = 48;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, 64, 48); const d = x.getImageData(0, 0, 64, 48).data; let m = 0;
  for (let i = 0; i < d.length; i += 4) m = Math.max(m, Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2])); return m; });
ok(grey <= 3, `photo is grey (max channel difference ${grey})`);
await pick('pop');
ok(await S(() => window.__darkroom.recipe.saturation) === 22, 'Pop: saturation +22');
await pick('std');
const tStd = await S(() => window.__darkroom.recipe.temp);
ok(await S(() => window.__darkroom.recipe.saturation) === 5, 'Standard sets the saturation back to +5');
await pick('warm');
const tWarm = await S(() => window.__darkroom.recipe.temp);
await pick('cool');
const tCool = await S(() => window.__darkroom.recipe.temp);
ok(tWarm > tStd + 10 && tCool < tStd - 10, `warm / cool (${tCool} < ${tStd} < ${tWarm})`);

// ---- built-in profiles can be edited (stored as a changed copy) and reset
await page.locator('.auto-more').click();
await page.locator('#auto-menu .ap-row', { has: page.locator('.ap-pick[data-id=pop]') }).locator('.ap-act[title=Bearbeiten]').click();
ok(await page.locator('#ap-name').inputValue() === 'Pop' && await page.locator('#auto-menu input[data-k=saturation]').inputValue() === '22', 'editor opens a built-in profile');
await page.locator('#ap-name').fill('Pop extrem');
await setRange('saturation', 40);
await page.locator('#ap-save').click();
await page.waitForTimeout(400);
sv = await server();
ok(sv.presets.length === 1 && sv.presets[0].id === 'pop' && sv.presets[0].saturation === 40 && sv.active === 'pop', `changed built-in stored ${JSON.stringify(sv.presets[0])}`);
ok(await S(() => window.__darkroom.recipe.saturation) === 40, 'changed profile applied');
await page.locator('.auto-more').click();
const popRow = page.locator('#auto-menu .ap-row', { has: page.locator('.ap-pick[data-id=pop]') });
ok((await popRow.locator('.ap-pick').textContent()).includes('Pop extrem') && await popRow.locator('.ap-reset').count() === 1 && await popRow.locator('.ap-del').count() === 0,
  'menu: changed built-in shows the new name and ↺ instead of ✕');
await popRow.locator('.ap-reset').click();
await page.waitForTimeout(400);
sv = await server();
ok(!sv.presets.length && sv.active === 'pop', 'reset: back to the original (still active)');
ok((await page.locator('#auto-menu .ap-pick[data-id=pop]').textContent()).includes('Pop') && !(await page.locator('#auto-menu .ap-reset').count()), 'menu shows the original again');
await page.keyboard.press('Escape');
await page.close();

// ---- phone: long press on Auto opens the profiles as a sheet, tap applies
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
const mp = await ctx.newPage();
mp.on('pageerror', (e) => errs.push(e.message));
await mp.goto(`${base}/#/edit/${jpg.id}`);
await mp.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
await mp.waitForTimeout(400);
const mvals = () => mp.evaluate(() => JSON.stringify(['exposure', 'vibrance', 'contrast'].map((k) => window.__darkroom.recipe[k])));
const m0 = await mvals(); // the desktop session left a draft: compare with that
const b = await mp.locator('#m-bar [data-act=auto]').boundingBox();
await mp.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
await mp.mouse.down();
await mp.waitForTimeout(800);
await mp.mouse.up();
await mp.waitForTimeout(200);
ok(await mp.locator('#auto-menu.sheet').count() === 1, 'long press opens the profile sheet');
ok(await mvals() === m0, 'long press does not apply Auto');
await mp.screenshot({ path: `${out}/auto-mobile.png` });
await mp.locator('#auto-menu .ap-pick[data-id=bright]').tap();
await mp.waitForTimeout(400);
ok(await mvals() !== m0 && (await server()).active === 'bright', 'tap on a profile applies it');
await mp.locator('#m-bar [data-act=auto]').tap();
await mp.waitForTimeout(300);
ok(await mvals() === m0, 'short tap again takes it back');
await ctx.close();

// ---- the profile Auto starts with each time the editor opens (default: KI-Automatik)
{
  const p2 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(`${base}/`);
  await p2.waitForSelector('.cell img');
  await p2.evaluate(() => localStorage.setItem('darkroom-settings', JSON.stringify({ prefetch: 'off', v: 2 })));
  const act = () => p2.evaluate(() => window.__darkroom.autoPresets.active);
  const enter = async () => {
    await p2.evaluate((id) => { location.hash = `#/edit/${id}`; }, jpg.id);
    await p2.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
    await p2.waitForTimeout(300);
  };
  await p2.reload(); await p2.waitForSelector('.cell img');
  await enter();
  ok(await act() === 'smart', `opening the editor: KI-Automatik chosen (${await act()})`);
  await p2.locator('.auto-more').click();
  await p2.locator('#auto-menu .ap-pick[data-id=warm]').click();
  await p2.waitForTimeout(400);
  ok(await act() === 'warm', 'another profile in the editor applies');
  await p2.evaluate(() => { location.hash = '#/'; });
  await p2.waitForTimeout(400);
  await enter();
  ok(await act() === 'smart', 'left and opened again: back to the KI-Automatik');
  // the settings: another start profile, or "keep the last one"
  await p2.evaluate(() => { location.hash = '#/'; });
  await p2.waitForSelector('.cell img');
  await p2.click('#btn-settings');
  await p2.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
  await p2.waitForSelector('#set-auto-default');
  ok(await p2.inputValue('#set-auto-default') === 'smart', 'settings: KI-Automatik preselected');
  await p2.selectOption('#set-auto-default', 'natural');
  await p2.click('.modal .actions button');
  await enter();
  ok(await act() === 'natural', 'start profile from the settings');
  await p2.evaluate(() => { location.hash = '#/'; });
  await p2.waitForSelector('.cell img');
  await p2.click('#btn-settings');
  await p2.evaluate(() => document.querySelectorAll('#modal details.set-group').forEach((d) => { d.open = true; })); // (groups fold away)
  await p2.selectOption('#set-auto-default', 'last');
  await p2.click('.modal .actions button');
  await enter();
  await p2.locator('.auto-more').click();
  await p2.locator('#auto-menu .ap-pick[data-id=cool]').click();
  await p2.waitForTimeout(400);
  await p2.evaluate(() => { location.hash = '#/'; });
  await p2.waitForTimeout(400);
  await enter();
  ok(await act() === 'cool', '"Zuletzt gewähltes": the last one stays');
  await p2.close();
}

ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await browser.close();
