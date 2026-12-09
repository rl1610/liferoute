/*
 * Runs on the LifeRoute site (prototype only). Passes the live emergency feed
 * from the LifeRoute tab to the extension, so Google Maps tabs can alert the
 * driver. In production the extension receives the feed from the LifeRoute
 * alert service directly and this relay is not needed.
 */
(() => {
  let last = 0;
  setInterval(() => {
    try {
      const raw = localStorage.getItem('lr-feed');
      if (!raw) return;
      const feed = JSON.parse(raw);
      if (feed.ts === last) return;
      last = feed.ts;
      chrome.storage.local.set({ lrFeed: feed });
    } catch { /* ignore */ }
  }, 1000);
})();
