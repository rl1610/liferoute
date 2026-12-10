/*
 * LifeRoute alerts on Google Maps.
 *
 * Civilian drivers do not install any app. This extension reads the route the
 * driver asked Google Maps for (directions), gets the live emergency vehicles
 * from the LifeRoute service, and checks whether an emergency vehicle's
 * upcoming route overlaps the driver's route. If it does, a banner appears on
 * Google Maps and the alert is read aloud: how many vehicles, how far, from
 * which direction, and what to do.
 *
 * A small radar on the alert shows the driver's car, their route and the
 * emergency vehicle coming along its route, so they can see it approaching.
 * The emergency vehicles themselves are drawn on the Google Maps map (live
 * position and the road they are about to take), positioned from the map
 * centre and zoom that Google Maps keeps in the address bar.
 * Without directions it watches the place shown on the map instead.
 * Privacy: only a count, a distance band and a direction are shown — never
 * exact positions, destinations, unit IDs or police vehicles.
 */
(() => {
  const WARN_M = 2500, CRITICAL_M = 700, ON_ROUTE_M = 80, OVERLAP_M = 60, MIN_OVERLAP = 150;
  const ID = 'liferoute-banner';
  let voice = true, lastSpoken = { key: '', level: 0, ts: 0 }, demoUntil = 0;
  let live = { ok: false, ts: 0, vehicles: [] };
  let myRoute = null, routeKey = '', routeState = 'none';   // none | loading | ok | failed
  let gps = null;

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

  function segLen(line) { let s = 0; for (let i = 1; i < line.length; i++) s += dist(line[i - 1], line[i]); return s; }
  /** Nearest point of a line: { d, idx }. */
  function nearest(p, line) {
    let best = { d: Infinity, idx: 0 };
    for (let i = 0; i < line.length - 1; i++) {
      const d = distToSegment(p, line[i], line[i + 1]);
      if (d < best.d) best = { d, idx: i };
    }
    return best;
  }

  // ---------- what the driver is doing on Google Maps ----------
  /** The place shown on the map (…/@lat,lng,zoom…). */
  function mapCentre() {
    const m = location.href.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  /**
   * Waypoints of a Google Maps directions URL:
   *   /maps/dir/<origin>/<destination>/@…/data=…!1d<lng>!2d<lat>…
   * A waypoint is either written as "lat,lng", a place name (its coordinates are
   * in the data part, in order), or empty for "Your location".
   */
  function waypoints() {
    const href = decodeURIComponent(location.href);
    const i = href.indexOf('/maps/dir/');
    if (i < 0) return null;
    const segs = [];
    for (const seg of href.slice(i + 10).split(/[?#]/)[0].split('/')) {
      if (seg.startsWith('@') || seg.startsWith('data=')) break;
      segs.push(seg.replace(/\+/g, ' ').trim());
    }
    while (segs.length && segs[segs.length - 1] === '') segs.pop();
    const data = [...href.matchAll(/!1d(-?\d+\.\d+)!2d(-?\d+\.\d+)/g)].map((m) => [Number(m[2]), Number(m[1])]);
    let k = 0;
    const pts = segs.map((seg) => {
      const c = seg.match(/^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/);
      if (c) return [Number(c[1]), Number(c[2])];
      if (seg === '' || /^(your|my) location$/i.test(seg)) return gps || 'me';
      return data[k++] || null;
    });
    return pts.filter((p) => Array.isArray(p));
  }

  /** Ask the extension for the road route between the waypoints (when they change). */
  function updateRoute() {
    const pts = waypoints();
    if (!pts || pts.length < 2) { myRoute = null; routeKey = ''; routeState = 'none'; return; }
    const key = JSON.stringify(pts.map((p) => p.map((x) => Math.round(x * 1e4) / 1e4)));
    if (key === routeKey) return;
    routeKey = key; routeState = 'loading';
    chrome.runtime.sendMessage({ type: 'route', points: pts }, (r) => {
      if (key !== routeKey) return;
      if (r?.ok) { myRoute = r.line; routeState = 'ok'; }
      else { myRoute = null; routeState = 'failed'; }
    });
  }

  /** Where the driver is: phone/laptop GPS if allowed, else the start of the route, else the map centre. */
  function driverPosition() {
    if (gps && (!myRoute || nearest(gps, myRoute).d < 3000)) return gps;
    if (myRoute) return myRoute[0];
    return mapCentre();
  }
  // use GPS only if Google Maps already has location permission (never prompts)
  navigator.permissions?.query({ name: 'geolocation' }).then((p) => {
    if (p.state !== 'granted') return;
    navigator.geolocation.watchPosition((pos) => { gps = [pos.coords.latitude, pos.coords.longitude]; }, () => {}, { enableHighAccuracy: true, maximumAge: 2000 });
  }).catch(() => {});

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
      <svg class="lr-radar" viewBox="-50 -50 100 100" width="120" height="120" aria-label="Radar: your car in the centre, the emergency vehicle in red"></svg>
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
      document.body.appendChild(el);
    }
    const on = live.ok && Date.now() - live.ts < 10000;
    const n = live.vehicles.length;
    el.textContent = !on ? 'LifeRoute · connecting…'
      : routeState === 'ok' ? `LifeRoute · checking your route · ${n} emergency vehicle${n === 1 ? '' : 's'} on duty`
      : routeState === 'loading' ? 'LifeRoute · reading your route…'
      : `LifeRoute alerts on · ${n} emergency vehicle${n === 1 ? '' : 's'} on duty`;
    el.title = routeState === 'ok' ? 'LifeRoute checks whether emergency vehicles will use your route' : 'Ask Google Maps for directions and LifeRoute will check your whole route';
    el.classList.toggle('lr-live', on);
  }

  // ---------- radar: car in the centre, north up ----------
  function radar(me, hits) {
    const svg = document.querySelector('#' + ID + ' .lr-radar');
    if (!svg) return;
    const far = Math.max(1200, ...hits.map((h) => h.r.d)) * 1.15;   // metres to the edge
    const k = 44 / far;
    const xy = (p) => {
      const x = (p[1] - me[1]) * Math.cos(rad(me[0])) * 111320 * k;
      const y = -(p[0] - me[0]) * 110540 * k;
      return [Math.max(-48, Math.min(48, x)).toFixed(1), Math.max(-48, Math.min(48, y)).toFixed(1)];
    };
    const path = (line) => line.map((p) => xy(p).join(',')).join(' ');
    const ringKm = far > 3000 ? 2 : 1;
    const ring = (ringKm * 1000) * k;
    let out = `<circle r="48" fill="#F8FAFC" stroke="#E2E8F0"/>`
      + (ring < 48 ? `<circle r="${ring.toFixed(1)}" fill="none" stroke="#E2E8F0" stroke-dasharray="2 2"/><text x="${(ring * 0.7 + 2).toFixed(1)}" y="${(-ring * 0.7).toFixed(1)}" font-size="7" fill="#64748B">${ringKm} km</text>` : '')
      + `<text x="-44" y="-38" font-size="9" fill="#64748B" font-weight="700">N↑</text>`;
    if (myRoute) out += `<polyline points="${path(myRoute.filter((_, i) => i % 3 === 0))}" fill="none" stroke="#2563EB" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`;
    hits.forEach(({ v }) => {
      out += `<polyline points="${path(v.ahead)}" fill="none" stroke="#EF4444" stroke-width="2.5" stroke-dasharray="4 3" stroke-linecap="round"/>`;
    });
    hits.forEach(({ v }) => {
      const [x, y] = xy(v.p);
      out += `<circle cx="${x}" cy="${y}" r="6" fill="#EF4444" stroke="#fff" stroke-width="2"><animate attributeName="r" values="5;7;5" dur="1.2s" repeatCount="indefinite"/></circle>`;
    });
    out += `<circle r="5" fill="#2563EB" stroke="#fff" stroke-width="2"/>`;
    svg.innerHTML = out;
  }

  const NUM = ['', 'One', 'Two', 'Three', 'Four', 'Five'];
  const km = (m) => (m < 1000 ? `about ${Math.round(m / 100) * 100} metres` : `about ${Math.round(m / 500) / 2} kilometre${Math.round(m / 500) / 2 === 1 ? '' : 's'}`);

  /** Show and speak an alert. kind: 'approaching' (it will pass me) | 'ahead' (it uses my route further on). */
  function show({ n, d, from, kind, overlap, critical }) {
    const el = banner();
    const word = n === 1 ? 'emergency vehicle' : 'emergency vehicles';
    const band = d < 400 ? 'Very close' : d < 1000 ? 'Within 1 km' : `About ${Math.round(d / 500) / 2} km away`;
    let title, sub, say;
    if (kind === 'approaching') {
      const advice = critical ? 'Keep left, slow down and give way.' : 'Be ready to keep left and give way.';
      title = `${n} ${word} approaching on your route`;
      sub = `${band}, coming from the ${from}. ${advice}`;
      say = `Attention. ${NUM[n] || n} ${word} approaching on your route, ${km(d)} away, coming from the ${from}. ${advice}`;
    } else if (kind === 'infront') {
      title = `${n} ${word} on your route ahead of you`;
      sub = `${band}, going the same way. Do not overtake; keep your distance.`;
      say = `${NUM[n] || n} ${word} on your route ahead of you, ${km(d)} away. Do not overtake; keep your distance.`;
    } else {
      const ov = overlap >= 1000 ? `${(Math.round(overlap / 100) / 10).toString()} km` : `${Math.round(overlap / 50) * 50} m`;
      title = `${n} ${word} will use your route`;
      sub = `Its route overlaps ${ov} of your route ahead (${band.toLowerCase()} from you). Consider another route, or keep left and give way.`;
      say = `Attention. ${NUM[n] || n} ${word} will use ${overlap >= 1000 ? km(overlap) : `${Math.round(overlap / 50) * 50} metres`} of your route ahead. Consider another route, or keep left and give way.`;
    }
    el.querySelector('.lr-title').textContent = title;
    el.querySelector('.lr-sub').textContent = sub;
    el.classList.toggle('lr-critical', !!critical);
    el.classList.add('lr-on');
    const level = critical ? 2 : 1;
    const key = `${n}:${kind}`;
    if (voice && (key !== lastSpoken.key || level > lastSpoken.level || Date.now() - lastSpoken.ts > 30000)) {
      speak(say);
      lastSpoken = { key, level, ts: Date.now() };
    }
  }

  function hide() {
    const el = document.getElementById(ID);
    if (el?.classList.contains('lr-on')) el.classList.remove('lr-on');
    lastSpoken = { key: '', level: 0, ts: 0 };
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

  // ---------- emergency vehicles drawn on the Google Maps map ----------
  const LAYER = 'liferoute-layer';
  /** Map centre and zoom from the address (…/@lat,lng,15z…); null in satellite/3D views. */
  function mapView() {
    const m = location.href.match(/@(-?\d+\.\d+),(-?\d+\.\d+),(\d+(?:\.\d+)?)z/);
    return m ? { c: [Number(m[1]), Number(m[2])], z: Number(m[3]) } : null;
  }
  /** The map canvas on the page (the largest canvas), or the window. */
  function mapRect() {
    let best = null, area = 0;
    document.querySelectorAll('canvas').forEach((c) => {
      const r = c.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = r; }
    });
    return best && area > 200000 ? best : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  }
  /** Web Mercator (the projection Google Maps uses): lat/lng -> screen pixels. */
  function toScreen(p, v, rect) {
    const size = 256 * 2 ** v.z;
    const wx = (lng) => ((lng + 180) / 360) * size;
    const wy = (lat) => { const s = Math.sin(rad(lat)); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size; };
    return [rect.left + rect.width / 2 + wx(p[1]) - wx(v.c[1]), rect.top + rect.height / 2 + wy(p[0]) - wy(v.c[0])];
  }

  const SIREN = '<path d="M7 18v-6a5 5 0 1 1 10 0v6"/><path d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z"/><path d="M21 12h1"/><path d="M18.5 4.5 18 5"/><path d="M2 12h1"/><path d="M12 2v1"/><path d="m4.929 4.929.707.707"/><path d="M12 12v6"/>';
  let moving = false, moveT = null;

  const marks = new Map();   // vehicle id -> marker element
  function drawVehicles() {
    let layer = document.getElementById(LAYER);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = LAYER;
      layer.innerHTML = '<svg class="lr-ev-svg" width="100%" height="100%"></svg>';
      document.body.appendChild(layer);
    }
    const svg = layer.querySelector('svg');
    // only draw on the visible map: not over Google's side panel or left rail
    let left = 0;
    document.querySelectorAll('[role="main"], [role="navigation"]').forEach((e) => {
      const r = e.getBoundingClientRect();
      if (r.width > 40 && r.height > innerHeight * 0.5 && r.left < innerWidth / 2) left = Math.max(left, r.right);
    });
    layer.style.clipPath = left ? `inset(0 0 0 ${Math.round(left)}px)` : '';
    const v = mapView();
    if (!v || moving || !live.ok) { svg.innerHTML = ''; marks.forEach((m) => m.remove()); marks.clear(); return; }
    const rect = mapRect();
    const inView = ([x, y]) => x > rect.left - 40 && x < rect.left + rect.width + 40 && y > rect.top - 40 && y < rect.top + rect.height + 40;
    let paths = '';
    const seen = new Set();
    live.vehicles.forEach((ev) => {
      if (ev.kind === 'police' || !ev.p) return;
      if (ev.ahead && ev.ahead.length > 1) {
        const pts = ev.ahead.map((p) => toScreen(p, v, rect).map((n) => n.toFixed(1)).join(',')).join(' ');
        paths += `<polyline points="${pts}" class="lr-ev-glow"/><polyline points="${pts}" class="lr-ev-path"/>`;
      }
      const xy = toScreen(ev.p, v, rect);
      if (!inView(xy)) return;
      seen.add(ev.id);
      let el = marks.get(ev.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `lr-ev ${ev.kind === 'fire' ? 'lr-fire' : ''}`;
        el.innerHTML = `<span class="lr-ev-dot"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SIREN}</svg></span>
          <span class="lr-ev-label">${ev.kind === 'fire' ? 'Fire engine' : 'Ambulance'}</span>`;
        el.style.transition = 'none';
        el.style.left = `${xy[0].toFixed(1)}px`; el.style.top = `${xy[1].toFixed(1)}px`;
        layer.appendChild(el);
        marks.set(ev.id, el);
        requestAnimationFrame(() => { el.style.transition = ''; });
      } else {
        el.style.left = `${xy[0].toFixed(1)}px`; el.style.top = `${xy[1].toFixed(1)}px`;
      }
    });
    marks.forEach((el, id) => { if (!seen.has(id)) { el.remove(); marks.delete(id); } });
    svg.innerHTML = paths;
  }

  // hide the drawing while the map is being dragged or zoomed; redraw when it settles
  function startMove() {
    moving = true;
    const layer = document.getElementById(LAYER);
    if (layer) { layer.querySelector('svg').innerHTML = ''; marks.forEach((m) => m.remove()); marks.clear(); }
    clearTimeout(moveT);
    moveT = setTimeout(() => { moving = false; drawVehicles(); }, 700);
  }
  ['wheel', 'mousedown', 'touchstart', 'keydown'].forEach((t) => addEventListener(t, (e) => {
    if (e.type === 'keydown' && !['+', '-', '=', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (e.target.closest && e.target.closest('#' + ID)) return;
    startMove();
  }, { capture: true, passive: true }));
  addEventListener('mousemove', (e) => { if (e.buttons && moving) startMove(); }, { capture: true, passive: true });
  let lastHref = location.href;
  setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; if (!moving) drawVehicles(); } }, 250);
  addEventListener('resize', () => drawVehicles());

  // ---------- the check ----------
  /** How an emergency vehicle relates to the driver, or null if it does not concern them. */
  function relation(v, me) {
    if (!v.ahead || v.ahead.length < 2) return null;
    const d = dist(me, v.p);
    const passesMe = nearest(me, v.ahead).d < ON_ROUTE_M;
    if (!myRoute) return passesMe && d < WARN_M ? { d, kind: 'approaching' } : null;
    // overlap between its upcoming route and the part of my route still ahead of me
    const myIdx = nearest(me, myRoute).idx;
    let overlap = 0, prevOn = false;
    for (let i = 0; i < v.ahead.length; i++) {
      const h = nearest(v.ahead[i], myRoute);
      const on = h.d < OVERLAP_M && h.idx >= myIdx - 1;
      if (on && prevOn) overlap += dist(v.ahead[i - 1], v.ahead[i]);
      prevOn = on;
    }
    if (passesMe && d < WARN_M) return { d, kind: 'approaching', overlap };
    // already past me and driving along my route in front of me
    const itOnMine = nearest(v.p, myRoute);
    if (itOnMine.d < OVERLAP_M && itOnMine.idx > myIdx && overlap >= MIN_OVERLAP) return { d, kind: 'infront', overlap };
    if (overlap >= MIN_OVERLAP) return { d, kind: 'ahead', overlap };
    return null;
  }

  function check() {
    updateRoute();
    status();
    if (Date.now() < demoUntil) return;          // a demo alert from the pop-up is showing
    const me = driverPosition();
    if (!me || !live.ok || Date.now() - live.ts > 10000) { hide(); return; }
    const hits = live.vehicles.map((v) => ({ v, r: relation(v, me) })).filter((x) => x.r)
      .sort((a, b) => (a.r.kind === 'approaching' ? 0 : 1) - (b.r.kind === 'approaching' ? 0 : 1) || a.r.d - b.r.d);
    if (!hits.length) { hide(); return; }
    const top = hits[0];
    radar(me, hits);
    show({
      n: hits.length, d: top.r.d, from: compass(me, top.v.p), kind: top.r.kind,
      overlap: Math.max(...hits.map((h) => h.r.overlap || 0)),
      critical: top.r.kind === 'approaching' && top.r.d < CRITICAL_M,
    });
  }

  function poll() {
    if (document.hidden) return;
    try {
      chrome.runtime.sendMessage({ type: 'live' }, (r) => {
        if (chrome.runtime.lastError) return;
        if (r?.ok) live = r; else live = { ...live, ok: false };
        check();
        drawVehicles();
      });
    } catch { /* extension reloaded */ }
  }

  chrome.storage.local.get(['lrVoice'], (r) => { voice = r.lrVoice !== false; });
  chrome.storage.onChanged.addListener((c) => {
    if (c.lrVoice) voice = c.lrVoice.newValue !== false;
    if (c.lrAlert?.newValue) {
      const a = c.lrAlert.newValue;
      demoUntil = Date.now() + 15000;
      lastSpoken = { key: '', level: 0, ts: 0 };
      banner();
      const me0 = driverPosition() || [-20.19, 57.49];
      const fake = [me0[0] + (a.critical ? 0.002 : -0.012), me0[1] + 0.003];
      radar(me0, [{ v: { p: fake, ahead: [fake, me0] }, r: { d: a.critical ? 300 : 1800 } }]);
      show(a.critical ? { n: a.count, d: 300, from: a.from || 'north', kind: 'approaching', critical: true }
                      : { n: a.count, d: 1800, from: a.from || 'south', kind: 'ahead', overlap: 1200, critical: false });
    }
  });
  poll();
  setInterval(poll, 2000);
})();
