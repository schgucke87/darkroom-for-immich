// "Entrauschte DNGs": finds the DNGs of the KI-Entrauschen, converts an uncompressed one; it takes the
// old one's place (stack, album, favourite, rating, tags, draft, version), which goes to the trash.
// Needs a fresh mock, exiftool and PYTHON (with the app's packages).  Usage: node tests/dngsize.mjs <outdir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const call = async (p, method = 'GET', json) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: json && JSON.stringify(json) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const mcall = async (p, method, json) => (await fetch(mock + p, { method, headers: H, body: JSON.stringify(json) })).json().catch(() => null);

// ---- three uncompressed DNGs as Darkroom wrote them, one of another program
execFileSync(process.env.PYTHON || 'python3', ['-c', `
import sys, struct, subprocess, numpy as np
from app import merge as MG
y, x = np.mgrid[0:700, 0:1050].astype(np.float32)
def old(d):  # without preview, as before (the SubIFDs entry becomes an unknown tag)
    d = bytearray(d); at = struct.unpack_from("<I", d, 4)[0]
    for k in range(struct.unpack_from("<H", d, at)[0]):
        if struct.unpack_from("<H", d, at + 2 + 12 * k)[0] == 330: struct.pack_into("<H", d, at + 2 + 12 * k, 331)
    return d
for n in range(5):
    im = np.stack([x / 1050, y / 700, 1 - x / 1050], -1) ** 2.2 * .7 + .003 + np.random.default_rng(n).normal(0, .001, (700, 1050, 3)).astype(np.float32)
    p = f"{sys.argv[1]}/nr{n}.dng"
    open(p, "wb").write(MG.write_dng(np.clip(im, 0, None), camera_model="Other" if n == 3 else MG.CAMERA_MODEL, mode="small" if n == 4 else None))
    subprocess.run(["exiftool", "-q", "-overwrite_original", "-Make=Canon", "-Model=TestCam", "-ISO=6400", p], check=True)
    d = old(open(p, "rb").read()); open(p, "wb").write(d)
`, out], { cwd: new URL('..', import.meta.url).pathname });
const s0 = await state(), src = Object.values(s0.assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
const up = async (n, name) => {
  const fd = new FormData();
  fd.append('assetData', new Blob([readFileSync(`${out}/nr${n}.dng`)]), name);
  for (const k of ['fileCreatedAt', 'fileModifiedAt']) fd.append(k, `2023-05-0${n + 1}T10:00:00.000Z`);
  fd.append('filename', name);
  fd.append('metadata', JSON.stringify([{ key: 'darkroom', value: { merged: { kind: 'denoise', sources: [src.id], options: { strength: 50 } } } }]));
  return (await (await fetch(`${mock}/api/assets`, { method: 'POST', headers: { 'x-api-key': 'test-key' }, body: fd })).json()).id;
};
const a = await up(0, 'IMG_0001-Enhanced-NR.dng'), b = await up(1, 'B-Enhanced-NR.dng'), c = await up(2, 'C-Enhanced-NR.dng'), other = await up(3, 'D-Enhanced-NR.dng');
const alb = (await (await fetch(`${mock}/api/albums`, { headers: H })).json())[0];
await mcall('/api/stacks', 'POST', { assetIds: [a, src.id] });
await mcall(`/api/assets/${a}`, 'PUT', { isFavorite: true, rating: 4, description: 'Nacht' });
await mcall(`/api/albums/${alb.id}/assets`, 'PUT', { ids: [a] });
const ver = (await call(`/api/export/${b}`, 'POST', { recipe: { exposure: 0.3 }, mode: 'duplicate' })).body;
ok(ver?.editId, 'a version of the second one saved');
await call(`/api/draft/${a}`, 'PUT', { recipe: { exposure: 0.7 } });
const draft = async (id) => (await call(`/api/asset/${id}`)).body?.draft?.exposure;
ok(await draft(a) === 0.7, 'a draft waits on the first one');

// ---- the tool
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(base + '/#/tools/dngsize');
await page.click('#dng-scan');
await page.waitForSelector('.fr-row[data-id]', { timeout: 20000 });
await page.waitForFunction(() => /Neu suchen/.test(document.querySelector('#dng-scan').textContent));
const rows = () => page.$$eval('.fr-row[data-id]', (r) => r.map((x) => x.dataset.id));
ok((await rows()).sort().join() === [a, b, c].sort().join(), 'finds Darkroom\'s three, not the other program\'s');
ok(await page.inputValue('#dng-mode') === 'compact', 'preselected: the kind from the settings');
ok(/3 × Unkomprimiert/.test(await page.textContent('#dng-kinds')), 'overview: ' + await page.textContent('#dng-kinds'));
ok(await page.isDisabled('#dng-go'), 'nothing is selected at first');
await page.selectOption('#dng-mode', 'small');
await page.click('#dng-all');
ok(/^3 /.test(await page.textContent('#dng-go')), 'all at once');
await page.click('#dng-all');
await page.click(`.fr-row[data-id="${a}"]`); await page.click(`.fr-row[data-id="${b}"]`);
ok(/→ etwa/.test(await page.textContent('#dng-sum')), 'sizes before and after: ' + await page.textContent('#dng-sum'));
await page.screenshot({ path: `${out}/dngsize.png` });
const before = await state();
await page.click('#dng-go');
await page.click('#confirm-go');
await page.waitForFunction(() => document.querySelectorAll('.fr-row[data-id]').length === 1 && !document.querySelector('#dng-stop'), null, { timeout: 60000 });
const fix = (await call('/api/dngsize')).body.fix;
ok(fix.converted === 2 && !fix.failed.length && !fix.warnings.length && fix.after < fix.before / 4, 'converted: ' + JSON.stringify(fix));
const s = await state();
const nu = Object.values(s.assets).find((x) => x.originalFileName === 'IMG_0001-Enhanced-NR.dng' && !x.isTrashed), nb = Object.values(s.assets).find((x) => x.originalFileName === 'B-Enhanced-NR.dng' && !x.isTrashed);
ok(nu && nu.id !== a && s.assets[a].isTrashed && s.assets[b].isTrashed, 'new files under the same name, the old ones in the trash');
ok(!s.assets[c].isTrashed && !s.assets[other].isTrashed && !s.assets[src.id].isTrashed, 'nothing else was touched');
const stack = Object.values(s.stacks).find((x) => x.assets.includes(nu.id));
ok(stack?.primaryAssetId === nu.id && stack.assets.includes(src.id), 'on top of the stack with the original');
ok(nu.isFavorite && nu.exifInfo.rating === 4 && nu.exifInfo.description === 'Nacht' && nu.albums.includes(alb.albumName) && nu.fileCreatedAt === before.assets[a].fileCreatedAt, 'favourite, rating, description, album, date');
ok(s.meta[`${nu.id}:darkroom`]?.merged?.sources?.[0] === src.id && s.meta[`${nu.id}:darkroom`]?.repacked?.mode === 'small', 'still known as denoised');
ok(await draft(nu.id) === 0.7, 'the draft moved along');
ok(s.meta[`${ver.editId}:darkroom`]?.sourceId === nb.id, 'the version belongs to the new file');
const file = `${out}/new.dng`;
(await import('node:fs')).writeFileSync(file, Buffer.from(await (await fetch(`${mock}/api/assets/${nu.id}/original`, { headers: H })).arrayBuffer()));
const ex = JSON.parse(execFileSync('exiftool', ['-j', '-Model', '-ISO', '-Compression', file]))[0];
ok(ex.Model === 'TestCam' && ex.ISO === 6400 && /JPEG/.test(ex.Compression), 'camera data in the new file ' + JSON.stringify(ex));
await page.goto(`${base}/#/edit/${nu.id}`);
await page.waitForFunction((id) => window.__darkroom?.px && window.__darkroom.id === id, nu.id, { timeout: 60000 });
ok(await page.evaluate(() => window.__darkroom.mode) === 'raw', 'opens in the editor as RAW');

// ---- only downwards, only what was found
ok((await call('/api/dngsize/convert', 'POST', { mode: 'compact', ids: [nu.id] })).status === 400, 'small → compact is refused');
ok((await call('/api/dngsize/convert', 'POST', { mode: 'small', ids: [other] })).status === 400, 'a file that was not found is refused');
const tasks = (await call('/api/tasks')).body.tasks.find((t) => t.key === 'dng-fix');
ok(tasks?.state === 'done' && tasks.tool === 'dngsize', 'in the task list: ' + tasks?.text);

// ---- small already, but without a preview (shown far too bright by Immich): gets one, its data stay
const e = await up(4, 'E-Enhanced-NR.dng');
await page.goto(base + '/#/tools/dngsize');
await page.waitForSelector('#dng-scan:not([disabled])');
await page.click('#dng-scan');
await page.waitForSelector(`.fr-row[data-id="${e}"]`, { timeout: 20000 });
await page.waitForSelector('#dng-scan:not([disabled])');
ok(!(await rows()).includes(nu.id) && /ohne Vorschau/.test(await page.textContent(`.fr-row[data-id="${e}"]`)), 'a small one without preview is offered, converted ones are not');
await page.click(`.fr-row[data-id="${e}"]`);
await page.screenshot({ path: `${out}/dngsize-preview.png` });
await page.click('#dng-go');
await page.click('#confirm-go');
await page.waitForFunction((i) => !document.querySelector(`.fr-row[data-id="${i}"]`) && !document.querySelector('#dng-stop'), e, { timeout: 60000 });
const ne = Object.values((await state()).assets).find((x) => x.originalFileName === 'E-Enhanced-NR.dng' && !x.isTrashed);
(await import('node:fs')).writeFileSync(file, Buffer.from(await (await fetch(`${mock}/api/assets/${ne.id}/original`, { headers: H })).arrayBuffer()));
ok(ne.id !== e && execFileSync('exiftool', ['-b', '-PreviewImage', file]).length > 10000, 'its new file has a preview');

// ---- shown is the picture from inside the DNG, not the one Immich develops (brightened); older ones: Immich's
const pic = (id, size, from = base + '/api/thumb/') => page.evaluate(async (u) => {
  const r = await fetch(u); if (!r.ok) return null;
  const b = await createImageBitmap(await r.blob()), c = new OffscreenCanvas(3, 2).getContext('2d');
  c.drawImage(b, 0, 0, 3, 2);
  return { w: b.width, h: b.height, px: [...c.getImageData(0, 0, 3, 2).data].filter((_, i) => i % 4 < 3) };
}, `${from}${id}?size=${size}`);
const inside = await page.evaluate(async (b64) => {
  const b = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + b64)).blob()), c = new OffscreenCanvas(3, 2).getContext('2d');
  c.drawImage(b, 0, 0, 3, 2);
  return [...c.getImageData(0, 0, 3, 2).data].filter((_, i) => i % 4 < 3);
}, execFileSync('exiftool', ['-b', '-PreviewImage', file]).toString('base64')).catch(() => null);
const far = (v) => Math.max(...v.map((x, i) => Math.abs(x - inside[i])));
for (const [size, w] of [['thumbnail', 600], ['preview', 1050], ['fullsize', 1050]]) {
  const v = await pic(ne.id, size);
  ok(inside && v?.w === w && far(v.px) < 12, `${size}: the picture from the DNG (${v?.w}x${v?.h}, off by ${v && far(v.px)})`);
}
const raw = async (u, o) => Buffer.from(await (await fetch(u, o)).arrayBuffer()).toString('base64');
for (const [id, what] of [[other, "another program's DNG"], [src.id, 'a camera RAW']])
  ok(await raw(`${base}/api/thumb/${id}`) === await raw(`${mock}/api/assets/${id}/thumbnail?size=thumbnail`, { headers: H }), `${what}: Immich's picture`);

// ---- phone
const m = await browser.newPage({ viewport: { width: 412, height: 839 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile' });
await m.goto(base + '/#/tools/dngsize');
await m.waitForSelector('.fr-row[data-id]');
ok(await m.isVisible('#dng-all'), 'phone: all can be selected');
ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'phone: nothing sticks out');
await m.screenshot({ path: `${out}/dngsize-phone.png` });
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
