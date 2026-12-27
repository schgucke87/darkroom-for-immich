// Favourite, stars, description and tags set in Immich on the top of a stack (= a saved version only)
// stay when the photo is saved again or denoised (needs a fresh mock and DENOISE_MODEL).
// Usage: node tests/marks.mjs
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key', 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const asset = async (id) => (await fetch(`${mock}/api/assets/${id}`, { headers: H })).json();
const send = async (url, method, body) => { const r = await fetch(url, { method, headers: H, body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${url} ${r.status} ${await r.text()}`); return r.status === 204 ? null : r.json(); };
const mark = (id, b) => send(`${mock}/api/assets/${id}`, 'PUT', b);
const save = (id, body, exposure) => send(`${base}/api/export/${id}`, 'POST', { recipe: { exposure }, stack: true, ...body });
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const topOf = async (id) => Object.values((await state()).stacks).find((s) => s.assets.includes(id))?.primaryAssetId;

const photo = await byName('PHONE_0003.jpg'), cr2 = await byName('IMG_0001.CR2');
const v1 = (await save(photo.id, { mode: 'duplicate' }, 0.2)).editId;
ok((await topOf(photo.id)) === v1 && !(await asset(v1)).isFavorite, 'version 1 on top, no favourite');
await mark(v1, { isFavorite: true, rating: 4, description: 'Nur an der Version' });
const [tag] = await send(`${mock}/api/tags`, 'PUT', { tags: ['Test/Marke'] });
await send(`${mock}/api/tags/assets`, 'PUT', { tagIds: [tag.id], assetIds: [v1] });

const v2 = (await save(photo.id, { mode: 'duplicate' }, 0.4)).editId;
let a = await asset(v2);
ok(v2 !== v1 && (await topOf(photo.id)) === v2 && a.isFavorite, 'new version: still a favourite');
ok(a.exifInfo.rating === 4 && a.exifInfo.description === 'Nur an der Version' && a.tags.some((t) => t.id === tag.id), 'stars, description and tag too');
const v3 = (await save(photo.id, { mode: 'replace', editId: v2 }, 0.6)).editId;
ok(v3 !== v2 && (await asset(v3)).isFavorite && (await asset(v2)).isTrashed, 'version replaced: still a favourite');
await mark(v3, { isFavorite: false }); await mark(v1, { isFavorite: false });
const v4 = (await save(photo.id, { mode: 'replace', editId: v3 }, 0.8)).editId;
ok(!(await asset(v4)).isFavorite, 'favourite taken away: stays away');

// denoised DNG over a favourite version
const c1 = (await save(cr2.id, { mode: 'duplicate' }, 0.2)).editId;
await mark(c1, { isFavorite: true });
let j = await send(`${base}/api/denoise`, 'POST', { ids: [cr2.id], strength: 50 });
for (let i = 0; i < 240 && !['done', 'error'].includes(j.status); i++) { await new Promise((r) => setTimeout(r, 500)); j = await (await fetch(`${base}/api/merge/${j.id}`)).json(); }
const nr = await byName('IMG_0001-Enhanced-NR.dng');
ok(nr && (await topOf(cr2.id)) === nr.id && (await asset(nr.id)).isFavorite, 'denoised DNG on top: still a favourite ' + j.status);
await mark(c1, { isFavorite: false });
const c2 = (await save(cr2.id, { mode: 'duplicate' }, 0.5)).editId;
ok((await topOf(cr2.id)) === c2 && (await asset(c2)).isFavorite, 'a version over the denoised DNG: still a favourite');

// another photo of a burst on top: its marks are its own
const n1 = await byName('DSC_0002.NEF');
await send(`${mock}/api/stacks`, 'POST', { assetIds: [v4, n1.id] });
await mark(v4, { isFavorite: true });
await mark(n1.id, { isFavorite: false }); // (one in the mock)
const d1 = (await save(n1.id, { mode: 'duplicate' }, 0.2)).editId;
ok(!(await asset(d1)).isFavorite, 'the favourite of another photo in the stack is not taken over');
