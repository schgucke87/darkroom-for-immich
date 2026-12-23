// Tool "Doppelte Fotos": the same shot as different files (saved again, smaller, another time zone)
// is found by capture time and picture; burst photos are never "sure"; the better file is suggested,
// takes over albums, favourite, rating … and the copy goes to the trash - only after confirming.
// Locked: drafts, stacks. "Keine Duplikate" is remembered. Needs a fresh mock.
// Usage: node tests/duplicates.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const put = (path, json, method = 'PUT') => fetch(mock + path, { method, headers: H, body: JSON.stringify(json) });
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
const api = async (path, json) => { const r = await fetch(base + path, json === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }); return { status: r.status, body: await r.json() }; };
const errs = [];
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');

// a scene from a seed; dx moves one thing in it (the next photo of a burst)
const jpeg = (seed, { q = 0.95, k = 1, dx = 0, light = 1, type = 'image/jpeg' } = {}) => page.evaluate(async ([seed, q, k, dx, light, type]) => {
  let s = seed * 7919; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 1200); g.addColorStop(0, `hsl(${rnd() * 360} 50% 70%)`); g.addColorStop(1, `hsl(${rnd() * 360} 40% 25%)`);
  x.fillStyle = g; x.fillRect(0, 0, 1600, 1200);
  for (let i = 0; i < 60; i++) { x.fillStyle = `hsl(${rnd() * 360} 60% ${20 + rnd() * 60}%)`; x.fillRect(rnd() * 1500, rnd() * 1100, 20 + rnd() * 200, 20 + rnd() * 150); }
  x.fillStyle = '#fff'; x.beginPath(); x.arc(700 + dx, 600, 60, 0, 7); x.fill();
  const o = document.createElement('canvas'); o.width = 1600 * k; o.height = 1200 * k;
  const y = o.getContext('2d'); y.imageSmoothingQuality = 'high'; y.filter = `brightness(${light})`; y.drawImage(c, 0, 0, o.width, o.height);
  const b = await new Promise((r) => o.toBlob(r, type, q));
  return Array.from(new Uint8Array(await b.arrayBuffer()));
}, [seed, q, k, dx, light, type]);
const id = {};
const upload = async (name, bytes, t) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([Uint8Array.from(bytes)]), name);
  fd.append('fileCreatedAt', t); fd.append('fileModifiedAt', t); fd.append('filename', name);
  id[name] = (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const T = (h, s = '06') => `2005-09-03T${h}:51:${s}.000Z`;
await upload('FIL1.jpg', await jpeg(1), T('09'));                       // the original …
await upload('IMG_0078.jpg', await jpeg(1, { q: 0.6 }), T('09'));       // … saved again
await upload('WhatsBig.jpg', await jpeg(2, { q: 0.8 }), T('10'));       // bigger
await upload('WhatsSmall.jpg', await jpeg(2, { q: 0.97, k: 0.5 }), T('10')); // smaller, though finer
await upload('BURST_0001.jpg', await jpeg(3), T('11'));                 // burst, moved a little
await upload('BURST_0002.jpg', await jpeg(3, { dx: 25 }), T('11'));
await upload('SERIE_0001.jpg', await jpeg(4), T('12'));                 // burst of a still scene
await upload('SERIE_0002.jpg', await jpeg(4, { q: 0.9 }), T('12'));
await upload('ZONE_A.jpg', await jpeg(5), T('13', '10'));               // two hours apart
await upload('ZONE_B.jpg', await jpeg(5, { q: 0.7 }), T('15', '10'));
await upload('OTHER_A.jpg', await jpeg(6), T('17'));                    // the same second, another picture
await upload('OTHER_B.jpg', await jpeg(7), T('17'));
await upload('DRAFT_A.jpg', await jpeg(8), T('18'));                    // the copy has a draft
await upload('DRAFT_B.jpg', await jpeg(8, { q: 0.5 }), T('18'));
await upload('STACK_A.jpg', await jpeg(9), T('19'));                    // the copy lies in a stack
await upload('STACK_B.jpg', await jpeg(9, { q: 0.5 }), T('19'));
await upload('STACK_B2.jpg', await jpeg(10), T('20'));
await upload('SUB_A.jpg', await jpeg(15), T('08'));                     // the worse one is not on top of its stack
await upload('SUB_B.jpg', await jpeg(15, { q: 0.5 }), T('08'));
await upload('SUB_TOP.jpg', await jpeg(16), T('08', '30'));
await put('/api/stacks', { assetIds: [id['SUB_TOP.jpg'], id['SUB_B.jpg']] }, 'POST');
await upload('TWO_A.jpg', await jpeg(12), T('22'));                     // both in a stack of their own
await upload('TWO_B.jpg', await jpeg(12, { q: 0.5 }), T('22'));
await upload('TWO_A2.jpg', await jpeg(13), T('22', '40'));
await upload('TWO_B2.jpg', await jpeg(14), T('22', '50'));
await put('/api/stacks', { assetIds: [id['TWO_A.jpg'], id['TWO_A2.jpg']] }, 'POST');
await put('/api/stacks', { assetIds: [id['TWO_B.jpg'], id['TWO_B2.jpg']] }, 'POST');
await upload('LIGHT_A.jpg', await jpeg(11), T('21'));                   // edited: brighter
await upload('LIGHT_B.jpg', await jpeg(11, { light: 1.3 }), T('21'));
await put('/api/stacks', { assetIds: [id['STACK_B.jpg'], id['STACK_B2.jpg']] }, 'POST');
await put('/api/albums', { albumName: 'Weihnachten', assetIds: [id['STACK_B.jpg']] }, 'POST');
await put('/api/albums', { albumName: 'Unten', assetIds: [id['SUB_A.jpg']] }, 'POST');
await put('/api/albums', { albumName: 'Sommer', assetIds: [id['IMG_0078.jpg']] }, 'POST');
await put('/api/albums', { albumName: 'Haus', assetIds: [id['IMG_0078.jpg'], id['FIL1.jpg']] }, 'POST');
await put(`/api/assets/${id['IMG_0078.jpg']}`, { rating: 4, description: 'Am See', latitude: 48.1, longitude: 11.5 });
await put(`/api/assets/${id['FIL1.jpg']}`, { isFavorite: true });
const before = Object.values((await state()).assets).filter((a) => a.isTrashed).length;
const dr = await fetch(`${base}/api/draft/${id['DRAFT_B.jpg']}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { exposure: 1 } }) });
ok(dr.ok, 'draft for the test ' + dr.status);

// ---- scan
await page.goto(base + '/#/tools/duplicates');
await page.waitForSelector('#dup-scan');
await page.click('#dup-scan');
ok(await until(async () => { const d = (await api('/api/duplicates')).body.scan; return !d.running && d.scannedAt; }), 'scan finished');
let scan = (await api('/api/duplicates')).body.scan;
const nameOf = Object.fromEntries(Object.entries(id).map(([n, i]) => [i, n]));
const groups = (st) => scan.items.filter((i) => i.status === st).map((i) => i.assets.map((x) => (x.id === i.keep ? '+' : '') + nameOf[x.id]).join(' ')).sort();
const sure = groups('sure'), unsure = groups('unsure');
ok(sure.join('|') === '+FIL1.jpg IMG_0078.jpg|+TWO_A.jpg TWO_B.jpg|+WhatsBig.jpg WhatsSmall.jpg', 'sure: ' + sure.join(' | '));
ok(unsure.length === 7 && ['+SUB_A', '+DRAFT_B', '+STACK_A', 'BURST', 'SERIE', 'ZONE', 'LIGHT'].every((n) => unsure.some((u) => u.includes(n))), 'unsure: ' + unsure.join(' | '));
ok(![...sure, ...unsure].some((g) => /OTHER/.test(g)), 'another picture in the same second: not listed');
const find = (n) => scan.items.find((i) => i.assets.some((x) => x.id === id[n]));
ok(find('SERIE_0001.jpg').assets[1].cmp.why === 'burst', 'running numbers: burst');
ok(find('ZONE_A.jpg').assets[1].cmp.hours === 2, 'time zone: 2 hours');
ok((await api('/api/tasks')).body.some?.((t) => /Doppelte Fotos/.test(t.title || t.name || JSON.stringify(t))) || /Doppelte Fotos/.test(JSON.stringify((await api('/api/tasks')).body)), 'in the task list');

// ---- the list
await page.waitForSelector('.dup-row');
ok(await page.locator('.dup-row').count() === 3, 'three sure groups shown');
const row = (n) => page.locator('.dup-row', { has: page.locator(`[data-id="${id[n]}"]`) });
ok(/bleibt/.test(await row('FIL1.jpg').locator(`[data-id="${id['FIL1.jpg']}"] .dup-mark`).textContent()), 'the original is marked to stay');
ok(/Album: Sommer, Haus|Album: Haus, Sommer/.test(await row('FIL1.jpg').textContent()), 'albums of the copy shown');
ok(/stärker komprimiert/.test(await row('FIL1.jpg').textContent()), 'reason: compressed more');
ok(/kleiner/.test(await row('WhatsBig.jpg').textContent()), 'reason: smaller');
ok(/^2 Kopien/.test(await page.textContent('#dup-go')), 'all sure ones are ticked: ' + await page.textContent('#dup-go'));
await page.waitForTimeout(400);
await page.screenshot({ path: out + '/dup-list.png' });
// ---- reasons, all / none
const cats = () => page.$$eval('#dup-cat option', (o) => o.map((x) => x.value).join());
ok(await cats() === ',small,quant,lock', 'reasons of the sure ones: ' + await cats());
await page.click('#dup-none');
ok(await page.isDisabled('#dup-go') && await page.locator('.dup-row input:checked').count() === 0, '"Keine auswählen": nothing ticked, nothing to do');
await page.selectOption('#dup-cat', 'small');
ok(await page.locator('.dup-row').count() === 1 && await row('WhatsBig.jpg').count() === 1, 'one reason only');
await page.click('#dup-all');
ok(/^1 Kopie /.test(await page.textContent('#dup-go')), '"Alle auswählen" only takes what the filter shows');
await page.selectOption('#dup-cat', 'quant');
await page.click('#dup-go');
ok(/1 Paar zeigt der Filter gerade nicht/.test(await page.textContent('#modal-box')), 'the question names ticked ones outside the filter');
await page.click('.actions button:has-text("Abbrechen")');
await page.selectOption('#dup-cat', '');
await page.click('#dup-all');
ok(/^2 Kopien/.test(await page.textContent('#dup-go')), 'all again');
await page.click('[data-tab=unsure]');
const cats2 = (await cats()).split(',');
ok(['time', 'burst', 'other', 'better', 'swap'].every((c) => cats2.includes(c)), 'reasons to check: ' + cats2.join());
ok(await page.locator('.dup-row input:checked').count() === 0, 'nothing ticked under "Prüfen"');
await page.waitForTimeout(400);
await page.screenshot({ path: out + '/dup-unsure.png' });
await row('SERIE_0001.jpg').locator('.dup-no').click();
ok(await until(async () => await page.locator('.dup-row').count() === 6), '"Keine Duplikate" takes it off the list');
// the draft: keep the other one, then the drafted copy is locked
await row('DRAFT_A.jpg').locator(`[data-id="${id['DRAFT_A.jpg']}"]`).click();
ok(/Entwurf/.test(await row('DRAFT_A.jpg').textContent()) && await row('DRAFT_A.jpg').locator('input').isDisabled(), 'a photo with a draft cannot go');
await row('STACK_A.jpg').locator('input').click();
ok(/^3 Kopien/.test(await page.textContent('#dup-go')), 'ticked one more: ' + await page.textContent('#dup-go'));
ok(/nimmt dort seinen Platz ein/.test(await row('STACK_A.jpg').textContent()), 'says that it takes the place in the stack');
await row('STACK_A.jpg').scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
await page.screenshot({ path: out + '/dup-swap.png' });
await row('STACK_A.jpg').locator(`[data-id="${id['STACK_B.jpg']}"]`).click();
ok(/^3 Kopien/.test(await page.textContent('#dup-go')) && !/nimmt dort/.test(await row('STACK_A.jpg').textContent()), 'the other way round: no exchange');
await row('STACK_A.jpg').locator(`[data-id="${id['STACK_A.jpg']}"]`).click();
await row('DRAFT_A.jpg').locator(`[data-id="${id['DRAFT_B.jpg']}"]`).click();
await page.click('#dup-all');
ok(!(await row('DRAFT_A.jpg').locator('input').isChecked()) && await row('STACK_A.jpg').locator('input').isChecked(), '"Alle auswählen" leaves out what would lose the better file');
await page.click('#dup-none');
await row('STACK_A.jpg').locator('input').click();
await page.click('[data-tab=sure]');

// ---- not without confirming, and only what was found together
const trashed = async () => Object.values((await state()).assets).filter((a) => a.isTrashed).length - before;
await page.click('#dup-go');
await page.waitForSelector('#dup-confirm');
await page.screenshot({ path: out + '/dup-confirm.png' });
await page.click('.actions button:has-text("Abbrechen")');
ok(await trashed() === 0, 'cancelled: nothing deleted');
ok((await api('/api/duplicates/fix', { groups: [{ keep: id['FIL1.jpg'], trash: [id['OTHER_A.jpg']] }] })).status === 400, 'photos not found together refused');
await api('/api/duplicates/fix', { groups: [{ keep: id['DRAFT_A.jpg'], trash: [id['DRAFT_B.jpg']] }, { keep: id['TWO_A.jpg'], trash: [id['TWO_B.jpg']] }] });
await until(async () => !(await api('/api/duplicates')).body.fix.running);
const f = (await api('/api/duplicates')).body.fix;
ok(f.trashed === 0 && f.failed.length === 2 && await trashed() === 0, 'server refuses drafts and stacks too: ' + f.failed.map((x) => x.error).join(' / '));

// ---- clean up
await page.click('#dup-go');
await page.click('#dup-confirm');
ok(await until(async () => await trashed() === 3), 'three copies in the trash');
await until(async () => !(await api('/api/duplicates')).body.fix.running);
const a = (await state()).assets;
ok(a[id['IMG_0078.jpg']].isTrashed && a[id['WhatsSmall.jpg']].isTrashed && !a[id['FIL1.jpg']].isTrashed && !a[id['WhatsBig.jpg']].isTrashed, 'the right ones');
const kept = a[id['FIL1.jpg']];
ok([...kept.albums].sort().join() === 'Haus,Sommer', 'albums taken over: ' + kept.albums.join());
ok(kept.isFavorite, 'still a favourite although the copy was none');
ok(kept.exifInfo.rating === 4 && kept.exifInfo.description === 'Am See' && kept.exifInfo.latitude === 48.1, 'rating, description, place taken over');
const s2 = await state(), sk = Object.values(s2.stacks).find((x) => x.assets.includes(id['STACK_B2.jpg']));
ok(a[id['STACK_B.jpg']].isTrashed && sk.primaryAssetId === id['STACK_A.jpg'] && Object.keys(s2.stacks).length === 4, 'exchanged: the better file is on top of the stack');
ok(a[id['STACK_A.jpg']].albums.join() === 'Weihnachten', 'and in the album of the other');
ok(await until(async () => await page.locator('.dup-row').count() === 1), 'done ones are off the list');

// ---- again: remembered, nothing new to compare
await page.click('#dup-scan');
await until(async () => { const d = (await api('/api/duplicates')).body.scan; return !d.running && d.scannedAt !== scan.scannedAt; });
scan = (await api('/api/duplicates')).body.scan;
ok(scan.compared === 0 && !find('SERIE_0001.jpg') && !find('FIL1.jpg') && scan.items.length === 6, `second run: ${scan.items.length} groups, ignored one stays away`);

// ---- stopping ends the run, the list stays usable
await api('/api/duplicates/scan', {}); await api('/api/duplicates/stop', {});
ok(await until(async () => !(await api('/api/duplicates')).body.scan.running) && !(await api('/api/duplicates')).body.scan.error, 'stopped');
await api('/api/duplicates/scan', {});
await until(async () => !(await api('/api/duplicates')).body.scan.running);
ok((await api('/api/duplicates')).body.scan.items.length === 6, 'and searched again');
await api('/api/duplicates/fix', { groups: [{ keep: id['SUB_A.jpg'], trash: [id['SUB_B.jpg']] }] });
await until(async () => !(await api('/api/duplicates')).body.fix.running);
{
  const s = await state(), k = Object.values(s.stacks).find((x) => x.assets.includes(id['SUB_A.jpg']));
  ok(k?.primaryAssetId === id['SUB_TOP.jpg'] && s.assets[id['SUB_B.jpg']].isTrashed, 'exchanged below the top: the top photo stays on top');
  ok(s.assets[id['SUB_TOP.jpg']].albums.join() === 'Unten' && !s.assets[id['SUB_A.jpg']].albums.length, 'and only the top one is in the album');
}

// ---- another tool and back while something runs: the progress goes on (all tools with a search)
for (const [tool, path] of [['duplicates', '/api/duplicates'], ['fakeraw', '/api/fakeraw'], ['rotation', '/api/rotation'], ['import', '/api/import']]) {
  let n = 0;
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => errs.push(e.message));
  await p.route((u) => u.pathname === path, async (r) => {
    const res = await r.fetch(), d = await res.json();
    Object.assign(d.scan, { running: true, phase: 'Test', done: ++n, total: 1000 });
    await r.fulfill({ response: res, json: d });
  });
  await p.goto(`${base}/#/tools/${tool}`);
  await until(async () => n >= 2);
  await p.evaluate(() => { location.hash = '#/tools/stackalbums'; });
  await p.waitForTimeout(1500);
  const left = n;
  await p.evaluate((t) => { location.hash = `#/tools/${t}`; }, tool);
  ok(await until(async () => n >= left + 2, 5000), `${tool}: progress goes on after coming back (${left} -> ${n})`);
  await p.close();
}

// ---- a long list: more on demand, "Keine" also takes those further down
{
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => errs.push(e.message));
  await p.route((u) => u.pathname === '/api/duplicates', async (r) => {
    const res = await r.fetch(), d = await res.json();
    const mk = (i, s) => ({ id: `${s}${i}`, name: `IMG_${i}${s === 'b' ? ' (1)' : ''}.jpg`, ext: 'jpg', w: 100, h: 100, size: 1000, albums: [], cmp: { why: i % 2 ? null : 'differs', block: 30, shift: 2 } });
    d.scan.items = Array.from({ length: 900 }, (_, i) => ({ status: i % 2 ? 'sure' : 'unsure', keep: `a${i}`, time: '2020-01-01T10:00:00', assets: [mk(i, 'a'), mk(i, 'b')] }));
    await r.fulfill({ response: res, json: d });
  });
  await p.goto(base + '/#/tools/duplicates');
  await p.waitForSelector('#dup-more');
  ok(await p.locator('.dup-row').count() === 200 && /^450 Kopien/.test(await p.textContent('#dup-go')), 'long list: 200 shown, all 450 ticked');
  await p.click('#dup-more'); await p.click('#dup-more');
  ok(await p.locator('.dup-row').count() === 450 && !(await p.$('#dup-more')), 'the rest on demand');
  await p.click('#dup-none');
  await p.locator('.dup-row input').first().click();
  ok(/^1 Kopie /.test(await p.textContent('#dup-go')), 'none, then one: only that');
  await p.screenshot({ path: out + '/dup-long.png' });
  await p.click('[data-tab=unsure]');
  ok(/Gleicher Dateiname.*450/.test(await p.textContent('#dup-cat option[value=name]')), 'IMG_1 and IMG_1 (1): the same name');
  await p.close();
}

// ---- phone
const ph = await (await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })).newPage();
ph.on('pageerror', (e) => errs.push(e.message));
await ph.goto(base + '/#/tools/duplicates');
await ph.click('[data-tab=unsure]');
await ph.waitForSelector('.dup-row');
await ph.waitForTimeout(400);
ok(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.dup-card')].every((c) => c.getBoundingClientRect().right <= innerWidth)), 'phone: fits the width');
await ph.locator('.dup-row').first().scrollIntoViewIfNeeded();
await ph.screenshot({ path: out + '/dup-phone.png' });
ok(!errs.length, 'no page errors ' + errs.join());
await browser.close();
