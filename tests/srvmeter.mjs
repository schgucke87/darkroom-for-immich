// The server meter in the top bar shows as much as fits - on the phone in the viewer and the editor
// three rings in each other next to the back arrow (CPU, RAM, GPU; no numbers, a tap shows them);
// elsewhere the bars with values, the rings when it gets tight; nothing runs into anything else.
// Needs a fresh mock.
// Usage: node tests/srvmeter.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];

// state of the bar: the meter's level, and whether anything spills (out of the bar, or buttons
// out of their group: right-aligned tools run out to the left)
const look = (p) => p.evaluate(() => {
  const bar = document.querySelector('#topbar'), box = document.querySelector('#srvload');
  const vis = (e) => e.offsetParent !== null;
  const out = (c, d) => {
    const r = c.getBoundingClientRect();
    return c.scrollWidth > c.clientWidth + 1 || [...c.children].filter((k) => (k instanceof SVGElement || vis(k)) && !k.classList.contains('file-name')).some((k) => { const q = k.getBoundingClientRect(); return q.width && (q.left < r.left - 1 || q.right > r.right + 1 || (!(k instanceof SVGElement) && d < 3 && out(k, d + 1))); });
  };
  const spill = [...bar.children].filter(vis).some((c) => out(c, 0)) || bar.scrollWidth > bar.clientWidth + 1;
  const b = box.getBoundingClientRect(), back = document.querySelector('#m-back').getBoundingClientRect();
  return { fit: box.dataset.fit, shown: vis(box) && b.width > 0, spill, x: Math.round(b.x), w: Math.round(b.width), right: Math.round(b.right), backRight: Math.round(back.right), vw: innerWidth };
});

async function page(cfg) {
  const p = await (await browser.newContext(cfg)).newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(base + '/');
  await p.waitForSelector('#grid .cell');
  const id = await p.$eval('#grid .cell', (c) => c.dataset.id);
  return { p, id };
}
const go = async (p, hash) => { await p.goto(base + '/' + hash); await p.waitForFunction(() => !document.querySelector('#srvload').classList.contains('hidden') && document.querySelector('#srvload').dataset.fit, null, { timeout: 15000 }); await p.waitForTimeout(400); };

// ---- phone (Pixel 7): viewer all of it, editor at least without the values, next to the back arrow
{
  const { p, id } = await page(devices['Pixel 7']);
  await go(p, `#/view/${id}`);
  let s = await look(p);
  ok(s.shown && s.fit === 'rings' && !s.spill && s.w <= 32, `phone viewer: the rings (${JSON.stringify(s)})`);
  ok(s.x >= s.backRight && s.x - s.backRight < 20, 'phone viewer: right next to the back arrow');
  ok(await p.isVisible('.sl-rings') && !(await p.isVisible('#sl-cpu')) && !(await p.isVisible('.sl-bar')), 'rings, no numbers');
  const dash = await p.$eval('#slr-cpu', (c) => c.style.strokeDasharray);
  ok(/^[\d.]+,? 100(px)?$/.test(dash) && await p.$eval('#slr-ram', (c) => parseFloat(c.style.strokeDasharray) > 0), `the rings show the load (CPU ${dash})`);
  ok(!(await p.isVisible('#slr-gpu')), 'no graphics card: no GPU ring');
  await p.screenshot({ path: `${out}/srvmeter-phone-viewer.png`, clip: { x: 0, y: 0, width: s.vw, height: 60 } });
  await p.tap('#srvload');
  ok(/Darkroom: CPU/.test(await p.textContent('#toast')), 'tapping it: the details');
  await go(p, `#/edit/${id}`);
  s = await look(p);
  ok(s.shown && s.fit === 'rings' && !s.spill, `phone editor: the rings, nothing overlaps (${s.fit})`);
  await p.screenshot({ path: `${out}/srvmeter-phone-editor.png`, clip: { x: 0, y: 0, width: s.vw, height: 60 } });
  // an edit: "Verwerfen" comes into the bar - the meter makes room
  // (the AI automatic runs on opening the editor; if not, a tap on Auto)
  await p.waitForSelector('#btn-discard:not(.hidden)', { timeout: 15000 }).catch(() => p.tap('#m-bar [data-act=auto]'));
  await p.waitForSelector('#btn-discard:not(.hidden)', { timeout: 20000 });
  await p.waitForTimeout(500);
  s = await look(p);
  ok(!s.spill && s.fit === 'rings', `phone editor with "Verwerfen" in the bar: rings still, nothing overlaps (${s.fit})`);
  await p.screenshot({ path: `${out}/srvmeter-phone-editor-edited.png`, clip: { x: 0, y: 0, width: s.vw, height: 60 } });
  await go(p, '#/');
  s = await look(p);
  ok(s.shown && s.fit === 'full' && !s.spill && await p.isVisible('#sl-cpu'), 'phone library: unchanged, bars with values');
}

// ---- small phone (iPhone SE, 320 px): still the bars; the install button does not push out of the bar
{
  const { p, id } = await page(devices['iPhone SE']);
  for (const v of ['view', 'edit']) {
    await go(p, `#/${v}/${id}`);
    const s = await look(p);
    ok(!s.spill && s.right <= s.vw && s.shown && s.fit === 'rings', `small phone ${v}: the rings fit too (${s.fit}), nothing spills`);
  }
  await go(p, `#/view/${id}`);
  ok(!(await p.isVisible('#btn-install')), 'small phone viewer: no install button in the bar');
}

// ---- desktop: a narrow window no longer hides it where there is room; it never pushes the tools into the tabs
{
  const { p, id } = await page({ viewport: { width: 1000, height: 800 } });
  await go(p, `#/view/${id}`);
  let s = await look(p);
  ok(s.shown && s.fit !== 'off' && !s.spill, `desktop 1000 px viewer: shown (${s.fit})`);
  await go(p, `#/edit/${id}`);
  await p.waitForSelector('#btn-discard:not(.hidden)', { timeout: 10000 }).catch(() => p.click('#ah-btn'));
  await p.waitForSelector('#btn-discard:not(.hidden)', { timeout: 20000 });
  await p.waitForTimeout(500);
  s = await look(p);
  ok(!s.spill, `desktop 1000 px editor with "Verwerfen": the tools do not run into the tabs (meter ${s.fit})`);
  await p.setViewportSize({ width: 1900, height: 900 });
  await p.waitForTimeout(500);
  s = await look(p);
  ok(s.shown && s.fit !== 'off' && !s.spill, `wider window: the meter again (${s.fit})`);
  await go(p, `#/view/${id}`);
  s = await look(p);
  ok(s.fit === 'full' && !s.spill, `wide viewer: the whole meter (${s.fit})`);
  await p.setViewportSize({ width: 1000, height: 800 });
  await p.waitForTimeout(500);
  s = await look(p);
  ok(s.fit !== 'full' && !s.spill, `narrower again: smaller again (${s.fit})`);
}
ok(errs.length === 0, `no page errors ${JSON.stringify(errs)}`);
await browser.close();
