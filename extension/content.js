/*
 * LifeRoute alerts on Google Maps.
 *
 * Civilian drivers do not need the LifeRoute app: this extension watches the
 * live emergency feed and, when emergency vehicles are heading towards the
 * driver, shows a banner on Google Maps and reads it aloud with the number of
 * vehicles, a rough distance and the direction they come from.
 *
 * Driver position: the place shown on Google Maps (the map centre in the
 * address bar), which follows the driver during navigation. Privacy: only the
 * count, a distance band and a direction are shown, never exact positions,
 * destinations, or police vehicles.
 */
(() => {
  const WARN_M = 2500, CRITICAL_M = 700, ON_ROUTE_M = 120;
  const ID = 'liferoute-banner';
  let feed = null, voice = true, lastSpoken = { n: 0, level: 0, ts: 0 }, demoUntil = 0;

  // ---------- geometry ----------
  const rad = (d) => (d * Math.PI) / 180;
  function dist(a, b) {
    const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(s));
  }
  function distToSegment(p, a, b) {
    const k = Math.cos(rad(p[0]));
    const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    return dist(p, [ay + t * dy, (ax + t * dx) / k]);
  }
  function nearLine(p, line) {
    for (let i = 0; i < line.length - 1; i++) if (distToSegment(p, line[i], line[i + 1]) < ON_ROUTE_M) return true;
    return false;
  }
  function compass(from, to) {
    const y = Math.sin(rad(to[1] - from[1])) * Math.cos(rad(to[0]));
    const x = Math.cos(rad(from[0])) * Math.sin(rad(to[0])) - Math.sin(rad(from[0])) * Math.cos(rad(to[0])) * Math.cos(rad(to[1] - from[1]));
    const b = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];
  }

  /** The driver's position: the place shown on Google Maps (…/@lat,lng,zoom…). */
  function driverPosition() {
    const m = location.href.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  // ---------- banner ----------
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
    el.querySelector('.lr-close').addEventListener('click', () => { el.classList.remove('lr-on'); lastSpoken.ts = Date.now(); });
    document.body.appendChild(el);
    return el;
  }

  function status() {
    let el = document.getElementById('liferoute-status');
    if (!el) {
      el = document.createElement('div');
      el.id = 'liferoute-status';
      el.title = 'LifeRoute is watching for emergency vehicles near the place shown on the map';
      document.body.appendChild(el);
    }
    const live = feed && Date.now() - feed.ts < 15000;
    el.textContent = live ? 'LifeRoute alerts on' : 'LifeRoute · waiting for live data';
    el.classList.toggle('lr-live', !!live);
  }

  function show(n, nearest, from, critical) {
    const el = banner();
    const word = n === 1 ? 'emergency vehicle' : 'emergency vehicles';
    const band = nearest < 400 ? 'Very close' : nearest < 1000 ? 'Within 1 km' : `About ${Math.round(nearest / 500) / 2} km away`;
    const advice = critical ? 'Keep left, slow down and give way.' : 'Be ready to keep left and give way. If you can, take another road.';
    el.querySelector('.lr-title').textContent = `${n} ${word} approaching`;
    el.querySelector('.lr-sub').textContent = `${band}, coming from the ${from}. ${advice}`;
    el.classList.toggle('lr-critical', critical);
    el.classList.add('lr-on');
    const level = critical ? 2 : 1;
    if (voice && (n !== lastSpoken.n || level > lastSpoken.level || Date.now() - lastSpoken.ts > 25000)) {
      speak(`Attention. ${['', 'One', 'Two', 'Three', 'Four', 'Five'][n] || n} ${word} approaching, ${nearest < 1000 ? `about ${Math.round(nearest / 100) * 100} metres` : `about ${Math.round(nearest / 500) / 2} kilometre${Math.round(nearest / 500) / 2 === 1 ? '' : 's'}`} away, coming from the ${from}. ${advice}`);
      lastSpoken = { n, level, ts: Date.now() };
    }
  }

  function hide() {
    const el = document.getElementById(ID);
    if (el?.classList.contains('lr-on')) el.classList.remove('lr-on');
    lastSpoken = { n: 0, level: 0, ts: 0 };
  }

  /** Speak through the extension (chrome.tts): no click on the page needed. */
  function speak(text) {
    try {
      chrome.runtime.sendMessage({ type: 'speak', text });
    } catch {
      // extension was reloaded: fall back to the page voice
      if (!('speechSynthesis' in window)) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB';
      speechSynthesis.speak(u);
    }
  }

  // ---------- live check every second ----------
  function check() {
    status();
    if (Date.now() < demoUntil) return;          // a demo alert from the pop-up is showing
    const me = driverPosition();
    if (!me || !feed || Date.now() - feed.ts > 15000) { hide(); return; }
    const near = feed.list.filter((v) => {
      if (!v.ahead || v.ahead.length < 2) return false;
      const d = dist(me, v.p);
      return d < WARN_M && nearLine(me, v.ahead);   // within range and heading my way on its route
    }).map((v) => ({ v, d: dist(me, v.p) })).sort((a, b) => a.d - b.d);
    if (!near.length) { hide(); return; }
    show(near.length, near[0].d, compass(me, near[0].v.p), near[0].d < CRITICAL_M);
  }

  chrome.storage.local.get(['lrFeed', 'lrVoice'], (r) => { feed = r.lrFeed || null; voice = r.lrVoice !== false; });
  chrome.storage.onChanged.addListener((c) => {
    if (c.lrFeed) feed = c.lrFeed.newValue;
    if (c.lrVoice) voice = c.lrVoice.newValue !== false;
    if (c.lrAlert?.newValue) {
      const a = c.lrAlert.newValue;
      demoUntil = Date.now() + 15000;
      lastSpoken = { n: 0, level: 0, ts: 0 };
      show(a.count, a.critical ? 300 : 1000, a.from || 'south', a.critical);
    }
  });
  setInterval(check, 1000);
})();
