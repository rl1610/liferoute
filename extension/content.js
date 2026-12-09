/*
 * LifeRoute alerts on Google Maps (prototype content script).
 *
 * Shows a LifeRoute banner on top of Google Maps and reads the alert aloud
 * when emergency vehicles approach the driver.
 *
 * Production: the extension would subscribe to the LifeRoute alert service
 * with the driver's approximate location (only while Google Maps is open and
 * the driver allows it) and receive the same anonymised alerts as the app:
 * number of vehicles, rough distance and direction, never exact positions.
 * Prototype: alerts are triggered from the extension pop-up (demo mode).
 */
(() => {
  const ID = 'liferoute-banner';
  let hideTimer = null;

  function banner() {
    let el = document.getElementById(ID);
    if (el) return el;
    el = document.createElement('div');
    el.id = ID;
    el.setAttribute('role', 'alert');
    el.innerHTML = `
      <div class="lr-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18v-6a5 5 0 1 1 10 0v6"/><path d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z"/><path d="M21 12h1"/><path d="M18.5 4.5 18 5"/><path d="M2 12h1"/><path d="M12 2v1"/><path d="m4.929 4.929.707.707"/><path d="M12 12v6"/></svg>
      </div>
      <div class="lr-text">
        <div class="lr-title"></div>
        <div class="lr-sub"></div>
        <div class="lr-brand">LifeRoute · emergency alerts</div>
      </div>
      <button class="lr-close" aria-label="Dismiss">×</button>`;
    el.querySelector('.lr-close').addEventListener('click', () => el.classList.remove('lr-on'));
    document.body.appendChild(el);
    return el;
  }

  function show(alert) {
    const el = banner();
    const n = alert.count;
    const word = n === 1 ? 'emergency vehicle' : 'emergency vehicles';
    el.querySelector('.lr-title').textContent = `${n} ${word} approaching`;
    el.querySelector('.lr-sub').textContent = `${alert.band} ${alert.direction}. Keep left and give way.`;
    el.classList.toggle('lr-critical', alert.critical);
    el.classList.add('lr-on');
    if (alert.voice !== false && 'speechSynthesis' in window) {
      speechSynthesis.cancel();
      const nWord = ['', 'One', 'Two', 'Three', 'Four'][n] || String(n);
      const u = new SpeechSynthesisUtterance(`Attention. ${nWord} ${word} approaching, ${alert.band.toLowerCase()} ${alert.direction}. Please keep left and give way.`);
      u.lang = 'en-GB';
      speechSynthesis.speak(u);
    }
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => el.classList.remove('lr-on'), 20000);
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.lrAlert?.newValue) show(changes.lrAlert.newValue);
  });
})();
