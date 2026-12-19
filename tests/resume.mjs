// Background jobs survive a restart / update: saving to Immich, "Auto verbessern" for many photos
// and KI-Entrauschen go on where they stopped, what was done is not done again (a denoised DNG
// that reached Immich is used, not made twice).
// Usage: DATA_DIR=<the app's data dir> RESTART="<command that restarts only the app>" node tests/resume.mjs
// (fresh mock; the mock keeps running while the app restarts)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const post = async (path, body, method = 'POST') => (await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const st0 = await state();
const by = (n) => Object.values(st0.assets).find((a) => a.originalFileName === n && !a.isTrashed);
const cr2 = by('IMG_0001.CR2'), nef = by('DSC_0002.NEF'), jpg = by('PHONE_0003.jpg');
const dngsOf = (st, id) => Object.values(st.assets).filter((a) => !a.isTrashed && st.meta[`${a.id}:darkroom`]?.merged?.kind === 'denoise' && (st.meta[`${a.id}:darkroom`].merged.sources || []).includes(id));

// before the "restart": the NEF already has its denoised DNG (made right before the cut)
const pre = await post('/api/denoise', { ids: [nef.id], strength: 50 });
for (let t = Date.now(); Date.now() - t < 120000 && !dngsOf(await state(), nef.id).length; ) await pause(1000);
ok(dngsOf(await state(), nef.id).length === 1, 'NEF denoised once before');
// a draft waiting to be saved
await post(`/api/draft/${jpg.id}`, { recipe: { exposure: 0.4 } }, 'PUT');

// the queues as they were when the server went down
const dir = `${process.env.DATA_DIR}/jobs`;
fs.mkdirSync(dir, { recursive: true });
execSync(`bash -c 'pkill -f "[u]vicorn app.main:app"; until ! pgrep -f "[u]vicorn app.main:app" >/dev/null; do sleep 0.3; done'`);
fs.writeFileSync(`${dir}/save-queue.json`, JSON.stringify([{ id: jpg.id, format: 'jpeg', quality: 90, stack: true }]));
fs.writeFileSync(`${dir}/auto.json`, JSON.stringify({ auto1: { id: 'auto1', ids: [cr2.id, nef.id, jpg.id], names: {}, done: [cr2.id], failed: [], stop: false, save: false, t: Date.now() / 1000,
  denoised: [], processed: [cr2.id], prof: { id: 'std' }, size: 2048, opts: {} } }));
fs.writeFileSync(`${dir}/denoise.json`, JSON.stringify({ dn1: { ids: [cr2.id, nef.id], opts: { strength: 50, stack: true }, doneSrc: [], newIds: [] } }));
execSync(process.env.RESTART, { stdio: 'ignore', shell: '/bin/bash' });

// after the restart
let tasks = [];
for (let t = Date.now(); Date.now() - t < 240000; await pause(1000)) {
  tasks = (await (await fetch(base + '/api/tasks')).json()).tasks;
  const want = ['auto-auto1', 'merge-dn1'];
  if (want.every((k) => tasks.some((x) => x.key === k && x.state !== 'running')) && !(await (await fetch(base + '/api/batch')).json()).pending) break;
}
const auto = tasks.find((x) => x.key === 'auto-auto1');
ok(auto && auto.state === 'done', 'Auto verbessern went on: ' + (auto && auto.text));
const a = async (id) => (await fetch(`${base}/api/asset/${id}`)).json();
ok(!(await a(cr2.id)).draft, 'the CR2 (done before) not again');
ok((await a(nef.id)).draft, 'the NEF and the JPEG done after the restart');
const st = await state();
ok(dngsOf(st, cr2.id).length === 1, 'KI-Entrauschen went on: the CR2 denoised');
ok(dngsOf(st, nef.id).length === 1, 'the NEF\'s DNG (made before the cut) used, not made twice');
const dn = tasks.find((x) => x.key === 'merge-dn1');
ok(dn && dn.state === 'done', 'denoise task done: ' + (dn && dn.text));
ok((st.meta[`${jpg.id}:darkroom`]?.versions || []).length >= 1, 'the waiting save happened');
ok(!fs.existsSync(`${dir}/auto.json`) && !fs.existsSync(`${dir}/denoise.json`) && !fs.existsSync(`${dir}/save-queue.json`), 'nothing left to resume');
