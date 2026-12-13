// "Back" from the viewer always leads to the overview the photo was opened from (photos, album),
// whatever happened in between: browsing, editor visits, another photo in the editor, versions,
// reloading, a direct link. Needs a fresh mock.
// Usage: node tests/backnav.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const view = () => page.evaluate(() => document.body.dataset.view);
const viewer = (id) => page.waitForFunction((id) => document.body.dataset.view === 'viewer' && (!id || location.hash === `#/view/${id}`), id, { timeout: 15000 });
const editor = (id) => page.waitForFunction((id) => document.body.dataset.view === 'develop' && window.__darkroom.px && (!id || location.hash === `#/edit/${id}`), id, { timeout: 30000 });
const library = () => page.waitForFunction(() => document.body.dataset.view === 'library', null, { timeout: 10000 });
const back = async () => { await page.tap('#m-back'); await page.waitForTimeout(400); };
const hash = () => page.evaluate(() => location.hash);

await page.goto(base + '/');
await page.waitForSelector('#grid .cell img');
await page.waitForTimeout(1200);
const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));

// 1. browse in the viewer, edit, another photo in the editor, back to its viewer, back -> photos
await page.locator('#grid .cell').nth(0).tap();
await viewer(ids[0]);
await page.keyboard.press('ArrowRight');
await viewer(ids[1]);
await page.tap('#btn-view-edit');
await editor(ids[1]);
await page.keyboard.press('ArrowRight'); // next photo in the editor
await editor(ids[2]);
await back();
await viewer(ids[2]);
ok(true, 'editor (other photo) -> back: its viewer');
await back();
await library();
ok(['', '#/'].includes(await hash()), 'viewer -> back: the photos overview, not the photo before');
// the browser's back gesture from the overview does not lead into the viewer again
await page.goBack().catch(() => {});
await page.waitForTimeout(500);
ok(await view() !== 'viewer' || (await hash()) === '', 'back gesture from the overview: no viewer loop (' + await view() + ' ' + await hash() + ')');
if (await view() !== 'library') { await page.goto(base + '/'); await page.waitForSelector('#grid .cell img'); await page.waitForTimeout(1000); }

// 2. viewer -> edit -> save -> back (viewer of the version) -> back -> photos
await page.locator(`#grid .cell[data-id="${ids[0]}"]`).tap();
await viewer(ids[0]);
await page.tap('#btn-view-edit');
await editor(ids[0]);
await page.evaluate(() => { window.__darkroom.recipe.exposure = 0.4; });
const saved = await page.evaluate(async (id) => (await (await fetch(`/api/export/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { exposure: 0.4 }, mode: 'duplicate' }) })).json()).editId, ids[0]);
ok(!!saved, 'version saved');
await back();
await viewer();
await back();
await library();
ok(['', '#/'].includes(await hash()), 'after editing and saving: back leads to the photos');

// 3. version picker, then edit, back, back -> photos
await page.waitForSelector('#grid .cell img');
await page.waitForTimeout(800);
const cell = await page.evaluate((s) => document.querySelector(`#grid .cell[data-id="${s[0]}"]`) ? s[0] : s[1], [ids[0], saved]);
await page.locator(`#grid .cell[data-id="${cell}"]`).tap();
await viewer(cell);
await page.waitForSelector('#v-vers:not(.hidden) .vv-item');
const other = await page.$eval('#v-vers .vv-item:not(.current)', (b) => b.dataset.id);
await page.tap(`#v-vers .vv-item[data-id="${other}"]`);
await viewer(other);
await page.tap('#btn-view-edit');
await editor();
await back();
await viewer();
await back();
await library();
ok(['', '#/'].includes(await hash()), 'version picker + editor: back leads to the photos');

// 4. reload inside the viewer: back still leads to the photos (and not into a loop)
await page.locator('#grid .cell').nth(1).tap();
await viewer(ids[1]);
await page.keyboard.press('ArrowRight');
await viewer(ids[2]);
await page.reload();
await viewer(ids[2]);
await page.waitForTimeout(800);
await back();
await library();
ok(['', '#/'].includes(await hash()), 'after reloading the viewer: back leads to the photos');

// 5. album -> viewer -> editor -> back -> back -> the album
await page.tap('.m-nav-btn[data-view=albums]');
await page.waitForSelector('#album-grid .album-card');
await page.locator('#album-grid .album-card').first().tap();
await library();
await page.waitForSelector('#grid .cell img');
const album = await hash();
ok(/^#\/album\//.test(album), 'album open');
await page.locator('#grid .cell').first().tap();
await viewer();
await page.tap('#btn-view-edit');
await editor();
await back();
await viewer();
await back();
await library();
ok(await hash() === album, 'album: back leads to the album (' + await hash() + ')');
// "Fotos" from a viewer opened in the album: all photos
await page.locator('#grid .cell').first().tap();
await viewer();
await page.tap('.m-nav-btn[data-view=library]');
await library();
ok(['', '#/'].includes(await hash()), 'Fotos button from an album photo: all photos');

// 6. opened by a direct link: back = photos, and the back gesture there does not return to the viewer
const p2 = await ctx.newPage();
p2.on('pageerror', (e) => errs.push(e.message));
await p2.goto(base + `/#/view/${ids[2]}`);
await p2.waitForFunction(() => document.body.dataset.view === 'viewer');
await p2.waitForTimeout(600);
await p2.tap('#m-back');
await p2.waitForFunction(() => document.body.dataset.view === 'library');
ok(await p2.evaluate(() => ['', '#/'].includes(location.hash)), 'direct link: back leads to the photos');
await p2.goBack().catch(() => {});
await p2.waitForTimeout(500);
ok(await p2.evaluate(() => document.body.dataset.view !== 'viewer'), 'direct link: no way back into the viewer loop');

ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
await browser.close();
