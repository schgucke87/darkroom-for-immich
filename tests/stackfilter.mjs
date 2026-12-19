// Filters and search see the whole stack: a stack counts when any of its photos matches, it is
// shown once, as its top photo (e.g. "RAW" finds a CR2 below a saved JPEG version).
// Usage: node tests/stackfilter.mjs   (fresh mock)
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const st = await (await fetch(mock + '/mock/state', { headers: H })).json();
const by = (n) => Object.values(st.assets).find((a) => a.originalFileName === n);
const cr2 = by('IMG_0001.CR2'), nef = by('DSC_0002.NEF'), jpg = by('PHONE_0003.jpg');

// a saved JPEG version on top of the CR2
const ver = (await post(`/api/export/${cr2.id}`, { recipe: { exposure: 0.3 }, mode: 'duplicate', stack: true, format: 'jpeg', quality: 85 })).editId;
ok(!!ver, 'saved version stacked on the CR2');
const ids = async (filters, extra = {}) => (await post('/api/search', { page: 1, size: 100, filters, ...extra })).items.map((x) => x.id);

const all = await ids({});
ok(all.includes(ver) && !all.includes(cr2.id), 'no filter: the stack as its top photo (the version)');
const raw = await ids({ kind: 'raw' });
ok(raw.includes(ver) && !raw.includes(cr2.id) && raw.includes(nef.id) && !raw.includes(jpg.id), `RAW filter: the stack with the CR2 is there (as its top), the NEF too, not the JPEG (${raw.length})`);
ok(new Set(raw).size === raw.length, 'each stack once');
const item = (await post('/api/search', { page: 1, size: 100, filters: { kind: 'raw' } })).items.find((x) => x.id === ver);
ok(item && item.stack === 2, 'shown with its stack count: ' + (item && item.stack));
const other = await ids({ kind: 'other' });
ok(other.includes(ver) && other.includes(jpg.id) && !other.includes(nef.id), 'not-RAW filter: the stack (JPEG version on top) and the JPEG');
const q = await ids({}, { query: 'IMG_0001' });
ok(q.includes(ver) && !q.includes(cr2.id), 'file name search finds the stack through the CR2');
