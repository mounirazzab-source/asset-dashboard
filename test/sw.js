const V = 'helpdesk-test-v5'; // غيّر الرقم عند كل إصدار جديد لتحديث الكاش
const SHELL = ['./', './index.html', './config.js', './sync.js', './pwa.js', './manifest.webmanifest', '../icon-192.png', '../icon-512.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('helpdesk-test-') && k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.hostname.endsWith('.supabase.co') || u.hostname.endsWith('.supabase.in')) return; // البيانات دائمًا من الشبكة
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).then((res) => { const cp = res.clone(); caches.open(V).then((c) => c.put('./index.html', cp)); return res; }).catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.open(V).then((cache) => cache.match(r).then((hit) => {
    const net = fetch(r).then((res) => { if (res.ok || res.type === 'opaque') { const cp = res.clone(); cache.put(r, cp); } return res; }).catch(() => hit);
    return hit || net;
  })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' }).then((l) => (l.length ? l[0].focus() : clients.openWindow('./'))));
});
