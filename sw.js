/*
 * LifeRoute phone alerts — service worker.
 *
 * Runs in the background even when Chrome is closed. The LifeRoute server
 * sends an empty push when an emergency vehicle is going to meet the driver;
 * this worker asks the server for the alert text and shows it. On Android the
 * notification plays the sound the driver chose for LifeRoute (our recorded
 * voice message). Tapping it opens the live alert page, which reads the
 * details aloud.
 */
const API = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute/phone';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let note = {
      title: 'Emergency vehicle coming your way',
      body: 'Keep left and give way. Open LifeRoute for details.',
    };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const res = await fetch(`${API}/inbox`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub && sub.endpoint }),
      });
      const data = await res.json();
      if (res.ok && data.title) note = data;
    } catch (e) { /* offline: show the generic alert */ }
    const passed = note.kind === 'passed';
    await self.registration.showNotification(note.title, {
      body: note.body,
      tag: 'liferoute',
      renotify: true,                      // sound and vibrate again for every update
      requireInteraction: !passed,         // stays on screen until the driver sees it
      vibrate: passed ? [200] : [400, 150, 400, 150, 800],
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-72.png',
      data: { url: 'phone.html#alert' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL(event.notification.data?.url || 'phone.html#alert', self.registration.scope).href;
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.includes('phone.html')) { await w.navigate(url).catch(() => {}); return w.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
