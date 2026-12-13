// Simple video editing: trim, rotate / flip, crop to an aspect ratio, speed,
// sound off and a few colour controls. The preview is the video element itself
// (CSS transform + an SVG colour matrix); the server renders the same with ffmpeg
// and saves the result as a version stacked on the original (the original stays).

const DEF = { start: 0, end: null, rotate: 0, flip: false, mute: false, speed: 1, crop: 'orig', exposure: 0, contrast: 0, saturation: 0, temp: 0, exact: false };
const ASPECT = { orig: null, '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5, '5:4': 5 / 4, '4:3': 4 / 3, '3:4': 3 / 4 };
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const LUMA = [0.2126, 0.7152, 0.0722];

/** out = M·rgb + off - the same formula as app/video.py color_matrix() */
export function videoMatrix(r) {
  const g = 2 ** r.exposure, t = (r.temp / 100) * 0.18;
  const d = [g * (1 + t), g, g * (1 - t)];
  const s = 1 + r.saturation / 100, k = 1 + r.contrast / 100;
  const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => k * ((1 - s) * LUMA[j] + (i === j ? s : 0)) * d[j]));
  return { m, off: 0.5 * (1 - k) };
}
const hasColor = (r) => !!(r.exposure || r.contrast || r.saturation || r.temp);
const needsEncode = (r) => hasColor(r) || r.crop !== 'orig' || !!r.rotate || r.flip || r.speed !== 1 || r.exact;

