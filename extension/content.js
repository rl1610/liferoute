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
  // the driver's real location (the browser asks once for Google Maps)
  try {
    navigator.geolocation.watchPosition((pos) => { gps = [pos.coords.latitude, pos.coords.longitude]; }, () => {}, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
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
  const kindWord = (v, n) => (n > 1 ? 'emergency vehicles' : v.kind === 'fire' ? 'fire engine' : v.kind === 'ambulance' ? 'ambulance' : 'emergency vehicle');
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
    if (r.kind === 'approaching') {
      const advice = r.critical ? 'Keep left, slow down and give way now.' : 'Keep left and give way when it reaches you.';
      title = r.critical ? `${Word} very close · give way now` : `${Word} coming your way · ${minText(r.eta)}`;
      sub = `${kmShort(r.road)} away by road, coming from the ${from}${more}. ${advice}`;
      say = r.critical ? `Attention. The ${word} is very close, coming from the ${from}. ${advice}`
        : `Attention. ${n > 1 ? `${NUM[n] || n} emergency vehicles are` : `An ${word === 'fire engine' ? 'fire engine' : word} is`} coming your way, about ${minSay(r.eta)} away, from the ${from}. ${advice}`;
    } else if (r.kind === 'infront') {
      title = `${Word} on your route ahead of you`;
      sub = `${kmShort(r.straight)} ahead, going the same way${more}. Do not overtake; keep your distance.`;
      say = `The ${word} is on your route ahead of you. Do not overtake; keep your distance.`;
    } else {
      title = `${Word} will use your route · in ${minText(r.eta)}`;
      sub = `It joins your route ${kmShort(r.joinFromMe)} ahead of you and uses ${kmShort(r.overlap)} of it${more}. Consider another route, or keep left and give way.`;
      say = `Attention. ${n > 1 ? `${NUM[n] || n} emergency vehicles` : `An ${word}`} will use your route in about ${minSay(r.eta)}, ${km(r.joinFromMe)} ahead of you. Consider another route, or keep left and give way.`;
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
    const visL = Math.max(rect.left, left), visR = rect.left + rect.width, visT = rect.top, visB = rect.top + rect.height;
    const inView = ([x, y]) => x > visL + 10 && x < visR - 10 && y > visT + 10 && y < visB - 10;
    let paths = '';
    const seen = new Set();
    const list = [...live.vehicles];
    tracked.forEach((t, id) => { if (!list.some((x) => x.id === id)) list.push(t.v); });   // keep until it has gone past
    list.forEach((ev) => {
      if (ev.kind === 'police' || !ev.p) return;
      const info = tracked.get(ev.id)?.r;
      const name = ev.kind === 'fire' ? 'Fire engine' : 'Ambulance';
      const label = !info ? name : info.kind === 'infront' ? `${name} · ahead of you` : `${name} · ${minText(info.eta)}`;
      if (ev.ahead && ev.ahead.length > 1) {
        const pts = ev.ahead.map((p) => toScreen(p, v, rect).map((n) => n.toFixed(1)).join(',')).join(' ');
        paths += `<polyline points="${pts}" class="lr-ev-glow"/><polyline points="${pts}" class="lr-ev-path"/>`;
      }
      let xy = toScreen(ev.p, v, rect);
      let edge = null;
      if (!inView(xy)) {
        if (!info) return;
        // off-screen but on its way to me: pin it to the edge of the map, pointing at it
        const T = visT + 90, B = visB - 60, Lm = visL + 50, R = visR - 70;   // clear of Google's search bar and buttons
        const cx = (Lm + R) / 2, cy = (T + B) / 2;
        const dx = xy[0] - cx, dy = xy[1] - cy;
        const kx = ((R - Lm) / 2) / Math.abs(dx || 1e-9), ky = ((B - T) / 2) / Math.abs(dy || 1e-9);
        const kk = Math.min(kx, ky);
        xy = [cx + dx * kk, cy + dy * kk];
        edge = (Math.atan2(dy, dx) * 180) / Math.PI;
      }
      seen.add(ev.id);
      let el = marks.get(ev.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `lr-ev ${ev.kind === 'fire' ? 'lr-fire' : ''}`;
        el.innerHTML = `<span class="lr-ev-arrow"></span><span class="lr-ev-dot"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SIREN}</svg></span>
          <span class="lr-ev-label"></span>`;
        el.style.transition = 'none';
        el.style.left = `${xy[0].toFixed(1)}px`; el.style.top = `${xy[1].toFixed(1)}px`;
        layer.appendChild(el);
        marks.set(ev.id, el);
        requestAnimationFrame(() => { el.style.transition = ''; });
      } else {
        el.style.left = `${xy[0].toFixed(1)}px`; el.style.top = `${xy[1].toFixed(1)}px`;
      }
      el.querySelector('.lr-ev-label').textContent = label;
      el.classList.toggle('lr-edge', edge !== null);
      el.classList.toggle('lr-concern', !!info);
      if (edge !== null) el.querySelector('.lr-ev-arrow').style.transform = `rotate(${edge.toFixed(0)}deg)`;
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
  const NOTIFY_S = 30 * 60;   // tell drivers when the vehicle is 30 minutes or less away
  /** Road distance along `line` from its start to the point nearest p (index idx). */
  function along(line, idx, p) {
    let s = 0;
    for (let i = 0; i < idx; i++) s += dist(line[i], line[i + 1]);
    return s + dist(line[idx], p);
  }

  /**
   * How an emergency vehicle concerns the driver, or null:
   *  approaching: I am on its route ahead of it (it will pass me);
   *  route:       it will use part of my route ahead of me;
   *  infront:     it is already on my route in front of me, going my way.
   * eta: seconds until it reaches me / my route, from its average speed.
   */
  function relation(v, me) {
    if (!v.ahead || v.ahead.length < 2) return null;
    const pace = v.pace > 1 ? v.pace : 14;
    const straight = dist(me, v.p);
    const onIts = nearest(me, v.ahead);
    if (onIts.d < ON_ROUTE_M) {
      const road = along(v.ahead, onIts.idx, me);
      const eta = road / pace;
      if (eta > NOTIFY_S) return null;
      return { kind: 'approaching', road, eta, straight, critical: road < CRITICAL_M || eta < 45 };
    }
    if (!myRoute) return null;
    const myIdx = nearest(me, myRoute).idx;
    let overlap = 0, prevOn = false, joinI = -1, joinMine = -1;
    for (let i = 0; i < v.ahead.length; i++) {
      const h = nearest(v.ahead[i], myRoute);
      const on = h.d < OVERLAP_M && h.idx >= myIdx - 1;
      if (on && joinI < 0) { joinI = i; joinMine = h.idx; }
      if (on && prevOn) overlap += dist(v.ahead[i - 1], v.ahead[i]);
      prevOn = on;
    }
    if (overlap < MIN_OVERLAP || joinI < 0) return null;
    const itOnMine = nearest(v.p, myRoute);
    if (itOnMine.d < OVERLAP_M && itOnMine.idx > myIdx) return { kind: 'infront', eta: 0, road: 0, straight, overlap };
    const road = along(v.ahead, Math.max(0, joinI - 1), v.ahead[joinI]);
    const eta = road / pace;
    if (eta > NOTIFY_S) return null;
    const meOnRoute = nearest(me, myRoute).d < 150;
    const joinFromMe = meOnRoute ? Math.max(0, along(myRoute, joinMine, myRoute[joinMine]) - along(myRoute, myIdx, me)) : dist(me, myRoute[joinMine]);
    return { kind: 'route', road, eta, straight, overlap, joinFromMe };
  }

  // a vehicle that concerns the driver stays on the alert and the map until it has gone past
  const tracked = new Map();   // vehicle id -> { v, r, seen }
  const passedIds = new Map(); // vehicle id -> time it went past me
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
    status();
    if (Date.now() < demoUntil) return;          // a demo alert from the pop-up is showing
    const me = driverPosition();
    if (!me || !live.ok || Date.now() - live.ts > 10000) { hide(); lastHits = []; return; }
    const now = Date.now();
    live.vehicles.forEach((v) => {
      const r = relation(v, me);
      const was = tracked.get(v.id);
      // it was coming towards me and now it is not: it has gone past
      if (was && was.r.kind === 'approaching' && (!r || r.kind !== 'approaching') && dist(me, v.p) < 2000) {
        passed(v);
        tracked.delete(v.id);
        passedIds.set(v.id, now);
        return;
      }
      if (passedIds.has(v.id) && now - passedIds.get(v.id) < 10 * 60000) return;   // already passed me: no more alerts
      if (r) tracked.set(v.id, { v, r, seen: now });
      else if (tracked.has(v.id)) tracked.get(v.id).v = v;   // keep position fresh while confirming it has passed
    });
    // forget a vehicle only after it has stopped concerning me for 6 s (gone past, left my route, or offline)
    tracked.forEach((t, id) => { if (now - t.seen > 6000) { tracked.delete(id); spokenAt.delete(id); } });
    const rank = { approaching: 0, route: 1, infront: 2 };
    lastHits = [...tracked.values()].sort((a, b) => rank[a.r.kind] - rank[b.r.kind] || a.r.eta - b.r.eta);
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
                      : { kind: 'route', road: 7000, eta: 9 * 60, straight: 3300, overlap: 1200, joinFromMe: 900 } };
      spokenAt.delete('demo');
      radar(me0, [hit]);
      show([hit], me0);
    }
  });
  poll();
  setInterval(poll, 2000);
})();
