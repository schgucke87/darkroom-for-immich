// Darkroom service worker. The server fills in the version below, so every new
// release changes this file; the browser then installs the new worker and the
// page reloads itself (see "updates" in app.js).
const VERSION = '{{VERSION}}';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Only page loads are handled: always from the network (Darkroom needs the
// server anyway), with a short notice instead of the browser error when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Darkroom</title><style>body{background:#0d1119;color:#dce3ee;font:15px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}
button{font:inherit;margin-top:16px;padding:8px 18px;border-radius:18px;border:0;background:linear-gradient(100deg,#8b6cff,#28beff);color:#fff;font-weight:600}</style></head>
<body><div><b>Darkroom ist gerade nicht erreichbar.</b><br><span style="color:#8691a5">Prüfe die Verbindung zum Server.</span><br>
<button onclick="location.reload()">Erneut versuchen</button></div></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  )));
});

self.addEventListener('message', (e) => { if (e.data === 'version') e.source?.postMessage({ version: VERSION }); });

// push notifications (⚙ Einstellungen → Benachrichtigungen): background tasks are done
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Darkroom', {
    body: d.body || '', tag: d.tag || 'darkroom', renotify: true, icon: '/static/icons/icon-192.png?v=3', badge: '/static/icons/badge-96.png', data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => x.url.startsWith(self.location.origin));
    if (c) { c.postMessage({ openTasks: true }); return c.focus(); }
    return self.clients.openWindow(url + '#/');
  }));
});