export function initVideoEditor(ctx) {
  const { $, h, api, toast, fmtDur, onSaved } = ctx;
  const vid = $('#ve-video'), wrap = $('#ve-frame'), stage = $('#ve-stage');
  const VE = { id: null, info: null, recipe: { ...DEF }, base: { ...DEF }, target: null, dur: 0, w: 0, h: 0, job: null, open: false };

  const fmtT = (x) => { x = Math.max(0, x || 0); const m = Math.floor(x / 60), s = x - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
  const end = () => (VE.recipe.end == null ? VE.dur : VE.recipe.end);
  const dirty = () => JSON.stringify(norm(VE.recipe)) !== JSON.stringify(norm(VE.base));
  function norm(r) { return { ...r, end: r.end == null || Math.abs(r.end - VE.dur) < 0.05 ? null : +r.end.toFixed(2), start: +(+r.start).toFixed(2) }; }

  // ------------------------------------------------------------------ open / leave
  async function open(id) {
    VE.open = true;
    if (VE.id === id && VE.info) { layout(); return; }
    VE.id = id; VE.info = null; VE.dur = 0;
    $('#ve-name').textContent = '';
    $('#ve-msg').textContent = 'Video wird geladen…'; $('#ve-msg').classList.remove('hidden');
    renderPanel();
    let info;
    try { info = await api(`/api/video/${id}`); } catch (e) { $('#ve-msg').textContent = 'Video nicht verfügbar: ' + e.message; return; }
    if (VE.id !== id) return;
    if (info.redirect) { VE.pendingVersion = info.version; VE.id = null; window.__replaceHash(`#/video/${info.redirect}`); return; }
    VE.info = info;
    $('#ve-name').textContent = info.asset.name || '';
    const want = VE.pendingVersion || info.editId;
    VE.pendingVersion = null;
    const v = info.versions.find((x) => x.editId === want);
    VE.target = v ? v.editId : null;
    VE.base = { ...DEF, ...(v?.recipe || {}) };
    VE.recipe = { ...VE.base };
    VE.dur = info.asset.duration || 0;
    VE.w = info.asset.w || 16; VE.h = info.asset.h || 9;
    vid.muted = !!VE.recipe.mute;
    vid.src = `/api/video/${id}/play`;
    vid.currentTime = VE.recipe.start || 0;
    if (!info.ffmpeg) toast('ffmpeg fehlt auf dem Server – Videos lassen sich ansehen, aber nicht speichern.', { error: true, ms: 8000 });
    renderPanel(); apply();
  }
  function leave() {
    VE.open = false;
    vid.pause();
  }
  vid.addEventListener('loadedmetadata', () => {
    if (vid.duration && isFinite(vid.duration)) VE.dur = vid.duration;
    if (vid.videoWidth) { VE.w = vid.videoWidth; VE.h = vid.videoHeight; }
    $('#ve-msg').classList.add('hidden');
    if (VE.recipe.end != null && VE.recipe.end > VE.dur) VE.recipe.end = null;
    apply(); renderPanel();
  });
  vid.addEventListener('error', () => { if (VE.id) { $('#ve-msg').textContent = 'Video lässt sich hier nicht abspielen.'; $('#ve-msg').classList.remove('hidden'); } });

  // ------------------------------------------------------------------ preview: frame, rotation, colour
  function outSize() {
    const r = VE.recipe, rot = r.rotate % 180 === 90;
    const W = rot ? VE.h : VE.w, H = rot ? VE.w : VE.h;
    const a = ASPECT[r.crop];
    if (!a) return { W, H, cw: W, ch: H, cx: 0, cy: 0 };
    let cw, ch;
    if (W / H > a) { cw = H * a; ch = H; } else { cw = W; ch = W / a; }
    return { W, H, cw, ch, cx: (W - cw) / 2, cy: (H - ch) / 2 };
  }
  function layout() {
    if (!VE.w || !stage.clientWidth) return;
    const r = VE.recipe, o = outSize();
    const k = Math.min(stage.clientWidth / o.cw, stage.clientHeight / o.ch);
    wrap.style.width = `${o.cw * k}px`; wrap.style.height = `${o.ch * k}px`;
    // the rotated frame's centre inside the crop
    const cx = (o.W / 2 - o.cx) * k, cy = (o.H / 2 - o.cy) * k;
    vid.style.width = `${VE.w * k}px`; vid.style.height = `${VE.h * k}px`;
    vid.style.left = `${cx - (VE.w * k) / 2}px`; vid.style.top = `${cy - (VE.h * k) / 2}px`;
    vid.style.transform = `rotate(${r.rotate}deg) scaleX(${r.flip ? -1 : 1})`;
  }
  function apply() {
    const r = VE.recipe;
    const { m, off } = videoMatrix(r);
    $('#ve-matrix').setAttribute('values', [0, 1, 2].map((i) => `${m[i].map((x) => x.toFixed(5)).join(' ')} 0 ${off.toFixed(5)}`).join(' ') + ' 0 0 0 1 0');
    vid.style.filter = hasColor(r) ? 'url(#ve-filter)' : 'none';
    vid.playbackRate = r.speed;
    vid.muted = r.mute;
    layout(); renderTrack(); updateSaveHint();
    $('#ve-reset').disabled = !dirty();
  }
  new ResizeObserver(() => { if (VE.open) { layout(); renderTrack(); } }).observe(stage);

  // ------------------------------------------------------------------ transport + trim track
  const track = $('#ve-track');
  function renderTrack() {
    const d = VE.dur || 1, s = VE.recipe.start / d, e = end() / d, t = (vid.currentTime || 0) / d;
    $('#ve-range').style.left = `${s * 100}%`; $('#ve-range').style.width = `${Math.max(0, e - s) * 100}%`;
    $('#ve-hs').style.left = `${s * 100}%`; $('#ve-he').style.left = `${e * 100}%`;
    $('#ve-head').style.left = `${Math.min(1, t) * 100}%`;
    $('#ve-time').textContent = fmtT(vid.currentTime);
    const len = (end() - VE.recipe.start) / VE.recipe.speed;
    $('#ve-len').textContent = `${fmtDur(len)}${len < 60 ? ` (${len.toFixed(1).replace('.', ',')} s)` : ''}`;
    $('#ve-play').classList.toggle('playing', !vid.paused);
  }
  vid.addEventListener('timeupdate', () => {
    if (!vid.paused && vid.currentTime >= end() - 0.03) { vid.currentTime = VE.recipe.start; } // loop inside the cut
    renderTrack();
  });
  ['play', 'pause'].forEach((ev) => vid.addEventListener(ev, renderTrack));
  function togglePlay() {
    if (vid.paused) {
      if (vid.currentTime < VE.recipe.start || vid.currentTime >= end() - 0.05) vid.currentTime = VE.recipe.start;
      vid.play().catch(() => {});
    } else vid.pause();
  }
  $('#ve-play').addEventListener('click', togglePlay);
  stage.addEventListener('click', togglePlay);
  let drag = null;
  const posTime = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (VE.dur || 0); };
  track.addEventListener('pointerdown', (e) => {
    if (!VE.dur) return;
    e.preventDefault();
    const t = posTime(e), r = track.getBoundingClientRect(), px = (x) => (x / VE.dur) * r.width;
    const ds = Math.abs(px(t) - px(VE.recipe.start)), de = Math.abs(px(t) - px(end()));
    drag = e.target.id === 've-hs' ? 'start' : e.target.id === 've-he' ? 'end' : ds < 14 && ds <= de ? 'start' : de < 14 ? 'end' : 'seek';
    track.setPointerCapture(e.pointerId);
    move(e);
  });
  track.addEventListener('pointermove', (e) => { if (drag) move(e); });
  const up = () => { if (drag && drag !== 'seek') renderPanel(); drag = null; };
  track.addEventListener('pointerup', up); track.addEventListener('pointercancel', up);
  function move(e) {
    const t = posTime(e), r = VE.recipe;
    if (drag === 'start') { r.start = Math.min(t, end() - 0.2); vid.currentTime = r.start; }
    else if (drag === 'end') { r.end = Math.max(t, r.start + 0.2); vid.currentTime = r.end; }
    else vid.currentTime = Math.max(r.start, Math.min(end(), t));
    apply();
  }

  // ------------------------------------------------------------------ panel
  function set(k, v) { VE.recipe[k] = v; apply(); renderPanel(); }
  function slider(key, label, min, max, step, fmt) {
    const val = h('span', { class: 've-val' }, fmt(VE.recipe[key]));
    const inp = h('input', { type: 'range', min, max, step, value: VE.recipe[key] });
    inp.addEventListener('input', () => { VE.recipe[key] = +inp.value; val.textContent = fmt(+inp.value); apply(); });
    inp.addEventListener('dblclick', () => { VE.recipe[key] = 0; inp.value = 0; val.textContent = fmt(0); apply(); });
    return h('div', { class: 've-slider' }, h('label', {}, label, val), inp);
  }
  function chip(label, on, fn, title) { return h('button', { class: 'small ve-chip' + (on ? ' on' : ''), title: title || '', onclick: fn }, label); }
  function renderPanel() {
    const p = $('#ve-panel'), r = VE.recipe;
    p.replaceChildren();
    if (!VE.info) return;
    const sec = (title, ...kids) => h('section', { class: 've-sec' }, h('h4', {}, title), ...kids);
    const num = (key) => {
      const inp = h('input', { type: 'number', step: '0.1', min: 0, max: VE.dur.toFixed(1), value: (key === 'end' ? end() : r.start).toFixed(1) });
      inp.addEventListener('change', () => {
        let v = Math.max(0, Math.min(VE.dur, +inp.value || 0));
        if (key === 'start') v = Math.min(v, end() - 0.2); else v = Math.max(v, r.start + 0.2);
        set(key, v); vid.currentTime = v;
      });
      return inp;
    };
    p.append(
      sec('Kürzen',
        h('div', { class: 've-row' }, h('label', {}, 'Start ', num('start'), ' s'), h('label', {}, 'Ende ', num('end'), ' s')),
        h('div', { class: 've-row' },
          chip('⇤ Start hier', false, () => set('start', Math.min(vid.currentTime, end() - 0.2)), 'Start auf die aktuelle Stelle setzen'),
          chip('Ende hier ⇥', false, () => set('end', Math.max(vid.currentTime, r.start + 0.2)), 'Ende auf die aktuelle Stelle setzen'),
          chip('Ganzes Video', false, () => { r.start = 0; r.end = null; apply(); renderPanel(); })),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: r.exact, onchange: (e) => set('exact', e.target.checked) }),
          h('span', {}, 'Bildgenau schneiden', h('br'), h('span', { class: 'muted' }, 'Nur Kürzen geht ohne Neuberechnung in Sekunden, beginnt aber am nächsten Schlüsselbild davor (bis ~2 s früher). Bildgenau rechnet das Video neu.')))),
      sec('Drehen und Spiegeln',
        h('div', { class: 've-row' },
          chip('⟲ 90°', false, () => set('rotate', (r.rotate + 270) % 360), 'Gegen den Uhrzeigersinn drehen'),
          chip('⟳ 90°', false, () => set('rotate', (r.rotate + 90) % 360), 'Im Uhrzeigersinn drehen'),
          chip('⇋ Spiegeln', r.flip, () => set('flip', !r.flip), 'Waagerecht spiegeln'))),
      sec('Zuschnitt',
        h('div', { class: 've-row wrap' }, ...Object.keys(ASPECT).map((a) => chip(a === 'orig' ? 'Original' : a, r.crop === a, () => set('crop', a))))),
      sec('Tempo und Ton',
        h('div', { class: 've-row wrap' }, ...SPEEDS.map((s) => chip(`${String(s).replace('.', ',')}×`, r.speed === s, () => set('speed', s)))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: r.mute, onchange: (e) => set('mute', e.target.checked) }), h('span', {}, 'Ton entfernen'))),
      sec('Farbe',
        slider('exposure', 'Belichtung', -2, 2, 0.05, (v) => (v > 0 ? '+' : '') + (+v).toFixed(2)),
        slider('contrast', 'Kontrast', -100, 100, 1, (v) => (v > 0 ? '+' : '') + v),
        slider('saturation', 'Sättigung', -100, 100, 1, (v) => (v > 0 ? '+' : '') + v),
        slider('temp', 'Temperatur', -100, 100, 1, (v) => (v > 0 ? '+' : '') + v),
        h('div', { class: 've-row' }, chip('Farbe zurücksetzen', false, () => { Object.assign(r, { exposure: 0, contrast: 0, saturation: 0, temp: 0 }); apply(); renderPanel(); }))),
    );
    // versions
    const vs = VE.info.versions || [];
    if (vs.length) {
      const ul = h('ul', { class: 'list history' });
      for (const v of [...vs].reverse()) {
        const li = h('li', { class: v.editId === VE.target ? 'current' : '' }, h('span', {}, v.name, h('span', { class: 'muted' }, ` · ${new Date(v.savedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`)));
        li.addEventListener('click', () => pick(v));
        ul.append(li);
      }
      const fresh = h('li', { class: VE.target ? '' : 'current' }, '＋ Neue Version vom Original');
      fresh.addEventListener('click', () => pick(null));
      ul.append(fresh);
      p.append(sec('Versionen', ul));
    }
    p.append(sec('Speichern',
      h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 've-stack', checked: VE.stack !== false, onchange: (e) => { VE.stack = e.target.checked; } }),
        h('span', {}, 'Mit dem Original stapeln', h('br'), h('span', { class: 'muted' }, 'Bearbeitung oben, Original darunter.'))),
      h('div', { id: 've-hint', class: 'muted small-text' })));
    updateSaveHint();
  }
  function pick(v) {
    if ((v?.editId ?? null) === VE.target) return;
    if (dirty() && !confirm('Ungespeicherte Änderungen verwerfen?')) return;
    VE.target = v ? v.editId : null;
    VE.base = { ...DEF, ...(v?.recipe || {}) };
    VE.recipe = { ...VE.base };
    vid.currentTime = VE.recipe.start;
    apply(); renderPanel();
  }
  function updateSaveHint() {
    const el = $('#ve-hint'), b = $('#ve-save');
    const v = VE.info?.versions?.find((x) => x.editId === VE.target);
    if (b) b.querySelector('.lbl').textContent = VE.job ? `${Math.round((VE.job.progress || 0) * 100)} %` : 'Speichern';
    if (!el) return;
    const len = (end() - VE.recipe.start) / VE.recipe.speed;
    el.textContent = (v ? `Ersetzt ${v.name}. ` : 'Wird als neue Version gespeichert. ')
      + (needsEncode(VE.recipe) ? `Das Video wird neu berechnet (${fmtDur(len)} – je nach Server etwa so lang wie das Video oder länger).`
        : 'Schnell: ohne Neuberechnung.') + ' Das Original bleibt unverändert.';
  }

  // ------------------------------------------------------------------ save
  async function save() {
    if (!VE.info || VE.job) return;
    if (!VE.info.ffmpeg) { toast('ffmpeg fehlt auf dem Server.', { error: true }); return; }
    const id = VE.id, r = norm(VE.recipe);
    const btn = $('#ve-save');
    btn.disabled = true; btn.classList.add('busy');
    try {
      VE.job = await api(`/api/video/${id}/export`, { method: 'POST', json: { recipe: r, mode: VE.target ? 'replace' : 'duplicate', editId: VE.target, stack: VE.stack !== false } });
      toast('<span class="spinner"></span> Video wird gespeichert…', { html: true, ms: 600000 });
      for (;;) {
        await new Promise((res) => setTimeout(res, 700));
        const j = await api(`/api/video-job/${VE.job.id}`);
        VE.job = j; updateSaveHint();
        if (j.state === 'done' || j.state === 'error') break;
        toast(`<span class="spinner"></span> ${j.step} ${j.progress ? Math.round(j.progress * 100) + ' %' : ''}`, { html: true, ms: 600000 });
      }
      if (VE.job.state === 'error') throw new Error(VE.job.error || 'Fehler');
      const res = VE.job.result;
      toast(`Video als Version ${res.version} gespeichert (${res.seconds} s).${res.warnings?.length ? ' Hinweise: ' + res.warnings.join('; ') : ''}`, { ms: 7000 });
      if (VE.id === id && VE.info) {
        VE.info.versions = res.versions; VE.target = res.editId;
        VE.base = { ...DEF, ...(res.versions.find((v) => v.editId === res.editId)?.recipe || r) };
        VE.recipe = { ...VE.base };
        apply(); renderPanel();
      }
      onSaved?.(id, res);
    } catch (e) {
      toast('Speichern fehlgeschlagen: ' + e.message, { error: true, ms: 10000 });
    } finally {
      VE.job = null; btn.disabled = false; btn.classList.remove('busy'); updateSaveHint();
    }
  }
  $('#ve-save').addEventListener('click', save);
  $('#ve-reset').addEventListener('click', () => { VE.recipe = { ...VE.base }; vid.currentTime = VE.recipe.start; apply(); renderPanel(); toast('Änderungen verworfen.', { ms: 1500 }); });

  function key(e) {
    if (e.key === ' ') { e.preventDefault(); togglePlay(); return true; }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { vid.currentTime = Math.max(0, Math.min(VE.dur, vid.currentTime + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 5 : 1 / 25))); renderTrack(); return true; }
    if (e.key === 'i' || e.key === 'I') { set('start', Math.min(vid.currentTime, end() - 0.2)); return true; }
    if (e.key === 'o' || e.key === 'O') { set('end', Math.max(vid.currentTime, VE.recipe.start + 0.2)); return true; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return true; }
    return false;
  }
  return { open, leave, key, dirty, state: VE };
}
