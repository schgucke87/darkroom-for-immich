import { attachZoom } from './zoom.js';
import { albumCombo, albumState, setAlbumBadge, albumSummary } from './albumcombo.js';
// "Aufräumen" view.  Each tool registers itself in TOOLS; more can be
// added later (same pattern: id, title, render(container)).

export function fmtBytes(n) {
  if (n == null) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toLocaleString('de-DE', { maximumFractionDigits: i >= 3 ? 2 : 1 })} ${u[i]}`;
}
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '');

export function initTools(ctx) {
  const { $, h, api, toast, modal } = ctx;
  // a yes / no question in the modal
  const confirmDlg = (title, text, yes) => new Promise((res) => {
    const no = h('button', { onclick: () => { modal(null); res(false); } }, 'Abbrechen');
    const go = h('button', { class: 'primary', id: 'confirm-go', onclick: () => { modal(null); res(true); } }, yes);
    modal([h('h3', {}, title), h('p', { class: 'hint' }, text), h('div', { class: 'actions' }, no, go)]);
  });

  // ------------------------------------------------------------------ tool: originals with edits
  const cleanupTool = {
    id: 'originals',
    title: 'Originale mit Bearbeitung',
    state: { data: null, selected: new Set(), rawOnly: true, loading: false },

    async load(refresh) {
      const st = this.state;
      st.loading = true;
      this.render();
      try {
        st.data = await api(`/api/cleanup${refresh ? '?refresh=1' : ''}`);
        const valid = new Set(st.data.items.map((it) => it.original.id));
        st.selected = new Set([...st.selected].filter((id) => valid.has(id)));
      } catch (e) {
        toast('Scan fehlgeschlagen: ' + e.message, { error: true });
      } finally {
        st.loading = false;
        this.render();
      }
    },

    visible() {
      const st = this.state;
      return (st.data?.items || []).filter((it) => !st.rawOnly || it.original.raw);
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state;
      const items = this.visible();
      const selectable = items.filter((it) => !it.original.external);
      const sel = items.filter((it) => st.selected.has(it.original.id));
      const selBytes = sel.reduce((a, it) => a + (it.original.size || 0), 0);
      const allBytes = selectable.reduce((a, it) => a + (it.original.size || 0), 0);
      el.innerHTML = '';

      const head = h('div', { class: 'tool-head' },
        h('h2', {}, this.title),
        h('p', { class: 'muted' },
          'Originale, zu denen eine mit Darkroom gespeicherte Bearbeitung existiert. Ausgewählte Originale wandern in den ',
          h('b', {}, 'Immich-Papierkorb'),
          '. Speicherplatz wird erst frei, wenn der Papierkorb geleert ist (Immich: standardmäßig nach 30 Tagen). ',
          'Danach lassen sich diese Fotos nicht mehr nachbearbeiten – die Bearbeitung bleibt als normales Foto erhalten.'));

      const rawCb = h('input', { type: 'checkbox', checked: st.rawOnly });
      rawCb.addEventListener('change', () => { st.rawOnly = rawCb.checked; this.render(); });
      const scanBtn = h('button', { disabled: st.loading }, st.loading ? 'Suche läuft…' : 'Neu scannen');
      scanBtn.addEventListener('click', () => this.load(true));
      const allCb = h('input', { type: 'checkbox', title: 'Alle auswählen' });
      allCb.checked = selectable.length > 0 && selectable.every((it) => st.selected.has(it.original.id));
      allCb.indeterminate = !allCb.checked && selectable.some((it) => st.selected.has(it.original.id));
      allCb.addEventListener('change', () => {
        selectable.forEach((it) => (allCb.checked ? st.selected.add(it.original.id) : st.selected.delete(it.original.id)));
        this.render();
      });
      const trashBtn = h('button', { class: 'danger', disabled: !sel.length || st.loading }, `${sel.length} in den Papierkorb`);
      trashBtn.addEventListener('click', () => this.confirmTrash(sel, selBytes));

      const bar = h('div', { class: 'tool-bar' },
        scanBtn,
        h('label', { class: 'row gap' }, rawCb, 'Nur RAW-Originale'),
        h('span', { class: 'grow' }),
        h('span', { class: 'muted' }, `${items.length} Fotos · ${fmtBytes(allBytes)} · ausgewählt: `, h('b', {}, `${sel.length} (${fmtBytes(selBytes)})`)),
        trashBtn);

      const list = h('div', { class: 'pair-list' });
      if (st.loading && !st.data) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Suche nach Bearbeitungen…'));
      else if (!items.length) list.append(h('div', { class: 'empty' }, st.data ? 'Keine passenden Originale gefunden.' : ''));
      else {
        list.append(h('div', { class: 'pair head' }, allCb, h('span', {}, 'Original'), h('span', {}, ''), h('span', {}, 'Bearbeitung'), h('span', {}, '')));
        for (const it of items) list.append(this.row(it));
      }
      if (st.data?.scannedAt) {
        list.append(h('div', { class: 'muted small-text', style: 'padding:10px 4px' },
          `Stand: ${new Date(st.data.scannedAt * 1000).toLocaleString('de-DE')}`));
      }
      el.append(head, bar, list);
    },

    row(it) {
      const st = this.state;
      const o = it.original, e = it.edit;
      const cb = h('input', { type: 'checkbox', disabled: o.external, checked: st.selected.has(o.id) });
      cb.addEventListener('change', () => { cb.checked ? st.selected.add(o.id) : st.selected.delete(o.id); this.render(); });
      const thumb = (a) => h('img', { src: `/api/thumb/${a.id}`, loading: 'lazy', alt: '' });
      const row = h('div', { class: 'pair' + (st.selected.has(o.id) ? ' selected' : '') },
        cb,
        h('div', { class: 'pa' }, thumb(o), h('div', {},
          h('div', { class: 'name' }, o.name, o.raw ? h('span', { class: 'tag raw' }, 'RAW') : null),
          h('div', { class: 'muted' }, `${fmtDate(o.date)} · ${fmtBytes(o.size)}`),
          o.external ? h('div', { class: 'warn' }, 'Externe Bibliothek – Löschen gibt keinen Speicher frei') : null)),
        h('span', { class: 'arrow' }, '→'),
        h('div', { class: 'pa' }, thumb(e), h('div', {},
          h('div', { class: 'name' }, e.name),
          h('div', { class: 'muted' }, `gespeichert ${fmtDate(it.savedAt)} · ${fmtBytes(e.size)}${it.editCount > 1 ? ` · ${it.editCount} Versionen` : ''}`))),
        h('a', { href: `#/edit/${o.id}`, class: 'open', title: 'In Darkroom öffnen' }, 'Öffnen'));
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('a, input') || o.external) return;
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      });
      return row;
    },

    confirmTrash(sel, bytes) {
      const go = h('button', { class: 'danger' }, `${sel.length} Originale in den Papierkorb`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      const status = h('div', { class: 'hint' });
      go.addEventListener('click', async () => {
        go.disabled = true; cancel.disabled = true;
        status.innerHTML = '<span class="spinner"></span> Wird geprüft und verschoben…';
        try {
          const res = await api('/api/cleanup/trash', { method: 'POST', json: { ids: sel.map((it) => it.original.id) } });
          res.trashed.forEach((id) => this.state.selected.delete(id));
          modal(null);
          toast(`${res.trashed.length} Originale (${fmtBytes(res.bytes)}) in den Immich-Papierkorb verschoben.` +
            (res.skipped.length ? ` ${res.skipped.length} übersprungen (Bearbeitung fehlt oder geändert).` : ''), { ms: 8000 });
          await this.load(false);
        } catch (e) {
          status.textContent = 'Fehler: ' + e.message;
          go.disabled = false; cancel.disabled = false;
        }
      });
      modal([
        h('h3', {}, 'Originale in den Papierkorb verschieben?'),
        h('p', {}, `${sel.length} Originale, zusammen ${fmtBytes(bytes)}.`),
        h('ul', { class: 'hint' },
          h('li', {}, 'Die bearbeiteten Versionen bleiben erhalten.'),
          h('li', {}, 'Die Darkroom-Einstellungen hängen am Original – danach ist kein Nachbearbeiten mehr möglich.'),
          h('li', {}, 'Bis der Immich-Papierkorb geleert wird, kannst du die Originale in Immich wiederherstellen.')),
        h('p', { class: 'hint' }, 'Vor dem Verschieben prüft Darkroom bei jedem Foto noch einmal, ob die Bearbeitung in Immich existiert.'),
        status,
        h('div', { class: 'actions' }, cancel, go),
      ]);
    },
  };

  // ------------------------------------------------------------------ tool: geotagging from Dawarich
  const ZONES = ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/London', 'Europe/Lisbon', 'Europe/Madrid', 'Europe/Rome',
    'Europe/Athens', 'Europe/Istanbul', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'Asia/Dubai', 'Asia/Bangkok', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];
  const isoDay = (d) => d.toISOString().slice(0, 10);
  const geoTool = {
    id: 'geotag',
    title: 'Geotagging (Dawarich)',
    state: { data: null, info: null, selected: new Set(), loading: false, start: isoDay(new Date(Date.now() - 30 * 864e5)), end: isoDay(new Date()) },

    async load() {
      const st = this.state;
      try { st.info = await api('/api/geotag?check=1'); } catch (e) { toast('Geotagging: ' + e.message, { error: true }); }
      st.data = st.data || { matches: null };
      this.render();
    },

    async scan() {
      const st = this.state;
      st.loading = true; this.render();
      try {
        const end = new Date(st.end); end.setDate(end.getDate() + 1);
        st.data = await api('/api/geotag/scan', { method: 'POST', json: { start: new Date(st.start).toISOString(), end: end.toISOString() } });
        st.selected = new Set(st.data.matches.map((m) => m.id));
      } catch (e) {
        toast('Suche fehlgeschlagen: ' + e.message, { error: true, ms: 8000 });
      } finally { st.loading = false; this.render(); }
    },

    async apply() {
      const st = this.state;
      const items = st.data.matches.filter((m) => st.selected.has(m.id));
      if (!items.length) return;
      st.loading = true; this.render();
      try {
        const res = await api('/api/geotag/apply', { method: 'POST', json: { items } });
        const ok = new Set(res.tagged);
        st.data.matches = st.data.matches.filter((m) => !ok.has(m.id));
        st.selected = new Set([...st.selected].filter((id) => !ok.has(id)));
        toast(`${res.tagged.length} ${res.tagged.length === 1 ? 'Foto' : 'Fotos'} mit Standort versehen.` + (res.failed.length ? ` ${res.failed.length} fehlgeschlagen: ${res.failed[0].error}` : ''), { error: !!res.failed.length, ms: 7000 });
      } catch (e) {
        toast('Fehler: ' + e.message, { error: true });
      } finally { st.loading = false; this.render(); }
    },

    async saveSettings(patch) {
      try { this.state.info = { ...this.state.info, ...(await api('/api/geotag/settings', { method: 'PUT', json: patch })) }; }
      catch (e) { toast(e.message, { error: true }); }
      this.render();
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state, info = st.info;
      el.innerHTML = '';
      el.append(h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Fotos ohne Standort bekommen die Position, die dein Dawarich-Server zur Aufnahmezeit aufgezeichnet hat. ',
          'Der Standort wird in Immich gespeichert (Karte, Orte, Suche); die Originaldatei bleibt unverändert. Fotos, die schon einen Standort haben, werden nie verändert.')));
      if (!info) { el.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Lädt…')); return; }
      if (!info.configured) {
        el.append(h('div', { class: 'geo-box' },
          h('b', {}, 'Dawarich ist noch nicht eingerichtet.'),
          h('p', {}, 'Im Container zwei Variablen setzen und neu starten:'),
          h('pre', {}, 'DAWARICH_URL=http://<dawarich-host>:3000\nDAWARICH_API_KEY=<API-Key aus Dawarich → Konto/Einstellungen>')));
        return;
      }
      const s = info.settings;
      const dw = info.dawarich;
      el.append(h('div', { class: 'geo-status ' + (dw?.ok ? 'ok' : 'err') },
        dw?.ok ? `✓ Verbunden mit ${info.url}` + (dw.lastPoint ? ` · letzter Punkt ${new Date(dw.lastPoint * 1000).toLocaleString('de-DE')}` : '') : `✗ ${dw?.error || 'Keine Verbindung'} (${info.url})`));

      // settings
      const tol = h('input', { type: 'number', min: 1, max: 720, value: s.tolerance, style: 'width:70px' });
      const tz = h('input', { type: 'text', value: s.timezone, list: 'tz-list', style: 'width:170px' });
      const acc = h('input', { type: 'number', min: 0, step: 10, value: s.maxAccuracy || 0, style: 'width:80px' });
      const auto = h('input', { type: 'checkbox', checked: s.auto });
      const iv = h('input', { type: 'number', min: 1, max: 168, value: s.interval, style: 'width:60px' });
      tol.addEventListener('change', () => this.saveSettings({ tolerance: +tol.value }));
      tz.addEventListener('change', () => this.saveSettings({ timezone: tz.value.trim() }));
      acc.addEventListener('change', () => this.saveSettings({ maxAccuracy: +acc.value }));
      auto.addEventListener('change', () => this.saveSettings({ auto: auto.checked }));
      iv.addEventListener('change', () => this.saveSettings({ interval: +iv.value }));
      const runBtn = h('button', { class: 'small', disabled: info.running }, info.running ? 'Läuft…' : 'Jetzt ausführen');
      runBtn.addEventListener('click', async () => {
        runBtn.disabled = true; runBtn.textContent = 'Läuft…';
        try { const r = await api('/api/geotag/run', { method: 'POST' }); st.info = { ...st.info, ...r }; toast(r.result?.error ? 'Fehler: ' + r.result.error : `Automatik: ${r.result.tagged} von ${r.result.checked} neuen Fotos ohne Standort getaggt.`, { error: !!r.result?.error, ms: 7000 }); }
        catch (e) { toast(e.message, { error: true }); }
        this.render();
      });
      const lr = info.lastResult;
      const last = info.lastRun ? `Letzter Lauf ${new Date(info.lastRun * 1000).toLocaleString('de-DE')}: ` + (lr?.error ? `Fehler – ${lr.error}` : `${lr.checked} neue Fotos ohne Standort, ${lr.tagged} getaggt, ${lr.unmatched} ohne passenden Punkt`) : 'Noch nicht gelaufen.';
      el.append(h('div', { class: 'geo-settings' },
        h('datalist', { id: 'tz-list' }, ...ZONES.map((z) => h('option', { value: z }))),
        h('label', {}, h('span', {}, 'Max. Zeitabstand zum nächsten Dawarich-Punkt'), h('span', {}, tol, ' Minuten')),
        h('label', {}, h('span', {}, 'Zeitzone für Fotos ohne Zeitzonen-Angabe (viele Kameras)'), tz),
        h('label', {}, h('span', {}, 'Ungenaue Punkte ignorieren ab (0 = alle verwenden)'), h('span', {}, acc, ' m')),
        h('label', { class: 'check' }, auto, h('span', {}, h('b', {}, 'Automatisch: neue Fotos ohne Standort taggen'), h('br'),
          h('span', { class: 'muted' }, 'Alle ', iv, ' Stunden werden neu hochgeladene Fotos geprüft und – wenn Dawarich einen passenden Punkt hat – getaggt.'))),
        h('div', { class: 'row gap' }, runBtn, h('span', { class: 'muted small-text' }, last))));

      // manual scan
      const from = h('input', { type: 'date', value: st.start });
      const to = h('input', { type: 'date', value: st.end });
      from.addEventListener('change', () => { st.start = from.value; });
      to.addEventListener('change', () => { st.end = to.value; });
      const scanBtn = h('button', { class: 'primary', disabled: st.loading }, st.loading ? 'Sucht…' : 'Fotos ohne Standort suchen');
      scanBtn.addEventListener('click', () => this.scan());
      const ms = st.data?.matches;
      const sel = (ms || []).filter((m) => st.selected.has(m.id));
      const applyBtn = h('button', { class: 'primary', disabled: !sel.length || st.loading }, `${sel.length} Standorte übernehmen`);
      applyBtn.addEventListener('click', () => this.apply());
      el.append(h('h3', { class: 'geo-h' }, 'Von Hand'),
        h('div', { class: 'tool-bar' }, h('span', {}, 'Aufgenommen von'), from, h('span', {}, 'bis'), to, scanBtn, h('span', { class: 'grow' }), ms ? applyBtn : null));
      const list = h('div', { class: 'geo-list' });
      if (st.loading && !ms) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Suche…'));
      else if (ms) {
        list.append(h('div', { class: 'muted', style: 'padding:8px 2px' }, `${st.data.withoutLocation} Fotos ohne Standort im Zeitraum · ${ms.length} mit passendem Dawarich-Punkt · ${st.data.unmatched} ohne`));
        if (ms.length) {
          const all = h('input', { type: 'checkbox', checked: sel.length === ms.length });
          all.addEventListener('change', () => { st.selected = new Set(all.checked ? ms.map((m) => m.id) : []); this.render(); });
          list.append(h('div', { class: 'geo-row head' }, all, h('span', {}, ''), h('span', {}, 'Foto'), h('span', {}, 'Aufnahme'), h('span', {}, 'Standort')));
        }
        for (const m of ms) {
          const cb = h('input', { type: 'checkbox', checked: st.selected.has(m.id) });
          cb.addEventListener('change', () => { cb.checked ? st.selected.add(m.id) : st.selected.delete(m.id); this.render(); });
          const mins = Math.round(m.dt / 60);
          list.append(h('div', { class: 'geo-row' }, cb,
            h('img', { src: `/api/thumb/${m.id}`, loading: 'lazy', alt: '' }),
            h('div', {}, h('div', { class: 'name' }, m.name), h('div', { class: 'muted small-text' }, m.type === 'VIDEO' ? 'Video' : 'Foto')),
            h('div', {}, new Date(m.taken).toLocaleString('de-DE'), h('div', { class: 'muted small-text' }, m.zone)),
            h('div', {}, h('a', { href: `https://www.openstreetmap.org/?mlat=${m.lat}&mlon=${m.lon}#map=16/${m.lat}/${m.lon}`, target: '_blank', rel: 'noopener' }, `${m.lat.toFixed(5)}, ${m.lon.toFixed(5)}`),
              h('div', { class: 'muted small-text' }, `${m.method} · ${mins < 1 ? '< 1 min' : mins + ' min'} Abstand`))));
        }
      }
      el.append(list);
    },
  };

  // ------------------------------------------------------------------ tool: fake RAW files (iCloud exports)
  const fakeTool = {
    id: 'fakeraw',
    title: 'Falsche RAWs',
    state: { data: null, selected: new Set(), loading: false, timer: null },

    async load(refresh) {
      const st = this.state;
      try {
        st.data = await api(refresh ? '/api/fakeraw/scan' : '/api/fakeraw', refresh ? { method: 'POST' } : undefined);
        const valid = new Set(st.data.scan.items.map((it) => it.id));
        st.selected = new Set([...st.selected].filter((id) => valid.has(id)));
      } catch (e) {
        toast('Falsche RAWs: ' + e.message, { error: true });
      }
      this.render();
      this.poll();
    },

    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      const busy = st.data && (st.data.scan.running || st.data.fix.running);
      if (!busy) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        const wasFixing = st.data.fix.running;
        try { st.data = await api('/api/fakeraw'); } catch { /* next try */ }
        if (wasFixing && !st.data.fix.running) this.fixDone();
        const valid = new Set(st.data.scan.items.map((it) => it.id));
        st.selected = new Set([...st.selected].filter((id) => valid.has(id)));
        this.render();
        this.poll();
      }, 700);
    },

    fixDone() {
      const f = this.state.data.fix;
      const warn = f.fixed.filter((x) => x.warnings?.length).length;
      toast(`${f.fixed.length} ${f.fixed.length === 1 ? 'Datei' : 'Dateien'} korrigiert.` +
        (f.failed.length ? ` ${f.failed.length} nicht möglich: ${f.failed[0].error}` : '') +
        (warn ? ` ${warn} mit Hinweisen (siehe Protokoll).` : ''), { error: !!f.failed.length, ms: 9000 });
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state;
      const scan = st.data?.scan, fix = st.data?.fix;
      const items = scan?.items || [];
      const selectable = items.filter((it) => !it.live && !it.external);
      const sel = selectable.filter((it) => st.selected.has(it.id));
      el.innerHTML = '';

      const head = h('div', { class: 'tool-head' },
        h('h2', {}, this.title),
        h('p', { class: 'muted' },
          'Dateien mit RAW-Endung (.CR3, .NEF, .ARW …), die in Wahrheit ein JPEG, HEIC oder PNG enthalten. So landen z. B. ',
          'in Apple Fotos bearbeitete RAW-Fotos aus iCloud in Immich: das fertige Bild unter dem Namen der Kameradatei. ',
          'Darkroom erkennt sie am Dateiinhalt und behandelt sie schon jetzt wie JPEGs.'),
        h('p', { class: 'muted' },
          h('b', {}, 'Korrigieren'), ' lädt dieselbe Datei mit der richtigen Endung neu hoch – ohne Neuberechnung, die Bilddaten bleiben ',
          'Byte für Byte gleich (nur der alte Dateiname wird in den XMP-Daten vermerkt). Alben, Favorit, Freigaben, Stichwörter, ',
          'Bewertung, Beschreibung, Standort, Stapel und Darkroom-Versionen gehen auf die neue Datei über; die alte wandert in den ',
          h('b', {}, 'Immich-Papierkorb'), '.'));

      const busy = scan?.running || fix?.running;
      const scanBtn = h('button', { disabled: busy }, scan?.running ? `Suche läuft… ${scan.done}/${scan.total || '?'}` : (scan?.scannedAt ? 'Neu scannen' : 'Bibliothek durchsuchen'));
      scanBtn.addEventListener('click', () => this.load(true));
      const allCb = h('input', { type: 'checkbox', title: 'Alle auswählen' });
      allCb.checked = selectable.length > 0 && selectable.every((it) => st.selected.has(it.id));
      allCb.indeterminate = !allCb.checked && selectable.some((it) => st.selected.has(it.id));
      allCb.addEventListener('change', () => {
        selectable.forEach((it) => (allCb.checked ? st.selected.add(it.id) : st.selected.delete(it.id)));
        this.render();
      });
      const fixBtn = h('button', { class: 'primary', disabled: !sel.length || busy },
        fix?.running ? `Korrigiere… ${fix.done}/${fix.total}` : `${sel.length} korrigieren`);
      fixBtn.addEventListener('click', () => this.confirmFix(sel));
      const bar = h('div', { class: 'tool-bar' }, scanBtn, h('span', { class: 'grow' }),
        h('span', { class: 'muted' }, scan?.scannedAt ? `${scan.raws} RAW-Dateien geprüft · ${items.length} falsch · ausgewählt: ` : '', scan?.scannedAt ? h('b', {}, String(sel.length)) : ''),
        fixBtn);

      const list = h('div', { class: 'pair-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !items.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ` Prüfe Dateien… ${scan.done}/${scan.total || '?'}`));
      else if (!items.length) list.append(h('div', { class: 'empty' }, scan?.scannedAt ? 'Keine falschen RAW-Dateien gefunden.' : 'Noch nicht gesucht. Darkroom liest dazu nur die ersten Bytes jeder RAW-Datei.'));
      else {
        list.append(h('div', { class: 'geo-row fr-row head' }, allCb, h('span', {}, ''), h('span', {}, 'Datei'), h('span', {}, 'Inhalt'), h('span', {}, '')));
        for (const it of items) list.append(this.row(it));
      }
      if (scan?.scannedAt) {
        list.append(h('div', { class: 'muted small-text', style: 'padding:10px 4px' }, `Stand: ${new Date(scan.scannedAt * 1000).toLocaleString('de-DE')}`));
      }
      el.append(head, bar, list);
    },

    row(it) {
      const st = this.state;
      const blocked = it.live ? 'Live-Foto – nicht möglich' : it.external ? 'Externe Bibliothek – nicht möglich' : '';
      const cb = h('input', { type: 'checkbox', disabled: !!blocked, checked: st.selected.has(it.id) });
      cb.addEventListener('change', () => { cb.checked ? st.selected.add(it.id) : st.selected.delete(it.id); this.render(); });
      const ext = (it.name || '').split('.').pop().toUpperCase();
      const row = h('div', { class: 'geo-row fr-row' + (st.selected.has(it.id) ? ' selected' : '') }, cb,
        h('img', { src: `/api/thumb/${it.id}`, loading: 'lazy', alt: '' }),
        h('div', {}, h('div', { class: 'name' }, it.name),
          h('div', { class: 'muted small-text' }, [fmtDate(it.date), fmtBytes(it.size), it.camera].filter(Boolean).join(' · ')),
          blocked ? h('div', { class: 'warn small-text' }, blocked) : null),
        h('div', {}, h('b', {}, it.label), h('div', { class: 'muted small-text' }, `als .${ext} gespeichert`)),
        h('a', { href: `#/edit/${it.id}`, class: 'open', title: 'In Darkroom öffnen' }, 'Öffnen'));
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('a, input') || blocked) return;
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      });
      return row;
    },

    confirmFix(sel) {
      const go = h('button', { class: 'primary' }, `${sel.length} korrigieren`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      go.addEventListener('click', async () => {
        go.disabled = true; cancel.disabled = true;
        try {
          this.state.data = await api('/api/fakeraw/fix', { method: 'POST', json: { ids: sel.map((it) => it.id) } });
          modal(null);
          this.render();
          this.poll();
        } catch (e) {
          toast('Fehler: ' + e.message, { error: true });
          go.disabled = false; cancel.disabled = false;
        }
      });
      const kinds = [...new Set(sel.map((it) => it.label))].join(', ');
      modal([
        h('h3', {}, `${sel.length} ${sel.length === 1 ? 'Datei' : 'Dateien'} korrigieren?`),
        h('ul', { class: 'hint' },
          h('li', {}, `Neu hochgeladen als ${kinds} mit passender Endung – dieselben Bilddaten, keine Qualitätsänderung.`),
          h('li', {}, 'Alben, Favorit, Freigaben, Stichwörter, Bewertung, Beschreibung, Standort, Stapel und Darkroom-Versionen gehen mit.'),
          h('li', {}, 'Die alten Dateien wandern in den Immich-Papierkorb und lassen sich dort wiederherstellen.'),
          h('li', {}, 'Gesichter und Personen erkennt Immich für die neue Datei neu.')),
        h('div', { class: 'actions' }, cancel, go),
      ]);
    },
  };

  // ------------------------------------------------------------------ tool: denoised DNGs, packed smaller
  const DNG_KIND = { none: 'Unkomprimiert', lossless: 'Verlustfrei', compact: 'Kompakt', small: 'Klein' };
  const DNG_RANK = { none: 0, lossless: 1, compact: 2, small: 3 };
  const DNG_PART = { lossless: 0.7, compact: 0.51, small: 0.1 }; // of 6 bytes per pixel, measured
  const DNG_HINT = {
    compact: 'Kein sichtbarer Unterschied, auch bei stark aufgehellten Schatten.',
    lossless: 'Pixel für Pixel identisch.',
    small: 'Leichter Verlust: feine Strukturen und stark aufgehellte Schatten werden etwas ungenauer. Zurück in eine größere Stufe geht es nicht.',
  };
  const dngTool = {
    id: 'dngsize',
    title: 'Entrauschte DNGs',
    state: { data: null, selected: new Set(), mode: null, timer: null },

    take(d) {
      const st = this.state;
      st.data = d;
      st.mode ||= d.default;
      const ok = new Set(this.items().map((it) => it.id));
      st.selected = new Set([...st.selected].filter((id) => ok.has(id)));
    },
    async load(refresh) {
      try { this.take(await api(refresh ? '/api/dngsize/scan' : '/api/dngsize', refresh ? { method: 'POST' } : undefined)); } catch (e) { toast('Entrauschte DNGs: ' + e.message, { error: true }); }
      this.render();
      this.poll();
    },
    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      if (!st.data || !(st.data.scan.running || st.data.fix.running)) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        const was = st.data.fix.running;
        try { this.take(await api('/api/dngsize')); } catch { /* next try */ }
        if (was && !st.data.fix.running) this.fixDone();
        this.render();
        this.poll();
      }, 700);
    },
    fixDone() {
      const f = this.state.data.fix;
      toast(`${f.converted} ${f.converted === 1 ? 'DNG' : 'DNGs'} umgewandelt${f.after < f.before ? `, ${fmtBytes(f.before - f.after)} kleiner` : ''}.` + (f.failed.length ? ` ${f.failed.length} nicht möglich: ${f.failed[0].error}` : '')
        + (f.warnings.length ? ` Hinweis: ${f.warnings[0]}` : ''), { error: !!f.failed.length, ms: 9000 });
    },
    /** those that get smaller or still lack the preview (they keep their packing) */
    shrinks(it) { return DNG_RANK[it.mode] < DNG_RANK[this.state.mode]; },
    items() { return (this.state.data?.scan.items || []).filter((it) => this.shrinks(it) || !it.preview); },
    after(it) { if (!this.shrinks(it)) return it.size + (it.px || 0) * 0.25; return it.px ? Math.min(it.size || Infinity, it.px * 6 * DNG_PART[this.state.mode]) : it.size; },

    render() {
      const el = this.el, st = this.state;
      if (!el) return;
      const scan = st.data?.scan, fix = st.data?.fix, busy = !!(scan?.running || fix?.running), all = scan?.items || [];
      const items = this.items(), can = items.filter((it) => !it.external), sel = can.filter((it) => st.selected.has(it.id));
      const sum = (l, f) => l.reduce((a, it) => a + (f(it) || 0), 0);
      const scanBtn = h('button', { id: 'dng-scan', disabled: busy }, scan?.running ? `Suche läuft… ${scan.done}/${scan.total || '?'}` : (scan?.scannedAt ? 'Neu suchen' : 'DNGs suchen'));
      scanBtn.addEventListener('click', () => this.load(true));
      const mode = h('select', { id: 'dng-mode', disabled: busy }, ...['lossless', 'compact', 'small'].map((k) => h('option', { value: k }, DNG_KIND[k])));
      mode.value = st.mode || 'compact';
      mode.addEventListener('change', () => { st.mode = mode.value; this.take(st.data); this.render(); });
      const allCb = h('input', { type: 'checkbox', id: 'dng-all', title: 'Alle auswählen', disabled: busy, checked: can.length > 0 && sel.length === can.length });
      allCb.indeterminate = sel.length > 0 && sel.length < can.length;
      allCb.addEventListener('change', () => { can.forEach((it) => st.selected[allCb.checked ? 'add' : 'delete'](it.id)); this.render(); });
      const go = h('button', { class: 'primary', id: 'dng-go', disabled: !sel.length || busy }, fix?.running ? `Wandle um… ${fix.done}/${fix.total}` : `${sel.length} umwandeln`);
      go.addEventListener('click', () => this.confirm(sel));
      const stop = fix?.running ? h('button', { id: 'dng-stop', disabled: fix.stop }, fix.stop ? 'Wird beendet…' : 'Anhalten') : '';
      if (stop) stop.addEventListener('click', async () => { try { this.take(await api('/api/dngsize/stop', { method: 'POST' })); } catch (e) { toast(e.message, { error: true }); } this.render(); });
      const kinds = ['none', 'lossless', 'compact', 'small'].map((k) => [k, all.filter((it) => it.mode === k)]).filter(([, l]) => l.length);
      const list = h('div', { class: 'pair-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !all.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Prüfe Dateien…'));
      else if (!items.length) list.append(h('div', { class: 'empty' }, !scan?.scannedAt ? 'Noch nicht gesucht. Darkroom liest dazu nur den Anfang jeder Datei.' : all.length ? `Nichts zu tun: Alle DNGs haben eine Vorschau, und keines würde als „${DNG_KIND[st.mode]}“ kleiner.` : 'Keine entrauschten DNGs gefunden.'));
      else {
        list.append(h('div', { class: 'geo-row fr-row head' }, h('span', {}, ''), h('span', {}, ''), h('span', {}, 'Datei'), h('span', {}, 'Größe'), h('span', {}, '')));
        for (const it of items) list.append(this.row(it, busy));
      }
      const top = $('#tool-main').scrollTop;
      el.replaceChildren(h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Speichert DNGs aus dem KI-Entrauschen platzsparender. Es wird nicht neu entrauscht, nur anders gepackt. Ältere DNGs sind unkomprimiert und damit am größten.'),
        h('p', { class: 'muted' }, 'Älteren DNGs fehlt außerdem das Vorschaubild. Immich hellt sie deshalb selbst auf, Nachtaufnahmen erscheinen dann stark überbelichtet. Beim Umwandeln kommt die Vorschau dazu. Ist ein DNG schon klein genug, bleiben seine Bilddaten unverändert.'),
        h('p', { class: 'muted' }, 'Die neue Datei wird erst mit der alten verglichen und übernimmt dann ihren Platz: Alben, Favorit, Freigaben, Stichwörter, Bewertung, Beschreibung, Standort, Stapel, Entwurf und Versionen. Die alte wandert in den ',
          h('b', {}, 'Immich-Papierkorb'), '. Platz wird erst frei, wenn dieser geleert ist, bis dahin wird sogar mehr belegt.')),
      h('div', { class: 'tool-bar' }, scanBtn, h('label', { class: 'row gap' }, 'Umwandeln in', mode), can.length ? h('label', { class: 'row gap' }, allCb, `Alle ${can.length}`) : '', h('span', { class: 'grow' }),
        sel.length ? h('span', { class: 'muted', id: 'dng-sum' }, `${fmtBytes(sum(sel, (it) => it.size))} → etwa ${fmtBytes(sum(sel, (it) => this.after(it)))}`) : '', stop, go),
      h('p', { class: 'muted small-text', id: 'dng-kinds' }, DNG_HINT[st.mode] || '', kinds.length ? h('br') : '', kinds.map(([k, l]) => `${l.length} × ${DNG_KIND[k]} (${fmtBytes(sum(l, (it) => it.size))})`).join(' · '), all.some((it) => !it.preview) ? ` · ${all.filter((it) => !it.preview).length} ohne Vorschau` : ''), list);
      $('#tool-main').scrollTop = top;
    },

    row(it, busy) {
      const st = this.state, off = busy || it.external;
      const cb = h('input', { type: 'checkbox', disabled: off, checked: st.selected.has(it.id) });
      cb.addEventListener('change', () => { st.selected[cb.checked ? 'add' : 'delete'](it.id); this.render(); });
      const row = h('div', { class: 'geo-row fr-row' + (cb.checked ? ' selected' : ''), 'data-id': it.id }, cb,
        h('img', { src: `/api/thumb/${it.id}`, loading: 'lazy', alt: '' }),
        h('div', {}, h('div', { class: 'name' }, it.name), h('div', { class: 'muted small-text' }, `${fmtDate(it.date)} · ${DNG_KIND[it.mode]}${it.preview ? '' : ' · ohne Vorschau'}`),
          it.external ? h('div', { class: 'warn small-text' }, 'Externe Bibliothek – nicht möglich') : null),
        h('div', {}, h('b', {}, fmtBytes(it.size)), h('div', { class: 'muted small-text' }, `→ etwa ${fmtBytes(this.after(it))}`)),
        h('a', { href: `#/edit/${it.id}`, class: 'open', title: 'In Darkroom öffnen' }, 'Öffnen'));
      row.addEventListener('click', (ev) => { if (ev.target.closest('a, input') || off) return; cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); });
      return row;
    },

    async confirm(sel) {
      const st = this.state, n = sel.length;
      if (!await confirmDlg(`${n} ${n === 1 ? 'DNG' : 'DNGs'} in „${DNG_KIND[st.mode]}“ umwandeln?`,
        `${DNG_HINT[st.mode]} Die alten Dateien wandern in den Immich-Papierkorb und lassen sich dort wiederherstellen. Vorschaubilder und Gesichter berechnet Immich für die neuen Dateien neu.`, 'Umwandeln')) return;
      try { this.take(await api('/api/dngsize/convert', { method: 'POST', json: { mode: st.mode, ids: sel.map((it) => it.id) } })); } catch (e) { toast(e.message, { error: true }); }
      this.render();
      this.poll();
    },
  };

  // ------------------------------------------------------------------ tool: camera originals from a backup folder into their stacks
  const IMPORT_TABS = [['sure', 'Sicher'], ['unsure', 'Unsicher'], ['none', 'Ohne Partner'], ['present', 'Schon in Immich']];
  // why a file landed in its group (filter "Grund")
  const IMPORT_KINDS = {
    nametime: 'Name und Aufnahmezeit passen',
    recompressed: 'Gleicher Name, in Immich als andere Datei',
    several: 'Mehrere Fotos mit gleichem Namen und Zeit',
    timezone: 'Zeit weicht um volle Stunden ab (Zeitzone?)',
    timeoff: 'Name passt, Zeit weicht ab',
    nametime_unknown: 'Name passt, Aufnahmezeit unbekannt',
    othername: 'Zeit und Kamera passen, Name anders',
    sizeunknown: 'Name, Zeit und Kamera passen, Größe unbekannt',
    nomatch: 'Kein passendes Foto in Immich',
    notime: 'Keine Aufnahmezeit lesbar',
    ambiguous: 'Mehrere Fotos mit gleicher Zeit',
    image: 'Bildvergleich: dasselbe Foto',
    duplicates: 'Dasselbe Foto mehrfach in Immich',
    othercam: 'Gleicher Name, aber andere Kamera',
    present: 'Datei ist schon in Immich',
    uploaded: 'Zugeordnet und hochgeladen',
  };
  // older scans have no kind: the reason without its numbers
  const importKind = (it) => it.kind || (it.reason || '').replace(/\d+([.,]\d+)?\s*(s|min|h|Tage)?/g, '…');
  const kindLabel = (k) => IMPORT_KINDS[k] || k;
  const fmtTime = (s) => (s ? new Date(s.replace(/Z$/, '')).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Zeit unbekannt');
  const xmpText = (x) => [...(x.develop || []), x.rating ? '★'.repeat(x.rating) : '', x.keywords ? `${x.keywords} ${x.keywords === 1 ? 'Stichwort' : 'Stichwörter'}` : '',
    x.description ? 'Beschreibung' : ''].filter(Boolean).join(', ') || 'keine Änderungen';
  const importTool = {
    id: 'import',
    title: 'Originale zuordnen',
    state: { data: null, selected: new Set(), tab: 'sure', timer: null, shown: 200, folder: null, kind: '', multi: '', simOp: 'ge', simVal: 0, dir: null, dirsOpen: false },

    async load(refresh) {
      const st = this.state;
      const first = !st.data;
      try {
        st.data = await api(refresh ? '/api/import/scan' : '/api/import', refresh ? { method: 'POST', json: { path: st.folder ?? st.data?.scan?.path ?? '' } } : undefined);
        if (st.folder == null) st.folder = st.data.scan?.path || '';
        if (first || refresh) this.preselect();
      } catch (e) {
        toast('Originale zuordnen: ' + e.message, { error: true, ms: 8000 });
      }
      this.render();
      this.poll();
    },

    // sure pairs are selected right away, unsure ones on purpose
    preselect() {
      const st = this.state;
      st.selected = new Set((st.data?.scan?.items || []).filter((it) => it.status === 'sure').map((it) => it.file));
    },

    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      if (!st.data || !(st.data.scan.running || st.data.apply.running)) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        const was = { scan: st.data.scan.running, apply: st.data.apply.running };
        try { st.data = await api('/api/import'); } catch { /* next try */ }
        if (was.scan && !st.data.scan.running) this.preselect();
        if (was.apply && !st.data.apply.running) {
          const a = st.data.apply;
          a.ok.forEach((x) => st.selected.delete(x.file));
          const warn = a.ok.filter((x) => x.warnings?.length).length;
          const al = a.album;
          const np = a.ok.filter((x) => x.preset).length;
          const ns = a.ok.filter((x) => x.single).length, nk = a.ok.length - ns;
          toast([nk ? `${nk} ${nk === 1 ? 'Original' : 'Originale'} hochgeladen und gestapelt.` : '', ns ? `${ns} ohne Zuordnung importiert.` : '',
            !a.ok.length ? 'Nichts hochgeladen.' : ''].filter(Boolean).join(' ') +
            (np ? ` ${np} mit ${a.ok.some((x) => x.preset === 'AAE' || x.preset === 'XMP+AAE') ? 'XMP/AAE' : 'XMP'}-Voreinstellungen.` : '') +
            (al ? (al.error ? ` Album „${al.name}“ fehlgeschlagen: ${al.error}` : ` Im Album „${al.name}“${al.created ? ' (neu angelegt)' : ''}.`) : '') +
            (a.albums?.length ? ` ${a.albums.filter((x) => !x.error).length} ${a.albums.length === 1 ? 'Album' : 'Alben'} aus Ordnern (${a.albums.filter((x) => x.created).length} neu).` +
              (a.albums.some((x) => x.error) ? ` Fehlgeschlagen: ${a.albums.filter((x) => x.error).map((x) => `„${x.name}“`).join(', ')} – ${a.albums.find((x) => x.error).error}` : '') : '') +
            (a.failed.length ? ` ${a.failed.length} fehlgeschlagen: ${a.failed[0].error}` : '') +
            (warn ? ` ${warn} mit Hinweisen (Protokoll).` : ''), { error: !!a.failed.length, ms: 9000 });
        }
        this.render();
        this.poll();
      }, 800);
    },

    render() {
      const el = this.el;
      this.hideZoom?.();
      if (!el) return;
      const st = this.state;
      const scan = st.data?.scan, ap = st.data?.apply;
      const allScan = scan?.items || [];
      const dirOf = (it) => (it.file.includes('/') ? it.file.slice(0, it.file.lastIndexOf('/')) : '');
      if (st.dir != null && !allScan.some((it) => dirOf(it) === st.dir)) st.dir = null;
      const all = st.dir != null ? allScan.filter((it) => dirOf(it) === st.dir) : allScan;
      const inTab = all.filter((it) => it.status === st.tab);
      const kinds = new Map();
      for (const it of inTab) kinds.set(importKind(it), (kinds.get(importKind(it)) || 0) + 1);
      if (st.kind && !kinds.has(st.kind)) st.kind = '';
      // further filters: one or several photos it could be; how alike the best one is (image comparison)
      const nCands = (it) => (it.cands?.length || (it.target ? 1 : 0));
      const simPct = (it) => (it.sim == null ? null : Math.round(Math.max(0, it.sim) * 100));
      const simOn = st.simVal > 0 || st.simOp === 'lt';
      const items = inTab.filter((it) => (!st.kind || importKind(it) === st.kind)
        && (!st.multi || (st.multi === 'multi' ? nCands(it) > 1 : nCands(it) === 1))
        && (!simOn || (simPct(it) != null && (st.simOp === 'ge' ? simPct(it) >= st.simVal : simPct(it) < st.simVal))));
      // selectable: pairs (sure / unsure) to stack - and unsure / without partner to upload as photos of their own
      const pickable = (it) => ((it.status === 'sure' || it.status === 'unsure') && it.target) || it.status === 'none';
      const sel = allScan.filter((it) => (it.status === 'sure' || it.status === 'unsure') && it.target && st.selected.has(it.file));
      const selSingle = allScan.filter((it) => (it.status === 'unsure' || it.status === 'none') && st.selected.has(it.file));
      el.innerHTML = '';

      const head = h('div', { class: 'tool-head' },
        h('h2', {}, this.title),
        h('p', { class: 'muted' },
          'Kamera-Originale aus einem Sicherungsordner (z. B. CR2/CR3) werden den Fotos in Immich zugeordnet – etwa den JPEG/HEIC aus iCloud – ',
          'und in deren Stapel hochgeladen. Das Foto in Immich bleibt oben im Stapel sichtbar; das Original übernimmt Alben, Favorit, Stichwörter und Sichtbarkeit. ',
          'Der Ordner wird nur gelesen.'),
        h('p', { class: 'muted' },
          h('b', {}, 'Sicher'), ': gleicher Dateiname und gleiche Aufnahmezeit (±2 s). ',
          h('b', {}, 'Unsicher'), ': Name passt, Zeit nicht (z. B. nachträglich korrigierte Kamerazeit) – oder Zeit und Kamera passen bei anderem Namen. Bitte mit den Vorschaubildern prüfen. ',
          h('b', {}, 'Bildvergleich'), ': Bei unsicheren wird das Bild mit jedem gleichnamigen Foto verglichen – ist eines eindeutig dasselbe Foto, wird es sicher; sonst lässt sich der Kandidat antippen.'));
      if (st.data && !st.data.available) {
        el.append(head, h('div', { class: 'empty', style: 'text-align:left' },
          h('p', {}, `Der Import-Ordner ${st.data.dir} ist nicht eingebunden.`),
          h('p', { class: 'muted' }, 'Unraid: Container bearbeiten → „Originale (Import)“ auf den Sicherungsordner setzen, z. B. /mnt/user/Fotos/Originale → /import (nur lesen).')));
        return;
      }

      const busy = scan?.running || ap?.running;
      const folder = st.folder ?? scan?.path ?? '';
      const scanned = scan?.scannedAt && (scan.path || '') === folder;
      const scanBtn = h('button', { disabled: busy, class: scanned ? '' : 'primary' },
        scan?.running ? `${scan.phase || 'Suche'}… ${scan.total ? `${scan.done}/${scan.total}` : ''}` : (scanned ? 'Neu scannen' : 'Ordner durchsuchen'));
      scanBtn.addEventListener('click', () => this.load(true));
      const pickBtn = h('button', { class: 'imp-folder', disabled: busy, title: 'Unterordner auswählen' }, '📁 ', h('span', {}, '/' + folder), ' ▾');
      pickBtn.addEventListener('click', () => this.pickFolder(folder));
      const goBtn = h('button', { class: 'primary', disabled: !sel.length || busy },
        ap?.running ? `Lade hoch… ${ap.done}/${ap.total}` : `${sel.length} zuordnen`);
      goBtn.addEventListener('click', () => this.confirm(sel));
      // start settings of imported originals read again from their XMP / AAE
      const refBtn = scan?.scannedAt && allScan.some((it) => it.xmp || it.aae) ? h('button', { id: 'imp-refresh', class: 'small', disabled: busy || st.refreshing,
        title: 'Die Voreinstellungen schon zugeordneter Originale aus ihren XMP/AAE-Dateien im Import-Ordner neu übersetzen – z. B. nach einer Korrektur in Darkroom. Gespeicherte Versionen bleiben unberührt.' },
      st.refreshing ? `Lese neu ein … ${st.refreshing}` : 'Voreinstellungen neu einlesen') : null;
      refBtn?.addEventListener('click', () => this.refreshPresets());
      const singleBtn = allScan.some((it) => it.status === 'unsure' || it.status === 'none') ? h('button', { id: 'imp-single', disabled: !selSingle.length || busy,
        title: 'Die ausgewählten unsicheren / partnerlosen Dateien ohne Zuordnung als eigene Fotos hochladen – auf Wunsch je Ordner in ein Album' },
      `${selSingle.length} ohne Zuordnung importieren`) : null;
      singleBtn?.addEventListener('click', () => this.confirm(selSingle, true));
      const counts = {};
      for (const it of all) counts[it.status] = (counts[it.status] || 0) + 1;
      const tabs = h('div', { class: 'imp-tabs' }, ...IMPORT_TABS.map(([k, label]) => {
        const b = h('button', { class: 'small' + (st.tab === k ? ' active' : ''), 'data-tab': k }, `${label} (${counts[k] || 0})`);
        b.addEventListener('click', () => { st.tab = k; st.shown = 200; st.kind = ''; st.multi = ''; this.render(); });
        return b;
      }));
      // filter by the reason, with how many files each has
      const kindSel = kinds.size > 1 || st.kind ? h('select', { id: 'imp-kind', title: 'Nach Grund filtern' },
        h('option', { value: '' }, `Grund: alle (${inTab.length})`),
        ...[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => h('option', { value: k }, `${kindLabel(k)} (${n})`))) : null;
      if (kindSel) {
        kindSel.value = st.kind;
        kindSel.addEventListener('change', () => { st.kind = kindSel.value; st.shown = 200; this.render(); });
      }
      let multiSel = null, simBox = null;
      if (inTab.some((it) => nCands(it) > 1) || st.multi) {
        const nm = inTab.filter((it) => nCands(it) > 1).length;
        multiSel = h('select', { id: 'imp-multi', title: 'Nach Anzahl der Kandidaten filtern' },
          h('option', { value: '' }, 'Kandidaten: alle'),
          h('option', { value: 'multi' }, `mehrere Fotos (${nm})`),
          h('option', { value: 'single' }, `ein Foto (${inTab.filter((it) => nCands(it) === 1).length})`));
        multiSel.value = st.multi;
        multiSel.addEventListener('change', () => { st.multi = multiSel.value; st.shown = 200; this.render(); });
      }
      if (inTab.some((it) => it.sim != null) || simOn) {
        const op = h('select', { id: 'imp-sim-op', title: 'Ähnlichkeit (Bildvergleich)' },
          h('option', { value: 'ge' }, 'Ähnlichkeit ab'), h('option', { value: 'lt' }, 'Ähnlichkeit unter'));
        op.value = st.simOp;
        const val = h('input', { type: 'range', id: 'imp-sim', min: 0, max: 100, step: 5, value: st.simVal });
        const lbl = h('span', { class: 'imp-sim-val' }, `${st.simVal} %`);
        const apply = () => { st.simOp = op.value; st.simVal = +val.value; st.shown = 200; this.render(); };
        val.addEventListener('input', () => { lbl.textContent = `${val.value} %`; });
        val.addEventListener('change', apply);
        op.addEventListener('change', apply);
        simBox = h('span', { class: 'imp-simf' }, op, val, lbl,
          simOn ? h('button', { class: 'small', title: 'Schwelle aus', onclick: () => { st.simOp = 'ge'; st.simVal = 0; this.render(); } }, '✕') : null);
      }
      const filtered = items.length !== inTab.length ? h('span', { class: 'muted', id: 'imp-filtered' }, `${items.length} von ${inTab.length}`) : null;
      const bar = h('div', { class: 'tool-bar' }, pickBtn, scanBtn, refBtn, tabs, kindSel, multiSel, simBox, filtered, h('span', { class: 'grow' }),
        scan?.scannedAt ? h('span', { class: 'muted' }, `${scan.files} ${scan.files === 1 ? 'Datei' : 'Dateien'} · ausgewählt: `, h('b', {}, String(new Set([...sel, ...selSingle]).size))) : null, singleBtn, goBtn);

      const list = h('div', { class: 'pair-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !all.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ` ${scan.phase || ''}…`));
      else if (!items.length) list.append(h('div', { class: 'empty' }, scan?.scannedAt ? 'Keine Dateien in dieser Gruppe.' : 'Noch nicht gesucht.'));
      else {
        const selectable = items.filter(pickable);
        if (selectable.length) {
          const allCb = h('input', { type: 'checkbox', title: 'Alle auswählen' });
          allCb.checked = selectable.every((it) => st.selected.has(it.file));
          allCb.indeterminate = !allCb.checked && selectable.some((it) => st.selected.has(it.file));
          allCb.addEventListener('change', () => { selectable.forEach((it) => (allCb.checked ? st.selected.add(it.file) : st.selected.delete(it.file))); this.render(); });
          list.append(h('div', { class: 'pair head' }, allCb, h('span', {}, 'Original (Ordner)'), h('span', {}, ''), h('span', {}, st.tab === 'none' ? 'Auswählen zum Importieren ohne Zuordnung' : 'Foto in Immich'), h('span', {}, '')));
        }
        for (const it of items.slice(0, st.shown)) list.append(this.row(it, pickable(it)));
        if (items.length > st.shown) {
          const more = h('button', {}, `Weitere ${Math.min(200, items.length - st.shown)} von ${items.length - st.shown} zeigen`);
          more.addEventListener('click', () => { st.shown += 200; this.render(); });
          list.append(h('div', { style: 'padding:10px' }, more));
        }
      }
      if (scan?.scannedAt) list.append(h('div', { class: 'muted small-text', style: 'padding:10px 4px' }, `Stand: ${new Date(scan.scannedAt * 1000).toLocaleString('de-DE')}`));
      el.append(head, bar, this.dirPanel(allScan, dirOf), list);
      this.zoom(list);
    },

    async refreshPresets() {
      const st = this.state;
      if (!await confirmDlg('Voreinstellungen neu einlesen?',
        'Für alle zugeordneten Originale mit XMP/AAE-Abzeichen werden die Begleitdateien im Import-Ordner neu übersetzt und die Voreinstellung ersetzt. ' +
        'Originale mit gespeicherter Version bleiben, wie sie sind; ein offener Entwurf auch (er beruht dann auf der alten Voreinstellung).', 'Neu einlesen')) return;
      st.refreshing = '…';
      this.render();
      try {
        let r = await api('/api/import/refresh-presets', { method: 'POST' });
        while (r.running) {
          await new Promise((res) => setTimeout(res, 600));
          r = await api('/api/import/refresh-presets');
          st.refreshing = r.total ? `${r.done}/${r.total}` : '…';
          if (this.el?.isConnected) this.render();
        }
        const x = r.result || {};
        const n = x.changed?.length || 0;
        const what = [...new Set((x.changed || []).flatMap((c) => c.keys))].map((k) => ({ temp: 'Weißabgleich', tint: 'Weißabgleich', geometry: 'Zuschnitt/Drehung', exposure: 'Belichtung',
          contrast: 'Kontrast', highlights: 'Lichter', shadows: 'Tiefen', whites: 'Weiß', blacks: 'Schwarz', texture: 'Textur', clarity: 'Klarheit', dehaze: 'Dunst',
          vibrance: 'Dynamik', saturation: 'Sättigung', hsl: 'Farbmischer', grading: 'Color Grading', curve: 'Gradationskurve', sharpen: 'Schärfen',
          nr: 'Rauschreduzierung', vignette: 'Vignette', grain: 'Körnung', lens: 'Objektivkorrektur', masks: 'Masken' }[k] || k));
        toast([n ? `${n} ${n === 1 ? 'Voreinstellung' : 'Voreinstellungen'} aktualisiert (${[...new Set(what)].join(', ')}).` : 'Keine Voreinstellung hat sich geändert.',
          x.same ? `${x.same} unverändert.` : '', x.versions ? `${x.versions} mit gespeicherter Version übersprungen.` : '',
          x.missing ? `${x.missing} ohne XMP/AAE im durchsuchten Import-Ordner.` : '', x.failed ? `${x.failed} fehlgeschlagen (Protokoll).` : ''].filter(Boolean).join(' '),
        { ms: 10000, error: !!x.failed });
      } catch (e) {
        toast('Fehler: ' + e.message, { error: true });
      }
      st.refreshing = null;
      this.render();
    },

    // the big picture of a thumbnail: on hover (mouse), on a long press (touch)
    zoom(list) {
      this.hideZoom = attachZoom(list);
    },

    // the folders with how many files in each group - shows e.g. a folder that never went to Immich
    dirPanel(allScan, dirOf) {
      const st = this.state;
      if (!allScan.length) return null;
      const dirs = new Map();
      for (const it of allScan) {
        const d = dirOf(it);
        const c = dirs.get(d) || { sure: 0, unsure: 0, none: 0, present: 0, n: 0 };
        c[it.status]++; c.n++;
        dirs.set(d, c);
      }
      const never = (c) => c.n >= 3 && c.none / c.n >= 0.8;
      const rows = [...dirs].sort((a, b) => (never(b[1]) - never(a[1])) || (b[1].none / b[1].n - a[1].none / a[1].n) || a[0].localeCompare(b[0], 'de'));
      const nNever = rows.filter(([, c]) => never(c)).length;
      const pct = (v, c) => `${(100 * v / c.n).toFixed(1)}%`;
      const det = h('details', { class: 'imp-dirs', id: 'imp-dirs' },
        h('summary', {}, `Ordner (${dirs.size})`, nNever ? h('span', { class: 'warn' }, ` · ${nNever} ${nNever === 1 ? 'Ordner' : 'Ordner'} fast ohne Partner – vielleicht nie in Immich hochgeladen`) : null,
          st.dir != null ? h('span', { class: 'muted' }, ` · gefiltert: /${st.dir}`) : null),
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Ordner'), h('th', {}, 'Dateien'), h('th', {}, 'Sicher'), h('th', {}, 'Unsicher'), h('th', {}, 'Ohne Partner'), h('th', {}, 'Schon in Immich'), h('th', {}, ''))),
          h('tbody', {}, ...rows.map(([d, c]) => {
            const tr = h('tr', { class: (never(c) ? 'never' : '') + (st.dir === d ? ' active' : ''), 'data-dir': d, title: st.dir === d ? 'Filter aufheben' : 'Nur diesen Ordner zeigen' },
              h('td', { class: 'name' }, '/' + d, never(c) ? h('span', { class: 'warn small-text' }, ' nie hochgeladen?') : null),
              h('td', {}, String(c.n)), h('td', {}, c.sure || '–'), h('td', {}, c.unsure || '–'), h('td', {}, c.none || '–'), h('td', {}, c.present || '–'),
              h('td', {}, h('span', { class: 'imp-dirbar' },
                ...['sure', 'unsure', 'none', 'present'].map((k) => (c[k] ? h('i', { class: k, style: `width:${pct(c[k], c)}` }) : null)))));
            tr.addEventListener('click', () => { st.dir = st.dir === d ? null : d; st.shown = 200; this.render(); });
            return tr;
          }))));
      det.open = st.dirsOpen;
      det.addEventListener('toggle', () => { st.dirsOpen = det.open; });
      return det;
    },

    // several photos it could be: pick one (with how alike each is to the original)
    candStrip(it) {
      const cs = it.cands || [];
      if (cs.length < 2 || !(it.status === 'unsure' || it.chosen || it.kind === 'duplicates')) return null;
      return h('div', { class: 'imp-cands' }, h('span', { class: 'muted small-text' }, 'Kandidaten (Ähnlichkeit):'), ...cs.map((c) => {
        const b = h('button', { class: 'imp-cand' + (c.id === it.target?.id ? ' active' : ''), 'data-id': c.id,
          title: `${c.name} · ${fmtTime(c.time)}${c.camera ? ' · ' + c.camera : ''}` },
        h('img', { src: `/api/thumb/${c.id}`, loading: 'lazy', alt: '', class: 'imp-zoom', 'data-big': `/api/thumb/${c.id}?size=preview`,
          'data-cap': `Kandidat: ${c.name} · ${fmtTime(c.time)}${c.sim == null ? '' : ` · Ähnlichkeit ${Math.round(Math.max(0, c.sim) * 100)} %`}` }),
        h('span', {}, c.sim == null ? '–' : `${Math.round(Math.max(0, c.sim) * 100)} %`));
        b.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          try {
            const r = await api('/api/import/choose', { method: 'POST', json: { file: it.file, target: c.id } });
            Object.assign(it, r.item);
            this.render();
          } catch (e) { toast(e.message, { error: true }); }
        });
        return b;
      }));
    },

    row(it, pickable) {
      const st = this.state;
      const cb = h('input', { type: 'checkbox', disabled: !pickable, checked: pickable && st.selected.has(it.file) });
      cb.addEventListener('change', () => { cb.checked ? st.selected.add(it.file) : st.selected.delete(it.file); this.render(); });
      const t = it.target;
      const row = h('div', { class: 'pair imp-row' + (pickable && st.selected.has(it.file) ? ' selected' : '') + (it.status === 'unsure' ? ' unsure' : ''), 'data-file': it.file },
        cb,
        h('div', { class: 'pa' }, h('img', { src: `/api/import/thumb?f=${encodeURIComponent(it.file)}`, loading: 'lazy', alt: '', class: 'imp-zoom',
          'data-big': `/api/import/thumb?f=${encodeURIComponent(it.file)}&size=large`, 'data-cap': `Original: ${it.name}` }), h('div', {},
          h('div', { class: 'name', title: it.file }, it.name),
          h('div', { class: 'muted' }, [fmtTime(it.time), fmtBytes(it.size)].join(' · ')),
          h('div', { class: 'muted small-text' }, [it.camera, it.file.includes('/') ? it.file.slice(0, it.file.lastIndexOf('/')) : ''].filter(Boolean).join(' · ')),
          it.xmp ? h('div', { class: 'small-text imp-xmp', title: it.xmp.file }, 'XMP: ' + xmpText(it.xmp)) : null,
          it.aae ? h('div', { class: 'small-text imp-xmp imp-aae', title: it.aae.file }, 'AAE: ' + (it.aae.unsupported ? `nicht übernehmbar (${it.aae.unsupported})` : (it.aae.develop || []).join(', ') || 'keine Änderungen')) : null)),
        h('span', { class: 'arrow' }, t ? '→' : ''),
        t ? h('div', { class: 'pa' }, h('img', { src: `/api/thumb/${t.id}`, loading: 'lazy', alt: '', class: 'imp-zoom',
          'data-big': `/api/thumb/${t.id}?size=preview`, 'data-cap': `Immich: ${t.name}` }), h('div', {},
          h('div', { class: 'name' }, t.name),
          h('div', { class: 'muted' }, fmtTime(t.time)),
          h('div', { class: it.status === 'unsure' ? 'warn small-text' : 'muted small-text' }, it.reason),
          t.fake ? h('div', { class: 'muted small-text' }, 'Ziel ist ein falsches RAW – Tipp: vorher unter „Falsche RAWs“ korrigieren') : null,
          this.candStrip(it)))
          : h('div', { class: 'muted' }, it.reason),
        t ? h('a', { href: `#/edit/${t.id}`, class: 'open', title: 'Foto in Darkroom öffnen' }, 'Öffnen') : h('span', {}));
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('a, input') || !pickable) return;
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      });
      return row;
    },

    // folder picker: browse the subfolders of the import folder, scan one of them
    async pickFolder(start) {
      const st = this.state;
      const body = h('div', { class: 'imp-picker' });
      const crumbs = h('div', { class: 'imp-crumbs' });
      const choose = h('button', { class: 'primary' }, 'Diesen Ordner durchsuchen');
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      let cur = start || '';
      const show = async (path) => {
        body.innerHTML = '<div class="hint"><span class="spinner"></span> Lädt…</div>';
        let d;
        try { d = await api(`/api/import/dirs?path=${encodeURIComponent(path)}`); } catch (e) {
          if (path) return show(''); // folder gone: back to the top
          body.textContent = 'Fehler: ' + e.message; return;
        }
        cur = d.path;
        crumbs.innerHTML = '';
        const parts = cur ? cur.split('/') : [];
        const top = h('a', { href: '#', 'data-path': '' }, st.data?.dir || '/import');
        crumbs.append(top);
        parts.forEach((p, i) => crumbs.append(' / ', h('a', { href: '#', 'data-path': parts.slice(0, i + 1).join('/') }, p)));
        crumbs.querySelectorAll('a').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); show(a.dataset.path); }));
        body.innerHTML = '';
        if (cur) {
          const up = h('div', { class: 'imp-dir up' }, '↩ ', h('span', {}, '..'));
          up.addEventListener('click', () => show(parts.slice(0, -1).join('/')));
          body.append(up);
        }
        for (const x of d.dirs) {
          const row = h('div', { class: 'imp-dir', 'data-path': x.path }, '📁 ', h('span', { class: 'n' }, x.name),
            h('span', { class: 'muted small-text' }, [x.files ? `${x.files} ${x.files === 1 ? 'Bild' : 'Bilder'}` : '', x.sub ? 'Unterordner' : ''].filter(Boolean).join(' · ')));
          row.addEventListener('click', () => show(x.path));
          body.append(row);
        }
        if (!d.dirs.length) body.append(h('div', { class: 'muted', style: 'padding:8px' }, 'Keine Unterordner.'));
        choose.textContent = `„/${cur}“ durchsuchen`;
        here.textContent = d.files ? `${d.files} ${d.files === 1 ? 'Bild' : 'Bilder'} direkt in diesem Ordner, dazu alle Unterordner.` : 'Durchsucht wird der gewählte Ordner samt Unterordnern.';
      };
      choose.addEventListener('click', () => {
        st.folder = cur;
        modal(null);
        this.load(true);
      });
      const here = h('p', { class: 'hint' });
      modal([h('h3', {}, 'Ordner wählen'), crumbs, body, here,
        h('div', { class: 'actions' }, cancel, choose)], { size: 'wide' });
      await show(cur);
    },

    // single: upload as photos of their own (no partner), else into the stacks of their partners
    confirm(sel, single = false) {
      const unsure = sel.filter((it) => it.status === 'unsure').length;
      const bytes = sel.reduce((s, it) => s + (it.size || 0), 0);
      const go = h('button', { class: 'primary' }, single ? `${sel.length} importieren` : `${sel.length} zuordnen`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      // optional: the Immich photos (and the originals) into an album - e.g. named like the folder
      const folder = (this.state.data?.scan?.path || '').split('/').pop();
      const st = this.state;
      const mode = h('div', { class: 'imp-mode' });
      let am = single ? st.singleAlbumMode || 'folders' : st.albumMode || 'none';
      const radio = (v, label) => {
        const r = h('input', { type: 'radio', name: 'imp-am', value: v, id: v === 'one' ? 'imp-album-on' : `imp-am-${v}`, checked: am === v });
        r.addEventListener('change', () => { am = v; sync(); });
        return h('label', { class: 'row gap' }, r, label);
      };
      const albumOn = { get checked() { return am === 'one'; } };
      const albumName = h('input', { type: 'text', id: 'imp-album', list: 'imp-albums', value: folder || this.state.albumName || '', placeholder: 'Albumname', disabled: true, style: 'flex:1;min-width:0' });
      const albumList = h('datalist', { id: 'imp-albums' });
      const albumHint = h('div', { class: 'hint' });
      const oneBadge = h('span', { class: 'alb-badge', id: 'imp-album-badge' });
      let known = [];
      const hint = () => {
        const n = albumName.value.trim();
        const s = albumState(n, known, albumOn.checked);
        setAlbumBadge(oneBadge, s, albumName);
        oneBadge.classList.toggle('hidden', !albumOn.checked);
        albumHint.textContent = !albumOn.checked ? '' : !n ? 'Bitte einen Namen eingeben.' : s.kind === 'old' ? `Vorhandenes Album „${s.name}“ (${s.album.count} Fotos) – die Fotos kommen dazu.` : `Neues Album „${n}“ wird angelegt.`;
        go.disabled = albumOn.checked && !n;
      };
      albumName.addEventListener('input', hint);
      // one album per folder: every folder without subfolders (with photos of the selection);
      // a folder with subfolders is no album - its photos go into none
      const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '');
      const dirs = new Set((st.data?.scan?.items || []).map((it) => dirOf(it.file)));
      const hasSub = (d) => [...dirs].some((x) => x !== d && (d === '' || x.startsWith(d + '/')));
      const groups = new Map();
      for (const it of sel) { const d = dirOf(it.file); if (!groups.has(d)) groups.set(d, []); groups.get(d).push(it); }
      const leafs = [...groups.keys()].filter((d) => !hasSub(d)).sort((a, b) => a.localeCompare(b, 'de'));
      const parents = [...groups.keys()].filter((d) => hasSub(d)).sort();
      const fold = st.folderAlbums || (st.folderAlbums = {});
      const rootName = (st.data?.scan?.path || '').split('/').pop() || (st.data?.dir || 'Import').split('/').pop();
      const fRows = leafs.map((d) => {
        const cfg = fold[d] || (fold[d] = { on: true, name: d ? d.split('/').pop() : rootName });
        const cb = h('input', { type: 'checkbox', checked: cfg.on });
        const name = h('input', { type: 'text', value: cfg.name, list: 'imp-albums', placeholder: 'Albumname' });
        const note = h('span', { class: 'alb-badge' });
        const n = groups.get(d).length;
        const row = h('div', { class: 'imp-falb', 'data-dir': d }, cb, h('div', { class: 'imp-falb-main' }, h('div', { class: 'alb-one' }, name, note),
          h('div', { class: 'muted small-text', title: d || '/' }, `/${d} · ${n} ${n === 1 ? 'Foto' : 'Fotos'}`)));
        const r = { d, cb, name, row, st: null };
        r.upd = () => {
          cfg.on = cb.checked; cfg.name = name.value; name.disabled = !cb.checked; row.classList.toggle('off', !cb.checked);
          r.st = albumState(name.value, known, cb.checked);
          setAlbumBadge(note, r.st, name);
          fSum.textContent = albumSummary(fRows.map((x) => x.st || albumState(x.name.value, known, x.cb.checked)));
          sync(true);
        };
        cb.addEventListener('change', r.upd); name.addEventListener('input', r.upd);
        return r;
      });
      const fSum = h('div', { class: 'alb-sum', id: 'imp-alb-sum' });
      const fBox = h('div', { class: 'imp-falbs' },
        leafs.length ? h('div', { class: 'imp-falb-all row gap' }, (() => {
          const all = h('button', { class: 'small', type: 'button' }, 'Alle');
          const none = h('button', { class: 'small', type: 'button' }, 'Keine');
          all.onclick = () => fRows.forEach((r) => { r.cb.checked = true; r.upd(); });
          none.onclick = () => fRows.forEach((r) => { r.cb.checked = false; r.upd(); });
          return h('span', { class: 'row gap' }, all, none);
        })(), h('span', { class: 'muted small-text' }, `${leafs.length} ${leafs.length === 1 ? 'Ordner' : 'Ordner'} ohne Unterordner – Name änderbar, gleicher Name = ein Album`)) : null,
        fSum,
        h('div', { class: 'imp-falb-list' }, ...fRows.map((r) => r.row)),
        !leafs.length ? h('div', { class: 'hint' }, 'Keine Ordner ohne Unterordner in der Auswahl.') : null,
        parents.length ? h('div', { class: 'hint' }, `Nicht als Album (haben Unterordner): ${parents.map((d) => '/' + d).join(', ')} – ${((n) => `${n} ${n === 1 ? 'Foto' : 'Fotos'} von dort ${n === 1 ? 'kommt' : 'kommen'}`)(parents.reduce((n, d) => n + groups.get(d).length, 0))} in kein Album.`) : null);
      function sync(fromRow) {
        albumName.disabled = am !== 'one';
        fBox.classList.toggle('hidden', am !== 'folders');
        if (!fromRow && am === 'folders') fRows.forEach((r) => r.upd());
        hint();
        if (am === 'folders') go.disabled = fRows.some((r) => r.cb.checked && !r.name.value.trim());
      }
      mode.append(h('div', {}, 'Album:'), radio('none', 'Keins'), h('div', { class: 'imp-album' }, radio('one', 'Alle in ein Album:'), albumName, oneBadge, albumList),
        radio('folders', leafs.length > 1 ? `Ein Album je Unterordner (${leafs.length})` : 'Album aus dem Ordner'), fBox);
      // XMP sidecars: metadata into Immich, develop settings as start settings of the original
      const withXmp = sel.filter((it) => it.xmp);
      const withAae = sel.filter((it) => it.aae?.develop?.some((n) => !/nicht übernommen$/.test(n)));
      const xMeta = h('input', { type: 'checkbox', id: 'imp-xmp-meta', checked: this.state.xmpMeta !== false });
      const xDev = h('input', { type: 'checkbox', id: 'imp-xmp-dev', checked: this.state.xmpDevelop !== false });
      const nDev = withXmp.filter((it) => it.xmp.develop?.length).length;
      const nSide = new Set([...withXmp, ...withAae]).size;
      const xmpBox = nSide ? h('div', { class: 'imp-xmp-box' },
        h('div', {}, [withXmp.length ? `${withXmp.length} ${withXmp.length === 1 ? 'Original hat' : 'Originale haben'} eine XMP-Datei` : '',
          withAae.length ? `${withAae.length} ${withAae.length === 1 ? 'Original hat' : 'Originale haben'} eine AAE-Datei (Bearbeitung aus Apple Fotos)` : ''].filter(Boolean).join(', ') + ':'),
        withXmp.length ? h('label', { class: 'row gap' }, xMeta, single ? 'Metadaten übernehmen (Bewertung, Stichwörter, Beschreibung)' : 'Metadaten übernehmen (Bewertung, Stichwörter, Beschreibung – auch aufs Foto oben im Stapel, ohne dort Vorhandenes zu überschreiben)') : null,
        h('label', { class: 'row gap' }, xDev, `Entwicklung als Voreinstellung übernehmen (${new Set([...withXmp.filter((it) => it.xmp.develop?.length), ...withAae]).size} mit Zuschnitt/Reglern${withAae.length ? '; AAE: Zuschnitt genau, Licht/Farbe/Filter angenähert' : ''}) – gilt beim Öffnen im Editor, kein Entwurf`)) : null;
      api('/api/albums').then((al) => { known = al; al.forEach((a) => albumList.append(h('option', { value: a.name }))); sync(); }).catch(() => {});
      go.addEventListener('click', async () => {
        go.disabled = true; cancel.disabled = true;
        const album = albumOn.checked ? albumName.value.trim() : null;
        if (album) this.state.albumName = album;
        if (single) st.singleAlbumMode = am; else st.albumMode = am;
        const fa = (it) => { const d = dirOf(it.file), r = am === 'folders' && fRows.find((x) => x.d === d); return r && r.cb.checked ? r.name.value.trim() || null : null; };
        try {
          this.state.xmpMeta = xMeta.checked; this.state.xmpDevelop = xDev.checked;
          this.state.data = await api('/api/import/apply', { method: 'POST', json: { album, xmpMeta: xMeta.checked, xmpDevelop: xDev.checked, items: sel.map((it) => (single ? { file: it.file, single: true, album: fa(it) } : { file: it.file, target: it.target.id, album: fa(it) })) } });
          modal(null);
          this.render();
          this.poll();
        } catch (e) {
          toast('Fehler: ' + e.message, { error: true });
          go.disabled = false; cancel.disabled = false;
        }
      });
      const raws = single ? sel.filter((it) => /\.(cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw)$/i.test(it.name)) : [];
      const stem = (it) => `${dirOf(it.file)}/${it.name.replace(/\.[^.]+$/, '').toLowerCase()}`;
      const nPairs = single ? raws.filter((r) => sel.some((o) => o !== r && !raws.includes(o) && stem(o) === stem(r))).length : 0;
      if (single) {
        modal([
          h('h3', {}, `${sel.length} ${sel.length === 1 ? 'Datei' : 'Dateien'} ohne Zuordnung importieren?`),
          h('p', {}, `${sel.length} ${sel.length === 1 ? 'Datei' : 'Dateien'}, zusammen ${fmtBytes(bytes)}${unsure ? ` – davon ${unsure} unsicher zugeordnete, die damit nicht gestapelt werden` : ''}.`),
          h('ul', { class: 'hint' },
            h('li', {}, 'Ohne Zuordnung: jede Datei wird ein eigenes Foto in Immich (Datum aus den Aufnahmedaten).'),
            nPairs ? h('li', {}, `${nPairs} RAW mit gleichnamigem JPEG/HEIC im selben Ordner: gestapelt, das JPEG oben.`) : null,
            h('li', {}, 'Schon vorhandene Dateien erkennt Immich und legt sie nicht doppelt an.'),
            h('li', {}, 'Der Sicherungsordner bleibt unverändert.')),
          xmpBox,
          mode,
          albumHint,
          h('div', { class: 'actions' }, cancel, go),
        ]);
        sync();
        return;
      }
      modal([
        h('h3', {}, `${sel.length} ${sel.length === 1 ? 'Original' : 'Originale'} hochladen und stapeln?`),
        h('p', {}, `${sel.length} ${sel.length === 1 ? 'Datei' : 'Dateien'}, zusammen ${fmtBytes(bytes)}${unsure ? ` – davon ${unsure} unsicher zugeordnet` : ''}.`),
        h('ul', { class: 'hint' },
          h('li', {}, 'Jedes Original kommt in den Stapel seines Fotos; das Foto in Immich bleibt oben sichtbar.'),
          h('li', {}, 'Alben, Favorit, Stichwörter und Sichtbarkeit (Archiv, gesperrt) werden übernommen.'),
          h('li', {}, 'Der Sicherungsordner bleibt unverändert.')),
        xmpBox,
        mode,
        albumHint,
        h('div', { class: 'actions' }, cancel, go),
      ]);
      sync();
    },
  };

  // ------------------------------------------------------------------ tool: stacks in albums (only the top photo)
  const stackAlbumTool = {
    id: 'stackalbums',
    title: 'Stapel in Alben',
    state: { data: null, busy: false },

    async load(check) {
      const st = this.state;
      if (check) {
        st.busy = true; this.render();
        try { st.data = await api('/api/stack-albums'); } catch (e) { toast('Stapel in Alben: ' + e.message, { error: true }); }
        st.busy = false;
      }
      this.render();
    },

    async fix() {
      const st = this.state;
      st.busy = true; this.render();
      try {
        const r = await api('/api/stack-albums/fix', { method: 'POST' });
        toast(`${r.count} ${r.count === 1 ? 'Foto' : 'Fotos'} aus Alben genommen – oben im Stapel liegt jeweils das Titelbild.` +
          (r.failed.length ? ` Nicht möglich bei ${r.failed.map((f) => f.album).join(', ')}: ${r.failed[0].error}` : ''), { error: !!r.failed.length, ms: 9000 });
      } catch (e) { toast('Fehler: ' + e.message, { error: true }); }
      st.busy = false;
      await this.load(true);
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state, d = st.data;
      el.innerHTML = '';
      const head = h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' },
          'Immich faltet Stapel nur in der Zeitleiste zusammen – in einem Album erscheint jedes Foto des Stapels einzeln. ',
          'Darkroom legt deshalb nur das oberste Foto eines Stapels in Alben. Ältere Stapel (oder in Immich selbst einsortierte Fotos) ',
          'lassen sich hier aufräumen: die Fotos unterhalb verlassen das Album, das oberste kommt hinein, falls es fehlt. ',
          'Es wird nichts gelöscht.'));
      const checkBtn = h('button', { id: 'sa-check', disabled: st.busy }, st.busy ? 'Prüfe…' : d ? 'Neu prüfen' : 'Alben prüfen');
      checkBtn.addEventListener('click', () => this.load(true));
      const fixBtn = h('button', { id: 'sa-fix', class: 'primary', disabled: st.busy || !d?.count }, d?.count ? `${d.count} ${d.count === 1 ? 'Foto' : 'Fotos'} aufräumen` : 'Aufräumen');
      fixBtn.addEventListener('click', () => this.fix());
      const bar = h('div', { class: 'tool-bar' }, checkBtn, h('span', { class: 'grow' }), fixBtn);
      const list = h('div', { class: 'pair-list', id: 'sa-list' });
      if (!d) list.append(h('div', { class: 'empty' }, 'Noch nicht geprüft.'));
      else if (!d.albums.length) list.append(h('div', { class: 'empty' }, 'Alles in Ordnung: in keinem Album liegen Fotos unterhalb eines Stapels.'));
      else for (const a of d.albums) {
        list.append(h('div', { class: 'geo-row sa-row' }, h('div', { class: 'name' }, a.name || 'Album'),
          h('div', { class: 'muted small-text' }, `${a.count} ${a.count === 1 ? 'Foto' : 'Fotos'} unterhalb eines Stapels`)));
      }
      el.append(head, bar, list);
    },
  };

  // ------------------------------------------------------------------ tool: photos not the right way up
  const ROT_LABEL = { 0: 'so lassen', 1: '↻ 90°', 2: '180°', 3: '↺ 90°' };
  const ROT_LOSSLESS = new Set(['jpg', 'jpeg', 'tif', 'tiff', 'dng']);
  const rotateTool = {
    id: 'rotation',
    title: 'Falsch gedreht',
    state: { data: null, selected: new Set(), choice: {}, timer: null, album: '', tab: 'sure', albums: null },

    async load(refresh) {
      const st = this.state;
      try {
        if (!st.albums) api('/api/albums').then((a) => { st.albums = a; this.render(); }).catch(() => {});
        st.data = await api(refresh ? '/api/rotation/scan' : '/api/rotation', refresh ? { method: 'POST', json: { album: st.album || null } } : undefined);
        if (refresh || !st.selected.size) this.preselect();
      } catch (e) {
        toast('Falsch gedreht: ' + e.message, { error: true, ms: 8000 });
      }
      this.render();
      this.poll();
    },

    // sure ones that can be turned without loss are selected right away
    preselect() {
      const st = this.state;
      st.selected = new Set((st.data?.scan?.items || []).filter((it) => it.status === 'sure' && ROT_LOSSLESS.has(it.ext)).map((it) => it.id));
    },

    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      if (!st.data || !(st.data.scan.running || st.data.fix.running)) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        const was = { scan: st.data.scan.running, fix: st.data.fix.running };
        try { st.data = await api('/api/rotation'); } catch { /* next try */ }
        if (was.scan && !st.data.scan.running) this.preselect();
        if (was.fix && !st.data.fix.running) {
          const f = st.data.fix;
          f.fixed.forEach((x) => st.selected.delete(x.id));
          toast(`${f.fixed.length} ${f.fixed.length === 1 ? 'Foto' : 'Fotos'} gedreht (verlustfrei, alte Datei im Immich-Papierkorb).` +
            (f.failed.length ? ` ${f.failed.length} nicht möglich: ${f.failed[0].error}` : ''), { error: !!f.failed.length, ms: 9000 });
        }
        this.render();
        this.poll();
      }, 800);
    },

    rotOf(it) { return this.state.choice[it.id] ?? it.rot; },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state;
      const scan = st.data?.scan, fix = st.data?.fix;
      const all = scan?.items || [];
      const items = all.filter((it) => (st.tab === 'sure' ? it.status === 'sure' : it.status !== 'sure'));
      const can = (it) => ROT_LOSSLESS.has(it.ext) && this.rotOf(it) !== 0;
      const sel = all.filter((it) => can(it) && st.selected.has(it.id));
      el.innerHTML = '';
      const head = h('div', { class: 'tool-head' },
        h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Findet Fotos, die nicht richtig herum stehen – etwa Hochformat-Fotos älterer Kameras ohne Lagesensor, die liegend gespeichert sind. ',
          'Jedes Foto wird der Immich-KI (CLIP, wie bei der KI-Automatik) in vier Drehungen gezeigt; die natürlichste gewinnt. Von Immich erkannte Gesichter sprechen für „steht schon richtig“. ',
          'Gedreht wird verlustfrei: nur die Drehangabe der Datei ändert sich (JPEG, TIFF, DNG). Die neue Datei übernimmt Alben, Favorit, Stichwörter, Stapel …, die alte kommt in den Immich-Papierkorb.'),
        h('p', { class: 'muted' }, h('b', {}, 'Sicher'), ': die KI ist sich deutlich einig. ', h('b', {}, 'Prüfen'), ': eher gedreht – bitte anhand der Vorschau entscheiden. RAW und HEIC bitte im Editor drehen und als Version speichern.'));
      if (st.data && !st.data.ml) {
        el.append(head, h('div', { class: 'empty', style: 'text-align:left' },
          h('p', {}, 'Dafür braucht Darkroom die Immich-KI (Machine Learning).'),
          h('p', { class: 'muted' }, 'Unter Einstellungen → KI die Adresse eintragen, z. B. http://192.168.1.20:3003.')));
        return;
      }
      const busy = scan?.running || fix?.running;
      const scope = albumCombo({ albums: st.albums || [], value: st.album || '', disabled: busy, id: 'rot-album', onChange: (v) => { st.album = v; } });
      const scanBtn = h('button', { disabled: busy, class: scan?.scannedAt ? '' : 'primary', id: 'rot-scan' },
        scan?.running ? `${scan.phase || 'Suche'}… ${scan.total ? `${scan.done}/${scan.total}` : ''}` : (scan?.scannedAt ? 'Neu suchen' : 'Fotos prüfen'));
      scanBtn.addEventListener('click', () => this.load(true));
      const stop = scan?.running ? h('button', { onclick: async () => { st.data = await api('/api/rotation/stop', { method: 'POST' }); this.render(); } }, 'Anhalten') : null;
      const go = h('button', { class: 'primary', id: 'rot-go', disabled: !sel.length || busy }, fix?.running ? `Dreht… ${fix.done}/${fix.total}` : `${sel.length} drehen`);
      go.addEventListener('click', () => this.confirm(sel));
      const nSure = all.filter((it) => it.status === 'sure').length;
      const tabs = h('div', { class: 'imp-tabs' }, ...[['sure', `Sicher (${nSure})`], ['unsure', `Prüfen (${all.length - nSure})`]].map(([k, label]) => {
        const b = h('button', { class: 'small' + (st.tab === k ? ' active' : ''), 'data-tab': k }, label);
        b.addEventListener('click', () => { st.tab = k; this.render(); });
        return b;
      }));
      const bar = h('div', { class: 'tool-bar' }, scope, scanBtn, stop, tabs, h('span', { class: 'grow' }),
        scan?.scannedAt ? h('span', { class: 'muted' }, `${scan.photos} Fotos geprüft · ausgewählt: `, h('b', {}, String(sel.length))) : null, go);
      const list = h('div', { class: 'pair-list rot-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !all.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ` ${scan.phase || ''}… ${scan.total ? `${scan.done} von ${scan.total}` : ''}`));
      else if (!items.length) list.append(h('div', { class: 'empty' }, scan?.scannedAt ? 'Keine Fotos in dieser Gruppe.' : 'Noch nicht geprüft.'));
      else for (const it of items.slice(0, 300)) list.append(this.row(it, can));
      if (items.length > 300) list.append(h('div', { class: 'muted', style: 'padding:10px' }, `… und ${items.length - 300} weitere (erst diese drehen oder abhaken).`));
      el.append(head, bar, list);
    },

    row(it, can) {
      const st = this.state;
      const rot = this.rotOf(it);
      const lossless = ROT_LOSSLESS.has(it.ext);
      const cb = h('input', { type: 'checkbox', disabled: !can(it), checked: can(it) && st.selected.has(it.id) });
      cb.addEventListener('change', () => { cb.checked ? st.selected.add(it.id) : st.selected.delete(it.id); this.render(); });
      const img = (r) => h('div', { class: 'rot-thumb' }, h('img', { src: `/api/thumb/${it.id}`, loading: 'lazy', alt: '', style: r ? `transform:rotate(${r * 90}deg)` : '' }));
      const choose = h('div', { class: 'rot-choose' }, ...[1, 2, 3, 0].map((r) => {
        const b = h('button', { class: 'small' + (rot === r ? ' active' : ''), 'data-rot': r, title: r ? `So drehen: ${ROT_LABEL[r]}` : 'Steht richtig – nicht mehr vorschlagen' }, ROT_LABEL[r]);
        b.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          if (r === 0) { // steht richtig: remembered
            try { st.data = await api('/api/rotation/mark', { method: 'POST', json: { id: it.id, rot: 0 } }); st.selected.delete(it.id); } catch (e) { toast(e.message, { error: true }); }
          } else { st.choice[it.id] = r; if (lossless) st.selected.add(it.id); }
          this.render();
        });
        return b;
      }));
      const p = Math.round(Math.max(...it.p) * 100);
      const row = h('div', { class: 'pair rot-row' + (st.selected.has(it.id) && can(it) ? ' selected' : ''), 'data-id': it.id },
        cb, img(0), h('span', { class: 'arrow' }, '→'), img(rot),
        h('div', { class: 'rot-info' },
          h('div', { class: 'name', title: it.name }, it.name),
          h('div', { class: 'muted small-text' }, [it.time ? fmtDate(it.time) : '', it.by === 'faces' ? `Gesichter: ${it.label}` : `KI: ${it.label} (${p} %)`, it.faces ? `${it.faces} Gesicht${it.faces === 1 ? '' : 'er'}` : ''].filter(Boolean).join(' · ')),
          lossless ? null : h('div', { class: 'warn small-text' }, `${it.ext.toUpperCase() || 'Format'}: nicht verlustfrei drehbar – im Editor drehen und als Version speichern`),
          choose),
        h('a', { href: `#/edit/${it.id}`, class: 'open', title: 'In Darkroom öffnen' }, 'Öffnen'));
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('a, input, button') || !can(it)) return;
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      });
      return row;
    },

    confirm(sel) {
      const go = h('button', { class: 'primary' }, `${sel.length} drehen`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      go.addEventListener('click', async () => {
        go.disabled = cancel.disabled = true;
        try {
          this.state.data = await api('/api/rotation/fix', { method: 'POST', json: { items: sel.map((it) => ({ id: it.id, rot: this.rotOf(it) })) } });
          modal(null); this.render(); this.poll();
        } catch (e) { toast('Fehler: ' + e.message, { error: true }); go.disabled = cancel.disabled = false; }
      });
      modal([
        h('h3', {}, `${sel.length} ${sel.length === 1 ? 'Foto' : 'Fotos'} drehen?`),
        h('ul', { class: 'hint' },
          h('li', {}, 'Verlustfrei: nur die Drehangabe der Datei ändert sich, die Bilddaten bleiben gleich.'),
          h('li', {}, 'Die gedrehte Datei ersetzt das Original in Immich und übernimmt Alben, Favorit, Freigaben, Stichwörter, Bewertung, Beschreibung, Ort und Stapel.'),
          h('li', {}, 'Die alte Datei kommt in den Immich-Papierkorb und lässt sich dort wiederherstellen. Gesichter erkennt Immich neu.'),
          h('li', {}, 'Fotos mit gespeicherten Darkroom-Versionen werden übersprungen.')),
        h('div', { class: 'actions' }, cancel, go),
      ]);
    },
  };

  // ------------------------------------------------------------------ tool: the same shot twice
  const DUP_WHY = { turned: 'gedreht', crop: 'anderer Ausschnitt', flat: 'zu wenig zu erkennen für einen sicheren Vergleich',
    differs: 'nicht genau gleich – Serienbild oder bearbeitet?', better: 'gleiches Bild und die bessere Datei, aber die andere ist gesperrt', swap: '', burst: 'fortlaufende Dateinamen – Serienbild?' };
  // the reasons to narrow the list down by (a group can have several)
  const DUP_CATS = {
    sure: [['maker', 'Neu gespeichert, Kameradaten fehlen'], ['small', 'Kleinere Auflösung'], ['quant', 'Stärker komprimiert'], ['same', 'Kaum ein Unterschied'], ['lock', 'Gesperrt (Stapel, Versionen …)']],
    unsure: [['swap', 'Bessere Datei gehört in den Stapel (Tausch)'], ['name', 'Gleicher Dateiname – bearbeitet?'], ['near', 'Fast gleich'], ['time', 'Andere Uhrzeit (Zeitzone)'], ['crop', 'Anderer Ausschnitt'], ['turned', 'Gedreht'],
      ['burst', 'Fortlaufende Dateinamen – Serienbild?'], ['other', 'Deutlich verschieden – Serienbild?'], ['better', 'Bessere Datei, andere gesperrt'], ['flat', 'Zu wenig zu erkennen'], ['lock', 'Gesperrt (Stapel, Versionen …)']],
  };
  // IMG_1234.JPG, IMG_E1234.HEIC, IMG_1234 (1).jpg, IMG_1234-edited.jpg: the same name
  const dupName = (n) => (n || '').toLowerCase().replace(/\.[^.]+$/, '').replace(/( ?\(\d+\)|~\d+|[ _-](edited|bearbeitet|kopie|copy))+$/, '').replace(/^img_e(?=\d)/, 'img_');
  function dupCats(it) {
    const k = it.assets.find((x) => x.id === it.keep) || it.assets[0], out = new Set(), px = (x) => (x.w || 0) * (x.h || 0);
    for (const x of it.assets) {
      if (x === k) continue;
      if (x.lock && !(x.swap && !k.stackId)) out.add('lock');
      if (it.status === 'sure') {
        const n = out.size;
        if (k.maker && !x.maker) out.add('maker');
        if (px(x) < px(k) * 0.97) out.add('small'); else if (k.quant && x.quant > k.quant * 1.1) out.add('quant');
        if (out.size === n) out.add('same');
      } else {
        const c = x.cmp || {};
        out.add(c.why !== 'differs' ? c.why || 'same' : dupName(x.name) === dupName(k.name) ? 'name' : c.block <= 10 && c.shift <= 0.5 ? 'near' : 'other');
      }
    }
    return out;
  }
  const DUP_PAGE = 200;
  const dupTool = {
    id: 'duplicates',
    title: 'Doppelte Fotos',
    state: { data: null, off: new Set(), on: new Set(), keep: {}, tab: 'sure', cat: { sure: '', unsure: '' }, max: DUP_PAGE, timer: null },
    key: (it) => it.assets.map((x) => x.id).join(),
    keepOf(it) { return this.state.keep[this.key(it)] || it.keep; },
    /** what would go: not the locked ones; one in a stack only when the one that stays can take its place there */
    going(it) {
      const keep = this.keepOf(it);
      let free = !it.assets.find((x) => x.id === keep)?.stackId;
      return it.assets.filter((x) => {
        if (x.id === keep) return false;
        if (!x.lock) return true;
        if (!x.swap || !free) return false;
        free = false; // one place only
        return true;
      });
    },
    /** the better file would go, the worse one is locked: not with "Alle auswählen" */
    wrong(it) { return this.keepOf(it) === it.keep && it.assets.some((x) => x.cmp?.why === 'better'); },
    // sure ones are ticked from the start
    picked(it) { const k = this.key(it), st = this.state; return !!this.going(it).length && (it.status === 'sure' ? !st.off.has(k) : st.on.has(k)); },

    pick(its, on) {
      const st = this.state;
      for (const it of its) { const k = this.key(it); st[on ? 'off' : 'on'].delete(k); st[on ? 'on' : 'off'].add(k); }
    },
    /** what the list shows: the tab and the chosen reason */
    shown() {
      const st = this.state, c = st.cat[st.tab];
      return (st.data?.scan?.items || []).filter((it) => it.status === st.tab && (!c || dupCats(it).has(c)));
    },

    async load(refresh) {
      const st = this.state;
      try { st.data = await api(refresh ? '/api/duplicates/scan' : '/api/duplicates', refresh ? { method: 'POST' } : undefined); }
      catch (e) { toast('Doppelte Fotos: ' + e.message, { error: true, ms: 8000 }); }
      this.render();
      this.poll();
    },
    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      if (!st.data || !(st.data.scan.running || st.data.fix.running)) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        const fixing = st.data.fix.running;
        try { st.data = await api('/api/duplicates'); } catch { /* next try */ }
        if (fixing && !st.data.fix.running) {
          const f = st.data.fix;
          toast(`${f.trashed} ${f.trashed === 1 ? 'Kopie' : 'Kopien'} im Immich-Papierkorb.` + (f.failed.length ? ` ${f.failed.length} nicht möglich: ${f.failed[0].error}` : ''), { error: !!f.failed.length, ms: 9000 });
          ctx.changed?.();
        }
        this.render();
        this.poll();
      }, 800);
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state, scan = st.data?.scan, fix = st.data?.fix;
      const all = scan?.items || [], inTab = all.filter((it) => it.status === st.tab);
      const count = {};
      for (const it of inTab) for (const c of dupCats(it)) count[c] = (count[c] || 0) + 1;
      if (!scan?.running && st.cat[st.tab] && !count[st.cat[st.tab]]) st.cat[st.tab] = ''; // none left: all again
      const items = this.shown();
      const sel = all.filter((it) => this.picked(it));
      const files = sel.flatMap((it) => this.going(it));
      const busy = scan?.running || fix?.running;
      const scanBtn = h('button', { id: 'dup-scan', class: scan?.scannedAt ? '' : 'primary', disabled: busy },
        scan?.running ? `${scan.phase || 'Suche'}… ${scan.total ? `${scan.done}/${scan.total}` : ''}` : scan?.scannedAt ? 'Neu suchen' : 'Doppelte suchen');
      scanBtn.addEventListener('click', () => this.load(true));
      const stop = scan?.running ? h('button', { onclick: async () => { st.data = await api('/api/duplicates/stop', { method: 'POST' }); } }, 'Anhalten') : null;
      const go = h('button', { id: 'dup-go', class: 'primary', disabled: !files.length || busy }, fix?.running ? `Räumt auf… ${fix.done}/${fix.total}` : `${files.length} ${files.length === 1 ? 'Kopie' : 'Kopien'} in den Papierkorb`);
      go.addEventListener('click', () => this.confirm(sel, files));
      const nSure = all.filter((it) => it.status === 'sure').length;
      const tabs = h('div', { class: 'imp-tabs' }, ...[['sure', `Sicher (${nSure})`], ['unsure', `Prüfen (${all.length - nSure})`]].map(([k, label]) => {
        const b = h('button', { class: 'small' + (st.tab === k ? ' active' : ''), 'data-tab': k }, label);
        b.addEventListener('click', () => { st.tab = k; st.max = DUP_PAGE; this.render(); });
        return b;
      }));
      const nf = (n) => n.toLocaleString('de-DE');
      const cat = h('select', { id: 'dup-cat', 'aria-label': 'Nach Grund filtern', title: 'Nach Grund filtern' }, h('option', { value: '' }, `Alle Gründe (${nf(inTab.length)})`),
        ...DUP_CATS[st.tab].filter(([k]) => count[k]).map(([k, label]) => h('option', { value: k }, `${label} (${nf(count[k])})`)));
      cat.value = st.cat[st.tab];
      cat.addEventListener('change', () => { st.cat[st.tab] = cat.value; st.max = DUP_PAGE; this.render(); });
      const can = items.filter((it) => this.going(it).length), nOn = can.filter((it) => this.picked(it)).length;
      const good = can.filter((it) => !this.wrong(it));
      const pickBtn = (id, label, on, off) => { const b = h('button', { class: 'small', id, disabled: off || busy }, label); b.addEventListener('click', () => { this.pick(on ? good : can, on); this.render(); }); return b; };
      const pickBar = inTab.length ? h('div', { class: 'dup-pick' }, cat, h('span', { class: 'muted' }, `${nf(nOn)} von ${nf(items.length)} angehakt`),
        pickBtn('dup-all', 'Alle auswählen', true, good.every((it) => this.picked(it))), pickBtn('dup-none', 'Keine auswählen', false, !nOn)) : '';
      const list = h('div', { class: 'dup-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !all.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ` ${scan.phase || ''}… ${scan.total ? `${scan.done.toLocaleString('de-DE')} von ${scan.total.toLocaleString('de-DE')}` : ''}`,
        scan.total ? h('p', { class: 'muted' }, `${scan.photos.toLocaleString('de-DE')} Fotos gelesen. Verglichen werden nur Paare mit passender Aufnahmezeit.`) : ''));
      else if (!items.length) list.append(h('div', { class: 'empty' }, scan?.scannedAt ? 'Keine Fotos in dieser Gruppe.' : 'Noch nicht gesucht.'));
      else for (const it of items.slice(0, st.max)) list.append(this.row(it));
      if (scan?.crowd) list.append(h('div', { class: 'muted', style: 'padding:10px' }, `${scan.crowd.toLocaleString('de-DE')} Fotos wurden nicht verglichen: Mehr als 60 haben genau dieselbe Aufnahmezeit, sie stimmt also vermutlich nicht.`));
      if (items.length > st.max) {
        const more = h('button', { id: 'dup-more' }, `Weitere ${Math.min(DUP_PAGE, items.length - st.max)} anzeigen`);
        more.addEventListener('click', () => { st.max += DUP_PAGE; this.render(); });
        list.append(h('div', { class: 'dup-pick' }, more, h('span', { class: 'muted' }, `${nf(st.max)} von ${nf(items.length)} angezeigt – angehakte weiter unten zählen mit.`)));
      }
      const top = $('#tool-main').scrollTop;
      el.replaceChildren(h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Findet dieselbe Aufnahme, die als verschiedene Dateien vorhanden ist – etwa Kamera-Original und neu gespeicherte Kopie. Gesucht wird nach gleicher Aufnahmezeit, verglichen werden die Bilder. ',
          'Die Kopie gibt Alben, Favorit, Bewertung, Beschreibung, Stichwörter und Ort weiter und kommt dann in den Immich-Papierkorb.'),
        h('p', { class: 'muted' }, h('b', {}, 'Sicher'), ': Bild für Bild gleich, vorausgewählt. ', h('b', {}, 'Prüfen'), ': sehr ähnlich, z. B. Serienbilder – bitte selbst entscheiden. Ein Klick auf ein Foto legt fest, welches bleibt.')),
      h('div', { class: 'tool-bar' }, scanBtn, stop || '', tabs, h('span', { class: 'grow' }),
        scan?.scannedAt ? h('span', { class: 'muted' }, `${scan.photos.toLocaleString('de-DE')} Fotos · frei werden ${fmtBytes(files.reduce((n, x) => n + (x.size || 0), 0))}`) : '', go), pickBar, list);
      $('#tool-main').scrollTop = top;
      this.hideZoom?.();
      this.hideZoom = attachZoom(list);
    },

    row(it) {
      const st = this.state, k = this.key(it), keep = this.keepOf(it), on = this.picked(it), goes = new Set(this.going(it).map((x) => x.id));
      const cb = h('input', { type: 'checkbox', checked: on, disabled: !this.going(it).length, 'aria-label': 'Aufräumen' });
      cb.addEventListener('change', () => { this.pick([it], cb.checked); this.render(); });
      const maxPx = Math.max(...it.assets.map((x) => (x.w || 0) * (x.h || 0))), maker = it.assets.some((x) => x.maker);
      const quant = Math.min(...it.assets.map((x) => x.quant || Infinity));
      const cards = it.assets.map((x) => {
        const stays = x.id === keep, tags = [];
        if (x.maker) tags.push('Kameradaten vollständig'); else if (maker) tags.push('neu gespeichert, Kameradaten fehlen');
        if ((x.w || 0) * (x.h || 0) < maxPx * 0.97) tags.push('kleiner');
        else if (x.quant > quant * 1.1) tags.push('stärker komprimiert');
        if (x.live) tags.push('Live-Foto');
        if (x.archived) tags.push('archiviert');
        const card = h('button', { class: 'dup-card' + (stays ? ' keep' : !goes.has(x.id) ? ' lock' : on ? ' go' : ''), 'data-id': x.id, title: stays ? 'Dieses Foto bleibt' : 'Dieses Foto behalten' },
          h('img', { src: `/api/thumb/${x.id}`, class: 'imp-zoom', 'data-big': `/api/thumb/${x.id}?size=preview`, 'data-cap': x.name, loading: 'lazy', alt: '' }),
          h('span', { class: 'dup-info' },
            h('span', { class: 'dup-mark' }, stays ? '✓ bleibt' : !goes.has(x.id) ? 'bleibt auch' : on ? '🗑 Papierkorb' : 'Kopie'),
            h('b', {}, x.name),
            h('span', { class: 'muted' }, [x.w && x.h ? `${x.w} × ${x.h}` : '', fmtBytes(x.size)].filter(Boolean).join(' · ')),
            tags.length ? h('span', {}, tags.join(' · ')) : '',
            h('span', { class: 'muted' }, [x.fav ? '♥' : '', x.rating > 0 ? '★'.repeat(x.rating) : '', x.albums?.length ? `Album: ${x.albums.join(', ')}` : ''].filter(Boolean).join(' · ')),
            goes.has(x.id) && x.swap ? h('span', { class: 'dup-swap' }, '⇄ liegt in einem Stapel – das bleibende Foto nimmt dort seinen Platz ein') : x.lock ? h('span', { class: 'warn' }, x.lock) : '',
            x.cmp?.why && !stays ? h('span', { class: 'warn' }, x.cmp.why === 'time' ? `gleiches Bild, Uhrzeit ${x.cmp.hours} Std. anders` : DUP_WHY[x.cmp.why] || '') : ''));
        card.addEventListener('click', () => { st.keep[k] = x.id; this.render(); });
        return card;
      });
      const no = h('button', { class: 'small dup-no', title: 'Beide behalten und nicht mehr vorschlagen' }, 'Keine Duplikate');
      no.addEventListener('click', async () => {
        try { st.data = await api('/api/duplicates/ignore', { method: 'POST', json: { ids: it.assets.map((x) => x.id) } }); } catch (e) { toast(e.message, { error: true }); }
        this.render();
      });
      const t = it.time ? new Date(it.time.slice(0, 19) + 'Z').toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }) : '';
      return h('div', { class: 'dup-row' + (on ? ' selected' : ''), 'data-keep': keep },
        h('div', { class: 'dup-head' }, h('label', {}, cb, ' ', t), h('span', { class: 'muted' }, it.assets[0].camera || ''), h('span', { class: 'grow' }), no), h('div', { class: 'dup-cards' }, ...cards));
    },

    confirm(sel, files) {
      const go = h('button', { class: 'danger', id: 'dup-confirm' }, `${files.length} in den Papierkorb`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      go.addEventListener('click', async () => {
        go.disabled = cancel.disabled = true;
        try {
          this.state.data = await api('/api/duplicates/fix', { method: 'POST', json: { groups: sel.map((it) => ({ keep: this.keepOf(it), trash: this.going(it).map((x) => x.id) })) } });
          modal(null); this.render(); this.poll();
        } catch (e) { toast('Fehler: ' + e.message, { error: true, ms: 8000 }); go.disabled = cancel.disabled = false; }
      });
      const unsure = sel.filter((it) => it.status !== 'sure').length, swaps = files.filter((x) => x.swap).length;
      const view = new Set(this.shown()), hidden = this.state.cat[this.state.tab] ? sel.filter((it) => it.status === this.state.tab && !view.has(it)).length : 0;
      modal([h('h3', {}, `${files.length} ${files.length === 1 ? 'Kopie' : 'Kopien'} in den Papierkorb?`),
        h('ul', { class: 'hint' },
          h('li', {}, 'Von jeder Aufnahme bleibt das mit „bleibt“ markierte Foto.'),
          h('li', {}, 'Es bekommt vorher die Alben, Freigaben, Stichwörter und – wo es selbst nichts hat – Favorit, Bewertung, Beschreibung und Ort der Kopie.'),
          h('li', {}, 'Die Kopien liegen danach im Immich-Papierkorb und lassen sich dort wiederherstellen, bis er geleert wird.'),
          swaps ? h('li', {}, h('b', {}, `${swaps}× Tausch im Stapel`), ': Das bleibende Foto nimmt dort den Platz der Kopie ein.') : '',
          hidden ? h('li', {}, h('b', {}, `${hidden} ${hidden === 1 ? 'Paar zeigt' : 'Paare zeigt'} der Filter gerade nicht`), ' – auch sie sind angehakt.') : '',
          unsure ? h('li', {}, h('b', {}, `${unsure} davon aus „Prüfen“`), ' – hier sind die Bilder nicht genau gleich.') : ''),
        h('div', { class: 'actions' }, cancel, go)]);
    },
  };

  // ------------------------------------------------------------------ tool: the photos around are in an album, this one is not
  const GAP_WHY = {
    album: ['Schon in einem anderen Album', (p) => `in: ${p.albums.join(', ')}`], twin: ['Gleicher Name wie ein Foto im Album (RAW/Kopie)', 'gleicher Name wie ein Foto im Album'],
    camera: ['Andere Kamera', 'andere Kamera'], nocam: ['Ohne Kameradaten (Screenshot, Messenger)', 'ohne Kameradaten'], long: ['Mehr als 3 Fotos am Stück', 'mehrere am Stück'],
    time: ['Größerer Zeitabstand', 'größerer Zeitabstand'], sparse: ['Album enthält hier nur eine Auswahl', 'hier fehlen mehrere Fotos im Album'],
  };
  const gapTool = {
    id: 'albumgaps',
    title: 'Nicht im Album',
    state: { data: null, on: new Set(), tab: 'sure', album: '', why: '', max: 100, busy: false, timer: null, albums: null },
    k: (g, p) => `${g.album}|${p.id}`,

    async load(refresh) {
      const st = this.state;
      try { st.data = await api(refresh ? '/api/gaps/scan' : '/api/gaps', refresh ? { method: 'POST' } : undefined); }
      catch (e) { toast('Nicht im Album: ' + e.message, { error: true, ms: 8000 }); }
      this.render();
      this.poll();
      // for hiding albums: those that can have gaps at all
      try { st.albums = (await api('/api/albums')).filter((a) => a.role !== 'viewer' && a.count >= 4).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'de')); this.render(); } catch { /* only the chooser is missing */ }
    },
    async hide(id, name, on) {
      if (await this.act('skip', { album: id, name, on }) && on) ctx.toastAction(`„${name || '(ohne Name)'}“ ausgeblendet.`, 'Rückgängig', () => this.act('skip', { album: id, on: false }));
    },
    poll() {
      const st = this.state;
      clearTimeout(st.timer);
      if (!st.data?.scan.running) return;
      st.timer = setTimeout(async () => {
        if (!this.el?.isConnected) return;
        try { st.data = await api('/api/gaps'); } catch { /* next try */ }
        this.render();
        this.poll();
      }, 800);
    },
    async act(path, json) {
      const st = this.state;
      if (st.busy) return null;
      st.busy = true;
      this.render();
      let r = null;
      try { r = await api('/api/gaps/' + path, { method: 'POST', json: json || {} }); st.data = { scan: r.scan }; } catch (e) { toast(e.message, { error: true, ms: 8000 }); }
      st.busy = false;
      this.render();
      return r;
    },
    async add(groups) {
      const r = await this.act('add', { groups });
      if (!r) return;
      ctx.changed?.();
      const fail = r.failed.reduce((n, f) => n + f.count, 0);
      const text = `${r.added} ${r.added === 1 ? 'Foto' : 'Fotos'} hinzugefügt.` + (fail ? ` ${fail} nicht: ${r.failed[0].error}` : '');
      if (!r.added) { toast(text, { error: !!fail, ms: 9000 }); return; }
      ctx.toastAction(text, 'Rückgängig', async () => { if (await this.act('undo')) { ctx.changed?.(); toast('Wieder aus den Alben genommen.'); } }, { ms: 15000 });
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state, scan = st.data?.scan, all = scan?.items || [], nf = (n) => n.toLocaleString('de-DE');
      const busy = scan?.running || st.busy;
      const inTab = all.filter((g) => g.status === st.tab), albums = new Map(), whys = {};
      for (const g of inTab) {
        albums.set(g.album, { name: g.name || '(ohne Name)', n: (albums.get(g.album)?.n || 0) + 1 });
        for (const w of new Set(g.photos.map((p) => p.why).filter(Boolean))) whys[w] = (whys[w] || 0) + 1;
      }
      if (st.album && !albums.has(st.album)) st.album = '';
      if (st.why && !whys[st.why]) st.why = '';
      const items = inTab.filter((g) => (!st.album || g.album === st.album) && (!st.why || g.photos.some((p) => p.why === st.why)));
      const flat = (gs) => gs.flatMap((g) => g.photos.map((p) => this.k(g, p)));
      const known = new Set(flat(all));
      st.on = new Set([...st.on].filter((k) => known.has(k)));
      const shown = flat(items), nOn = shown.filter((k) => st.on.has(k)).length;

      const scanBtn = h('button', { id: 'gap-scan', class: scan?.scannedAt ? '' : 'primary', disabled: busy }, scan?.running ? `${scan.phase || 'Suche'}… ${scan.total ? `${scan.done}/${scan.total}` : ''}` : scan?.scannedAt ? 'Neu suchen' : 'Lücken suchen');
      scanBtn.addEventListener('click', () => this.load(true));
      const stop = scan?.running ? h('button', { onclick: () => api('/api/gaps/stop', { method: 'POST' }).catch(() => {}) }, 'Anhalten') : '';
      const tabs = h('div', { class: 'imp-tabs' }, ...[['sure', 'Wahrscheinlich'], ['unsure', 'Prüfen']].map(([k, label]) => {
        const b = h('button', { class: 'small' + (st.tab === k ? ' active' : ''), 'data-tab': k }, `${label} (${nf(all.filter((g) => g.status === k).length)})`);
        b.addEventListener('click', () => { Object.assign(st, { tab: k, max: 100, why: '' }); this.render(); });
        return b;
      }));
      const go = h('button', { id: 'gap-go', class: 'primary', disabled: !st.on.size || busy }, `${nf(st.on.size)} ${st.on.size === 1 ? 'Foto' : 'Fotos'} hinzufügen`);
      go.addEventListener('click', () => {
        const m = new Map();
        for (const k of st.on) { const [a, i] = k.split('|'); m.set(a, [...(m.get(a) || []), i]); }
        this.add([...m].map(([album, ids]) => ({ album, ids })));
      });
      const pick = (id, label, opts, key) => {
        const s = h('select', { id, 'aria-label': label }, h('option', { value: '' }, label), ...opts.map(([v, t]) => h('option', { value: v }, t)));
        s.value = st[key];
        s.addEventListener('change', () => { st[key] = s.value; st.max = 100; this.render(); });
        return s;
      };
      const setBtn = (id, label, on, off) => { const b = h('button', { class: 'small', id, disabled: off || busy }, label); b.addEventListener('click', () => { shown.forEach((k) => st.on[on ? 'add' : 'delete'](k)); this.render(); }); return b; };
      const bar2 = inTab.length ? h('div', { class: 'dup-pick' },
        albumCombo({ id: 'gap-album', all: `Alle Alben (${nf(albums.size)})`, value: st.album, onChange: (v) => { st.album = v; st.max = 100; this.render(); },
          albums: [...albums].sort((a, b) => a[1].name.localeCompare(b[1].name, 'de')).map(([id, a]) => ({ id, name: a.name, count: a.n })) }),
        Object.keys(whys).length ? pick('gap-why', 'Alle Gründe', Object.keys(GAP_WHY).filter((w) => whys[w]).map((w) => [w, `${GAP_WHY[w][0]} (${nf(whys[w])})`]), 'why') : '',
        h('span', { class: 'muted' }, `${nf(nOn)} von ${nf(shown.length)} Fotos markiert`), setBtn('gap-all', 'Alle auswählen', true, nOn === shown.length), setBtn('gap-none', 'Keine auswählen', false, !nOn)) : '';
      const list = h('div', { class: 'dup-list' });
      if (scan?.error) list.append(h('div', { class: 'empty' }, 'Fehler: ' + scan.error));
      if (scan?.running && !all.length) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ` ${scan.phase || ''}… ${scan.total ? `${nf(scan.done)} von ${nf(scan.total)}` : ''}`));
      else if (!items.length) list.append(h('div', { class: 'empty' }, scan?.scannedAt ? 'Keine Lücken in dieser Gruppe.' : 'Noch nicht gesucht.'));
      for (const g of items.slice(0, st.max)) list.append(this.row(g, busy));
      if (items.length > st.max) {
        const more = h('button', { id: 'gap-more' }, `Weitere ${Math.min(100, items.length - st.max)} anzeigen`);
        more.addEventListener('click', () => { st.max += 100; this.render(); });
        list.append(h('div', { class: 'dup-pick' }, more, h('span', { class: 'muted' }, `${nf(st.max)} von ${nf(items.length)} Lücken angezeigt`)));
      }
      const nameOf = new Map((st.albums || []).map((a) => [a.id, a.name]));
      const skip = Object.entries(scan?.skip || {}).map(([id, name]) => [id, nameOf.get(id) || name || '(ohne Name)']).sort((a, b) => a[1].localeCompare(b[1], 'de'));
      const skipBox = h('details', { class: 'gap-skip', id: 'gap-skip', open: st.skipOpen }, h('summary', {}, `Alben ausblenden${skip.length ? ` (${nf(skip.length)} ausgeblendet)` : ''}`),
        h('div', { class: 'gap-hidden' },
          albumCombo({ id: 'gap-hide', all: '– keines –', placeholder: 'Album suchen…', value: '', disabled: busy || !st.albums, onChange: (v) => { if (v) this.hide(v, nameOf.get(v), true); },
            albums: (st.albums || []).filter((a) => !(a.id in (scan?.skip || {}))) }),
          ...skip.map(([id, name]) => { const b = h('button', { class: 'small', 'data-id': id, disabled: busy, title: 'Wieder einblenden' }, `${name} ×`); b.addEventListener('click', () => this.hide(id, name, false)); return b; })));
      skipBox.addEventListener('toggle', () => { st.skipOpen = skipBox.open; });
      const top = $('#tool-main').scrollTop;
      el.replaceChildren(h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Findet Fotos, die mitten in einer Reihe von Fotos eines Albums aufgenommen wurden, selbst aber nicht in diesem Album sind.'),
        h('p', { class: 'muted' }, h('b', {}, 'Wahrscheinlich'), ': höchstens 3 Fotos am Stück, davor und danach fast alles im Album, gleiche Kamera. ', h('b', {}, 'Prüfen'), ': alles andere. ',
          'Markiert ist anfangs nichts, denn ein absichtlich weggelassenes Foto sieht genauso aus. Fotos antippen, dann hinzufügen.')),
      h('div', { class: 'tool-bar' }, scanBtn, stop, tabs, h('span', { class: 'grow' }), scan?.scannedAt ? h('span', { class: 'muted' }, `${nf(scan.photos)} Fotos, ${nf(scan.albums)} Alben`) : '', go), skipBox, bar2, list);
      $('#tool-main').scrollTop = top;
      this.hideZoom?.();
      this.hideZoom = attachZoom(list);
    },

    row(g, busy) {
      const st = this.state;
      const time = (p) => new Date(p.t * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      const img = (p) => h('img', { src: `/api/thumb/${p.id}`, class: 'imp-zoom', 'data-big': `/api/thumb/${p.id}?size=preview`, 'data-cap': p.name, loading: 'lazy', alt: '' });
      const inAlbum = (p) => h('div', { class: 'gap-ph in', title: `${p.name} – im Album` }, img(p), h('span', { class: 'muted' }, `${time(p)} ✓`));
      const miss = (p) => {
        const k = this.k(g, p), on = st.on.has(k), w = GAP_WHY[p.why]?.[1];
        const b = h('button', { class: 'gap-ph miss' + (on ? ' on' : ''), 'data-id': p.id, 'aria-pressed': String(on), title: p.name }, img(p),
          h('span', {}, `${on ? '☑' : '☐'} ${time(p)}${p.video ? ' ▶' : ''}`), h('span', { class: 'gap-name' }, p.name), w ? h('span', { class: 'warn' }, typeof w === 'function' ? w(p) : w) : '');
        b.addEventListener('click', () => { st.on[on ? 'delete' : 'add'](k); this.render(); });
        return b;
      };
      const ids = g.photos.map((p) => p.id), btn = (cls, label, title, fn) => { const b = h('button', { class: 'small ' + cls, title, disabled: busy }, label); b.addEventListener('click', fn); return b; };
      return h('div', { class: 'dup-row gap-row', 'data-album': g.album },
        h('div', { class: 'dup-head' }, h('a', { href: `#/album/${g.album}`, title: 'Album öffnen' }, '▣ ' + (g.name || '(ohne Name)')),
          h('span', { class: 'muted' }, new Date(g.photos[0].t * 1000).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })), h('span', { class: 'grow' }),
          btn('gap-add', ids.length === 1 ? 'Hinzufügen' : `Alle ${ids.length} hinzufügen`, 'In dieses Album legen', () => this.add([{ album: g.album, ids }])),
          btn('gap-no', 'Gehört nicht hinein', 'Nicht mehr vorschlagen', () => this.act('ignore', { album: g.album, ids })),
          btn('gap-off', 'Album ausblenden', 'Alle Vorschläge zu diesem Album ausblenden', () => this.hide(g.album, g.name, true))),
        h('div', { class: 'gap-strip' }, ...g.before.map(inAlbum), ...g.photos.map(miss), ...g.after.map(inAlbum)));
    },
  };

  const TOOLS = [cleanupTool, dupTool, gapTool, geoTool, fakeTool, dngTool, importTool, stackAlbumTool, rotateTool];

  // ------------------------------------------------------------------ view shell
  let current = null;
  function open(id) {
    const tool = TOOLS.find((t) => t.id === id) || TOOLS[0];
    const nav = $('#tool-nav');
    nav.innerHTML = '';
    for (const t of TOOLS) {
      const li = h('li', { class: t === tool ? 'active' : '' }, t.title);
      li.addEventListener('click', () => { location.hash = `#/tools/${t.id}`; });
      nav.append(li);
    }
    const main = $('#tool-main');
    if (current !== tool) {
      main.innerHTML = '';
      tool.el = h('div', { class: 'tool' });
      main.append(tool.el);
      current = tool;
      if (tool.state.data && tool.id !== 'geotag') { tool.render(); tool.poll?.(); } else tool.load(false); // poll: it stopped when the tool was left
    }
  }
  return { open };
}
