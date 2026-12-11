/*
 * LifeRoute phone alerts — service worker.
 *
 * Runs in the background even when Chrome is closed. The LifeRoute server
 * sends an empty push when an emergency vehicle is going to meet the driver;
 * this worker asks the server for the alert text and shows it (ringing and
 * vibrating). If the LifeRoute page is open in voice mode (also in the
 * background or with the screen locked) it is handed the alert and speaks
 * it, and the notification stays silent so the voice is heard clearly.
 * Tapping the notification opens the live alert map.
 */
const API = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute/phone';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/** Hands the alert to open LifeRoute pages; true if one of them is speaking it. */
async function handToPages(note) {
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const answers = await Promise.all(wins.map((w) => new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(false), 1000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(!!(e.data && e.data.voice)); };
    try { w.postMessage({ type: 'lr-alert', note }, [ch.port2]); } catch (err) { clearTimeout(t); resolve(false); }
  })));
  return answers.some(Boolean);
}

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
    const spoken = await handToPages(note).catch(() => false);
    await self.registration.showNotification(note.title, {
      body: note.body,
      tag: 'liferoute',
      renotify: true,                      // sound and vibrate again for every update
      requireInteraction: !passed,         // stays on screen until the driver sees it
      silent: spoken,                      // the page is already saying it out loud
      ...(spoken ? {} : { vibrate: passed ? [200] : [400, 150, 400, 150, 800] }),   // silent + vibrate is not allowed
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
