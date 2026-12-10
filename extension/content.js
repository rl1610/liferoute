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
 * exact positions, destinations or unit IDs.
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
  let routeSeenAt = 0;
  function updateRoute() {
    const pts = waypoints();
    if (!pts || pts.length < 2) {
      // directions can vanish from the address for a moment (switching options, clicking the map): keep the route 15 s
      if (myRoute && Date.now() - routeSeenAt < 15000) return;
      myRoute = null; routeKey = ''; routeState = 'none'; return;
    }
    routeSeenAt = Date.now();
    const key = JSON.stringify(pts.map((p) => p.map((x) => Math.round(x * 1e4) / 1e4)));
    if (key === routeKey) return;
    routeKey = key; routeState = 'loading';
    chrome.runtime.sendMessage({ type: 'route', points: pts }, (r) => {
      if (key !== routeKey) return;
      if (r?.ok) { myRoute = r.line; routeState = 'ok'; }
      else { myRoute = null; routeState = 'failed'; }
    });
  }

  /**
   * Where the driver is: their real location (if it is on or near their route),
   * else the start of their directions. Never the place they are looking at on
   * the map: that is not where they are.
   */
  function driverPosition() {
    // directions on screen but the route is still loading: wait, do not guess
    if (routeState === 'loading' || (!myRoute && location.href.includes('/maps/dir/'))) return null;
    // with directions: the real location only if the driver is actually on their route, else the start of the directions
    if (myRoute) return gps && nearest(gps, myRoute).d < 300 ? gps : myRoute[0];
    return gps || null;
  }
  // the driver's real location (the browser asks once for Google Maps)
  try {
    navigator.geolocation.watchPosition((pos) => { gps = [pos.coords.latitude, pos.coords.longitude]; noteGps(gps); }, () => {}, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  } catch { /* no location: use the start of the directions */ }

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
    el.querySelector('.lr-close').addEventListener('click', () => { el.classList.remove('lr-on'); el.classList.add('lr-dismissed'); });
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
      : !driverPosition() ? 'LifeRoute · get directions (or allow location) to receive alerts'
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
    const far = Math.max(1200, ...hits.map((h) => h.r.straight)) * 1.15;   // metres to the edge
    const k = 44 / far;
    const xy = (p) => {
      const x = (p[1] - me[1]) * Math.cos(rad(me[0])) * 111320 * k;
      const y = -(p[0] - me[0]) * 110540 * k;
      return [Math.max(-48, Math.min(48, x)).toFixed(1), Math.max(-48, Math.min(48, y)).toFixed(1)];
    };
    const path = (line) => line.map((p) => xy(p).join(',')).join(' ');
    const ringKm = far > 12000 ? 5 : far > 3000 ? 2 : 1;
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
  const kmShort = (m) => (m < 1000 ? `${Math.round(m / 50) * 50} m` : `${(Math.round(m / 100) / 10).toString()} km`);
  const minText = (s) => (s < 60 ? 'less than a minute' : `${Math.ceil(s / 60)} min`);
  const minSay = (s) => (s < 60 ? 'less than a minute' : `${Math.ceil(s / 60)} minute${Math.ceil(s / 60) === 1 ? '' : 's'}`);
  const kindWord = (v, n) => (n > 1 ? 'emergency vehicles' : v.kind === 'fire' ? 'fire engine' : v.kind === 'ambulance' ? 'ambulance' : v.kind === 'police' ? 'police car' : 'emergency vehicle');
  const MILESTONES = [30, 20, 15, 10, 5, 3, 2, 1];
  const spokenAt = new Map();   // vehicle id -> last milestone (minutes) announced

  /**
   * Show the alert for the most urgent vehicle and keep it updated.
   * Voice: when a vehicle first concerns the driver, then at 30, 20, 15, 10, 5,
   * 3, 2 and 1 minutes, and when it is very close.
   */
  function show(hits, me) {
    const el = banner();
    const top = hits[0], v = top.v, r = top.r, n = hits.length;
    const word = kindWord(v, n);
    const Word = word[0].toUpperCase() + word.slice(1);
    const more = n > 1 ? ` (${n} on your route)` : '';
    const from = compass(me, v.p);
    let title, sub, say;
    const An = n > 1 ? `${NUM[n] || n} emergency vehicles` : word === 'ambulance' ? 'An ambulance' : word === 'fire engine' ? 'A fire engine' : word === 'police car' ? 'A police car' : 'An emergency vehicle';
    const heavyTip = 'Traffic is heavy there: start making a clear lane now. Move left and do not block junctions.';
    if (r.kind === 'infront') {
      title = `${Word} on your route ahead of you`;
      sub = `${kmShort(r.straight)} ahead, going the same way${more}. Do not overtake; keep your distance.`;
      say = `The ${word} is on your route ahead of you. Do not overtake; keep your distance.`;
    } else if (r.critical) {
      title = `${Word} very close · give way now`;
      sub = `${kmShort(r.road)} away, coming from the ${from}${more}. Keep left, slow down and give way now.`;
      say = `Attention. The ${word} is very close, coming from the ${from}. Keep left, slow down and give way now.`;
    } else {
      const how = r.dir === 'same' ? 'will catch up with you' : r.dir === 'opposite' ? 'will pass you coming the other way' : 'will reach you';
      const where = r.meetFromMe < 150 ? 'where you are' : `about ${kmShort(r.meetFromMe)} along your route`;
      const advice = r.heavy ? heavyTip : r.dir === 'opposite' ? 'Keep to your lane and let it through.' : 'Keep left and give way when it reaches you, or take another route.';
      title = `${Word} ${how} · in ${minText(r.eta)}`;
      sub = `${where[0].toUpperCase()}${where.slice(1)}${more}. ${advice}`;
      say = `Attention. ${An} ${how} in about ${minSay(r.eta)}, ${r.meetFromMe < 150 ? 'where you are' : `${km(r.meetFromMe)} along your route`}. ${advice}`;
    }
    say = say.replace('An ambulance', 'An ambulance').replace('An fire engine', 'A fire engine').replace('An emergency', 'An emergency');
    el.querySelector('.lr-title').textContent = title;
    el.querySelector('.lr-sub').textContent = sub;
    el.classList.toggle('lr-critical', !!r.critical);
    el.classList.add('lr-on');
    // voice milestones for the most urgent vehicle
    const mins = r.eta / 60;
    const reached = r.critical ? 0 : MILESTONES.filter((m) => mins <= m).pop() ?? 31;
    const prev = spokenAt.get(v.id);
    if (voice && (prev === undefined || reached < prev || (r.kind !== lastSpoken.kind && Date.now() - lastSpoken.ts > 5000))) {
      if (el.classList.contains('lr-dismissed') && !r.critical && prev !== undefined && reached >= 5) { /* dismissed: only urgent updates */ }
      else speak(say);
      spokenAt.set(v.id, reached);
      lastSpoken = { key: v.id, kind: r.kind, level: r.critical ? 2 : 1, ts: Date.now() };
    }
  }

  function hide() {
    const el = document.getElementById(ID);
    if (el?.classList.contains('lr-on')) el.classList.remove('lr-on');
    el?.classList.remove('lr-dismissed');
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

  // Lucide "ambulance", "flame" and "shield" icons
  const SHIELD = '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>';
  const AMBULANCE = '<path d="M10 10H6"/><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.28a1 1 0 0 0-.684-.948l-1.923-.641a1 1 0 0 1-.578-.502l-1.539-3.076A1 1 0 0 0 16.382 8H14"/><path d="M8 8v4"/><path d="M9 18h6"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>';
  const FLAME = '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>';
  let moving = false, moveT = null;

  const marks = new Map();   // vehicle id -> { el, fix: { p, t, ahead, speed } }
  let view = null, rectNow = null, visBox = null;

  /** Where the vehicle is now: its last reported position, moved on along its route at its measured speed. */
  function pointAlong(line, m) {
    for (let i = 1; i < line.length; i++) {
      const d = dist(line[i - 1], line[i]);
      if (m <= d) { const t = d ? m / d : 0; return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t]; }
      m -= d;
    }
    return line[line.length - 1];
  }
  function livePos(mk) {
    const f = mk.fix;
    if (!f.ahead || f.ahead.length < 2 || !f.speed) return f.p;
    return pointAlong(f.ahead, f.speed * Math.min(4, (Date.now() - f.t) / 1000));
  }

  function place(mk, info) {
    let xy = toScreen(livePos(mk), view, rectNow);
    const { L, R, T, B } = visBox;
    let edge = null;
    if (!(xy[0] > L + 10 && xy[0] < R - 10 && xy[1] > T + 10 && xy[1] < B - 10)) {
      // off-screen: pin it to the edge of the map, pointing at it
      const Te = T + 90, Be = B - 60, Le = L + 50, Re = R - 70;   // clear of Google's search bar and buttons
      const cx = (Le + Re) / 2, cy = (Te + Be) / 2, dx = xy[0] - cx, dy = xy[1] - cy;
      const k = Math.min(((Re - Le) / 2) / Math.abs(dx || 1e-9), ((Be - Te) / 2) / Math.abs(dy || 1e-9));
      xy = [cx + dx * k, cy + dy * k];
      edge = (Math.atan2(dy, dx) * 180) / Math.PI;
    }
    mk.el.style.left = `${xy[0].toFixed(1)}px`; mk.el.style.top = `${xy[1].toFixed(1)}px`;
    mk.el.classList.toggle('lr-edge', edge !== null);
    if (edge !== null) mk.el.querySelector('.lr-ev-arrow').style.transform = `rotate(${edge.toFixed(0)}deg)`;
  }

  /** Draw the emergency vehicles that concern this driver (and only those) on the Google Maps map. */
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
    view = mapView() || view;   // keep the last map position if the address has none for a moment
    if (!view || moving) { svg.innerHTML = ''; marks.forEach((m) => m.el.remove()); marks.clear(); return; }
    rectNow = mapRect();
    visBox = { L: Math.max(rectNow.left, left), R: rectNow.left + rectNow.width, T: rectNow.top, B: rectNow.top + rectNow.height };
    let paths = '';
    const seen = new Set();
    tracked.forEach(({ v: ev, r: info, hits }, id) => {
      if (!ev.p || (hits || 0) < 2) return;
      const name = ev.kind === 'fire' ? 'Fire engine' : ev.kind === 'police' ? 'Police car' : 'Ambulance';
      const label = info.kind === 'infront' ? `${name} · ahead of you` : `${name} · ${minText(info.eta)}`;
      if (ev.ahead && ev.ahead.length > 1) {
        const pts = ev.ahead.map((p) => toScreen(p, view, rectNow).map((n) => n.toFixed(1)).join(',')).join(' ');
        paths += `<polyline points="${pts}" class="lr-ev-glow"/><polyline points="${pts}" class="lr-ev-path"/>`;
      }
      seen.add(id);
      let mk = marks.get(id);
      if (!mk) {
        const el = document.createElement('div');
        el.className = `lr-ev lr-concern ${ev.kind === 'fire' ? 'lr-fire' : ev.kind === 'police' ? 'lr-police' : ''}`;
        el.innerHTML = `<span class="lr-ev-arrow"></span><span class="lr-ev-dot"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ev.kind === 'fire' ? FLAME : ev.kind === 'police' ? SHIELD : AMBULANCE}</svg></span><span class="lr-ev-label"></span>`;
        layer.appendChild(el);
        mk = { el, fix: { p: ev.p, t: Date.now(), ahead: ev.ahead, speed: 0 } };
        marks.set(id, mk);
      } else if (mk.fix.p[0] !== ev.p[0] || mk.fix.p[1] !== ev.p[1]) {
        // new position: measure its real speed, keep moving it smoothly from here
        const now = Date.now();
        const sp = dist(mk.fix.p, ev.p) / Math.max(0.5, (now - mk.fix.t) / 1000);
        mk.fix = { p: ev.p, t: now, ahead: ev.ahead, speed: Math.min(45, mk.fix.speed ? mk.fix.speed * 0.5 + sp * 0.5 : sp) };
      }
      mk.el.querySelector('.lr-ev-label').textContent = label;
      place(mk, info);
    });
    marks.forEach((mk, id) => { if (!seen.has(id)) { mk.el.remove(); marks.delete(id); } });
    svg.innerHTML = paths;
  }

  // move the icons smoothly between updates
  (function animate() {
    if (view && !moving && marks.size) marks.forEach((mk) => place(mk));
    requestAnimationFrame(animate);
  })();

  // hide the drawing while the map is being dragged or zoomed; redraw when it settles
  function startMove() {
    moving = true;
    const layer = document.getElementById(LAYER);
    if (layer) { layer.querySelector('svg').innerHTML = ''; marks.forEach((m) => m.el.remove()); marks.clear(); }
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
  /**
   * Will this emergency vehicle and the driver actually meet, and when?
   * Both are moving: the vehicle along its route at its average speed (which
   * already includes traffic), the driver along their Google Maps route at the
   * speed Google expects. For every stretch the two routes share, compare when
   * each of them gets there. Where the vehicle arrives at the same time as the
   * driver, or the order swaps (it catches up, or they cross), they meet.
   * No meeting (the driver is already past, or long gone) = no alert.
   */
  const MEET_S = 25;           // arriving within 25 s of each other counts as meeting
  const CLOSE_S = 45, CLOSE_M = 700;
  const windowFor = (heavy) => (heavy ? 40 : 30) * 60;   // heavy traffic: warn earlier

  function cumulative(line) {
    const c = [0];
    for (let i = 1; i < line.length; i++) c.push(c[i - 1] + dist(line[i - 1], line[i]));
    return c;
  }
  /** Traffic level (0-3) the vehicle reported around point i of its route. */
  function trafficAt(v, i) {
    let lv = 0;
    (v.jams || []).forEach(([k, l]) => { if (Math.abs(k - i) <= 8) lv = Math.max(lv, l); });
    return lv;
  }
  /** The driver's speed (m/s): from their movement, else Google's travel time for the route, else 11 m/s. */
  let gpsSpeed = 0, firstFixAt = 0;
  /** Location shows the driver has not moved for 20 s or more. */
  function driverStopped() { return gps && firstFixAt && Date.now() - firstFixAt > 20000 && gpsSpeed < 1; }
  function driverPace() {
    if (gpsSpeed > 3) return gpsSpeed;
    if (myRoute && googleTime > 60) return Math.min(30, Math.max(4, cumulative(myRoute).pop() / googleTime));
    return 11;
  }

  function relation(v, me) {
    if (!v.ahead || v.ahead.length < 2) return null;
    const paceA = v.pace > 1 ? v.pace : 14;
    const straight = dist(me, v.p);
    const cumA = cumulative(v.ahead);
    const onIts = nearest(me, v.ahead);
    const meHit0 = myRoute ? nearest(me, myRoute) : null;
    // no directions, the driver is stopped, or they are on its road but not on their own route: they stay where they are
    if (!myRoute || driverStopped() || (onIts.d < ON_ROUTE_M && meHit0.d > 150)) {
      if (onIts.d >= ON_ROUTE_M) return null;
      const road = cumA[onIts.idx] + dist(v.ahead[onIts.idx], me);
      const eta = road / paceA, heavy = trafficAt(v, onIts.idx) >= 2;
      if (eta > windowFor(heavy)) return null;
      return { kind: 'approaching', road, eta, straight, meetFromMe: 0, dir: 'here', heavy, critical: road < CLOSE_M || eta < CLOSE_S };
    }
    const paceMe = driverPace();
    const cumM = cumulative(myRoute);
    const meHit = nearest(me, myRoute);
    const s0 = cumM[meHit.idx] + dist(myRoute[meHit.idx], me);
    // it is already on my route in front of me, going my way
    const itOnMine = nearest(v.p, myRoute);
    const next = v.ahead[Math.min(v.ahead.length - 1, 5)];
    if (itOnMine.d < OVERLAP_M && itOnMine.idx > meHit.idx && nearest(next, myRoute).idx >= itOnMine.idx) {
      return { kind: 'infront', eta: 0, road: 0, straight, meetFromMe: 0 };
    }
    // shared points: when does each of us get there?
    let prev = null, meet = null;
    for (let i = 0; i < v.ahead.length; i++) {
      const h = nearest(v.ahead[i], myRoute);
      if (h.d >= OVERLAP_M) { prev = null; continue; }
      const sM = cumM[h.idx] + dist(myRoute[h.idx], v.ahead[i]) - s0;
      if (sM < -30) { prev = null; continue; }           // behind me on my route
      const tA = cumA[i] / paceA, tC = Math.max(0, sM) / paceMe;
      const f = tA - tC;
      if (Math.abs(f) <= MEET_S || (prev && Math.sign(prev.f) !== Math.sign(f))) {
        const dir = prev ? (h.idx >= prev.mi ? 'same' : 'opposite') : (sM < 150 ? 'here' : 'same');
        meet = { i, tA, sM: Math.max(0, sM), mi: h.idx, dir };
        break;
      }
      prev = { f, mi: h.idx };
    }
    if (!meet) return null;
    const heavy = trafficAt(v, meet.i) >= 2;
    const eta = Math.max(meet.tA, 0);
    if (eta > windowFor(heavy)) return null;
    const road = cumA[meet.i];
    const kind = onIts.d < ON_ROUTE_M ? 'approaching' : 'route';
    return { kind, road, eta, straight, meetFromMe: meet.sM, dir: kind === 'approaching' && meet.sM < 150 ? 'here' : meet.dir, heavy,
      critical: (meet.sM < 300 && (road < CLOSE_M || eta < CLOSE_S)) };
  }

  // Google's travel time for the selected route (from the directions panel), to estimate the driver's speed
  let googleTime = 0;
  function readGoogleTime() {
    const el = document.querySelector('[id^="section-directions-trip-0"]') || document.querySelector('[data-trip-index="0"]');
    const t = el ? el.innerText : '';
    const m = t.match(/(?:(\d+)\s*(?:hr|h)\s*)?(\d+)\s*min/);
    googleTime = m ? (Number(m[1] || 0) * 60 + Number(m[2])) * 60 : 0;
  }
  // the driver's speed from their own movement (GPS)
  let lastFix = null;
  function noteGps(p) {
    const now = Date.now();
    if (lastFix && now - lastFix.t > 3000) {
      const sp = dist(lastFix.p, p) / ((now - lastFix.t) / 1000);
      gpsSpeed = gpsSpeed ? gpsSpeed * 0.6 + sp * 0.4 : sp;
      lastFix = { p, t: now };
    } else if (!lastFix) { lastFix = { p, t: now }; firstFixAt = now; }
  }

  // a vehicle that concerns the driver stays on the alert and the map until it has gone past
  const tracked = new Map();   // vehicle id -> { v, r, seen }
  const passedIds = new Map(); // vehicle id -> time it went past me
  let lastTrip = '', lastRouteKey = '', lastMe = null;
  let passedUntil = 0;
  function passed(v) {
    const word = kindWord(v, 1);
    const el = banner();
    el.querySelector('.lr-title').textContent = `The ${word} has passed`;
    el.querySelector('.lr-sub').textContent = 'Thank you for giving way. You can continue normally.';
    el.classList.remove('lr-critical');
    el.classList.add('lr-on', 'lr-passed');
    const svg = el.querySelector('.lr-radar'); if (svg) svg.innerHTML = '';
    passedUntil = Date.now() + 6000;
    spokenAt.delete(v.id);
    if (voice) speak(`The ${word} has passed. Thank you for giving way.`);
  }
  let lastHits = [];

  function check() {
    updateRoute();
    readGoogleTime();
    status();
    if (Date.now() < demoUntil) return;          // a demo alert from the pop-up is showing
    const me = driverPosition();
    // a new trip (other directions, or the driver is somewhere else): start again, no old alerts
    const trip = `${routeKey}|${me ? me.map((x) => x.toFixed(2)).join(',') : ''}`;
    if (trip !== lastTrip) {
      const moved = lastMe && me ? dist(lastMe, me) : Infinity;
      if (routeKey !== lastRouteKey || moved > 1000) { tracked.clear(); spokenAt.clear(); passedIds.clear(); lastHits = []; hide(); }
      lastTrip = trip; lastRouteKey = routeKey; lastMe = me;
    }
    if (!me) { if (tracked.size) { tracked.clear(); hide(); } return; }
    const now = Date.now();
    const fresh = live.ok && now - live.ts < 10000;   // connection hiccup: keep showing what we have
    if (fresh) live.vehicles.forEach((v) => {
      if (passedIds.has(v.id) && now - passedIds.get(v.id) < 10 * 60000) return;   // already passed me: no more alerts
      const r = relation(v, me);
      const was = tracked.get(v.id);
      if (was) {
        // it was about to reach me and now it is behind me or in front of me (seen twice in a row): it has gone past
        const goneBy = was.r.kind !== 'infront' && was.r.eta < 120 && (!r || r.kind === 'infront') && dist(me, v.p) < 2500;
        was.pass = goneBy ? (was.pass || 0) + 1 : 0;
        if (was.pass >= 2) {
          passed(v);
          tracked.delete(v.id);
          passedIds.set(v.id, now);
          return;
        }
      }
      if (r) tracked.set(v.id, { v, r, seen: now, live: now, tick: now, pass: was ? was.pass : 0, hits: (was ? was.hits || 0 : 0) + 1 });
      else if (was) {
        // the prediction wobbled: keep it on the map, counting down from the last estimate…
        const straight = dist(me, v.p);
        // …unless it is clearly not coming: much further away than when it was last coming, or "very close" but far
        if (straight > (was.r.straight || 0) + 1500 || (was.r.critical && straight > 1500)) {
          tracked.delete(v.id); spokenAt.delete(v.id);
          return;
        }
        was.v = v; was.live = now;
        was.r = { ...was.r, eta: Math.max(0, was.r.eta - (now - was.tick) / 1000) };
        was.tick = now;
      }
    });
    // forget a vehicle only when it has really stopped concerning me: no meeting for 60 s, or no position for 90 s
    tracked.forEach((t, id) => { if (now - t.seen > 60000 || now - t.live > 90000) { tracked.delete(id); spokenAt.delete(id); } });
    const rank = { approaching: 0, route: 1, infront: 2 };
    // a vehicle is shown once two checks in a row agree (no one-off flashes)
    lastHits = [...tracked.values()].filter((t) => (t.hits || 0) >= 2).sort((a, b) => rank[a.r.kind] - rank[b.r.kind] || a.r.eta - b.r.eta);
    if (!lastHits.length) { if (Date.now() > passedUntil) hide(); return; }
    document.getElementById(ID)?.classList.remove('lr-passed');
    radar(me, lastHits);
    show(lastHits, me);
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
      const fake = [me0[0] + (a.critical ? 0.002 : -0.03), me0[1] + 0.003];
      const hit = { v: { id: 'demo', kind: 'ambulance', p: fake, ahead: [fake, me0] },
        r: a.critical ? { kind: 'approaching', road: 250, eta: 20, straight: 250, critical: true }
                      : { kind: 'route', road: 7000, eta: 9 * 60, straight: 3300, meetFromMe: 900, dir: 'same', heavy: false } };
      spokenAt.delete('demo');
      radar(me0, [hit]);
      show([hit], me0);
    }
  });
  poll();
  setInterval(poll, 2000);
})();
