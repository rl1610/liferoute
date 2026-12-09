/* Emergency services interface (dark mode). */
window.LR = window.LR || {};

LR.emergency = (() => {
  const { icon, paint, fmtMin, fmtDist, esc, divIcon, kindIcon, toast } = LR.ui;
  let map, me, meMarker, destMarker, session, startName = 'Port Louis';
  let layers = {};
  let routes = [], chosen = 0, dest = null;
  let nav = null;                       // { route, m, total, startTs }
  let showUnits = true;
  let gpsStop = null, gpsMode = false;   // following the phone's real GPS
  const sheet = () => document.getElementById('e-sheet');

  // ---------- setup ----------
  function open(s) {
    session = s;
    document.getElementById('e-unit').textContent = s.id;
    if (!map) {
      map = LR.ui.map('emap', true);
      layers = {
        cams: L.layerGroup().addTo(map), obs: L.layerGroup().addTo(map), units: L.layerGroup().addTo(map),
        alt: L.layerGroup().addTo(map), route: L.layerGroup().addTo(map), signals: L.layerGroup().addTo(map),
      };
      wire();
      // tap the map to set where the vehicle starts
      map.on('click', (e) => { if (!nav) setStart([e.latlng.lat, e.latlng.lng], 'the point you tapped'); });
      // let the crew look around the map; follow the vehicle again after 8 s
      map.on('dragstart', () => { if (nav) { nav.userPanned = true; clearTimeout(nav.panT); nav.panT = setTimeout(() => { if (nav) nav.userPanned = false; }, 8000); } });
      LR.bus.onStatus(() => { const lb = document.getElementById('e-live'); if (lb && nav) { lb.outerHTML = liveBadge(); paint(); } });
      LR.ai.onUpdate(() => { drawCameras(); if (!document.getElementById('cam-panel').hidden) renderCameras(); });
      LR.vision.onUpdate(() => { if (!document.getElementById('cam-panel').hidden) renderCameras(); });
      LR.vision.refresh();
      LR.bus.onChange(drawUnits);
      LR.bus.onObstruction(() => { drawObstructions(); if (nav) checkReroute(true); });
    }
    const unit = LR.data.fleet.find((v) => v.id === s.id);
    me = unit.start.slice();
    drawCameras(); drawObstructions(); drawMe();
    map.setView(me, 13);
    showPick();
    setTimeout(() => map.invalidateSize(), 50);
  }

  /** Follow the phone's real GPS: the vehicle drives for real and its position is shared live. */
  function locate() {
    if (gpsStop) gpsStop();
    toast('Finding your GPS position…');
    let first = true;
    gpsStop = LR.ui.watchGps((p, heading) => {
      if (first) { first = false; gpsMode = true; setStart(p, 'My GPS location', true); return; }
      onGpsFix(p, heading);
    }, (msg) => { if (first) toast(msg); });
  }

  function stopGps() {
    if (gpsStop) gpsStop();
    gpsStop = null; gpsMode = false;
  }

  /** A new GPS fix: move the vehicle; during navigation, track progress and re-route if off the route. */
  function onGpsFix(p, heading) {
    me = p;
    drawMe();
    if (!nav) return;
    const hit = LR.geo.distToLine(me, nav.route.line);
    if (hit.d <= 70) nav.m = nav.cum[hit.idx] + LR.geo.dist(nav.route.line[hit.idx], me);   // progress only while on the route
    nav.heading = heading ?? LR.geo.bearing(me, LR.geo.along(nav.route.line, nav.m + 25).p);
    nav.off = hit.d > 70 ? (nav.off || 0) + 1 : 0;
    if (nav.off >= 3 && Date.now() - (nav.lastReplan || 0) > 15000) { nav.lastReplan = Date.now(); replan('Off route. Recalculating.'); }
  }

  /** Make a route the active navigation route. */
  function setNavRoute(r) {
    nav.route = r;
    nav.m = 0;
    nav.cum = [0];
    for (let i = 1; i < r.line.length; i++) nav.cum.push(nav.cum[i - 1] + LR.geo.dist(r.line[i - 1], r.line[i]));
    nav.total = nav.cum[nav.cum.length - 1];
  }

  async function replan(say) {
    try {
      const fresh = await LR.routing.plan(me, dest.p, { emergency: true });
      if (!nav || !fresh.length) return;
      routes = fresh; chosen = 0;
      drawRoutes();
      setNavRoute(routes[0]);
      layers.alt.clearLayers();
      LR.ui.speak(say, true);
      renderNavSheet();
    } catch { /* keep current route */ }
  }

  /** Move the vehicle's starting point (before navigation). */
  function setStart(p, name, fromGps) {
    if (nav) return;
    if (!fromGps) stopGps();
    me = p;
    startName = name;
    drawMe();
    map.setView(me, Math.max(map.getZoom(), 13));
    if (dest) planTo(dest); else showPick();
    toast(`Starting from ${name}`);
  }

  function wire() {
    document.getElementById('e-cams').addEventListener('click', () => {
      const p = document.getElementById('cam-panel');
      p.hidden = !p.hidden;
      if (!p.hidden) renderCameras();
    });
    document.getElementById('cam-close').addEventListener('click', () => { document.getElementById('cam-panel').hidden = true; });
    document.getElementById('e-units').addEventListener('click', (e) => {
      showUnits = !showUnits;
      e.currentTarget.setAttribute('aria-pressed', String(showUnits));
      drawUnits();
    });
    document.getElementById('e-signout').addEventListener('click', () => {
      stopNav(true);
      stopGps();
      LR.auth.signOut();
      LR.bus.remove(session.id);
      LR.app.go('start');
    });
    const range = document.getElementById('hour-range');
    range.value = String(Math.round(LR.ai.hourNow() * 2) / 2);
    range.addEventListener('input', () => {
      LR.ai.setHour(Number(range.value));
      LR.vision.refresh();
      if (dest && !nav) planTo(dest);
    });
  }

  // ---------- map drawing ----------
  function drawMe() {
    if (!map) return;
    const html = icon(kindIcon[session.kind] || 'siren');
    if (!meMarker) meMarker = L.marker(me, { icon: divIcon('mk--me', html, 36), zIndexOffset: 1000 }).addTo(map);
    meMarker.setLatLng(me);
  }

  function drawCameras() {
    if (!map) return;
    layers.cams.clearLayers();
    LR.data.cameras.forEach((c) => {
      const s = LR.ai.camera(c.id);
      const lv = LR.ai.LEVELS[s.level];
      L.marker([c.lat, c.lng], { icon: divIcon('mk--cam', icon('cctv'), 26) })
        .on('add', (e) => { e.target.getElement().firstChild.style.background = lv.colour; })
        .bindPopup(`<b>${esc(c.name)}</b><br>${lv.label} · <span class="num">${Math.round(s.speed)} km/h</span>${s.seen !== null && s.seen !== undefined ? `<br><span class="num">${s.seen}</span> vehicles in view` : ''}${s.oracle ? `<br>Oracle AI: ${esc(s.oracle.summary)}` : ''}<br>Congestion in 30 min: <b class="num">${Math.round(s.prob * 100)}%</b>`)
        .addTo(layers.cams);
    });
    paint();
  }

  function drawObstructions() {
    if (!map) return;
    layers.obs.clearLayers();
    const ic = { accident: 'car-front', roadworks: 'construction', flooding: 'waves', debris: 'triangle-alert' };
    LR.data.obstructions.forEach((o) => {
      L.marker([o.lat, o.lng], { icon: divIcon('mk--obs', icon(ic[o.type] || 'triangle-alert'), 28) })
        .bindPopup(`<b>Obstructed road</b><br>${esc(o.label)}<br><span style="color:#64748B">Source: ${esc(o.source)}</span>`)
        .addTo(layers.obs);
    });
    paint();
  }

  function drawUnits() {
    if (!map) return;
    layers.units.clearLayers();
    if (!showUnits) return;
    LR.bus.vehicles.forEach((v) => {
      if (v.id === session?.id) return;
      if (v.line) L.polyline(v.line, { color: '#14B8A6', weight: 3, opacity: 0.55, dashArray: '2 8', lineCap: 'round' }).addTo(layers.units);
      L.marker(v.p, { icon: divIcon(`mk--unit ${v.kind}`, icon(kindIcon[v.kind] || 'siren'), 30) })
        .bindPopup(`<b class="mono">${esc(v.label || v.id)}</b> · ${esc(v.service)}${v.remote ? " · live" : " · simulated"}<br>To ${esc(v.dest || '—')}<br>ETA <b class="num">${fmtMin(v.eta || 0)} min</b>`)
        .addTo(layers.units);
    });
    paint();
  }

  function drawRoutes() {
    layers.alt.clearLayers(); layers.route.clearLayers(); layers.signals.clearLayers();
    routes.forEach((r, i) => {
      if (i === chosen) return;
      L.polyline(r.line, { color: '#64748B', weight: 5, opacity: 0.8, dashArray: '8 8' })
        .on('click', () => { chosen = i; drawRoutes(); showRoutes(); })
        .addTo(layers.alt);
    });
    const r = routes[chosen];
    if (!r) return;
    // priority corridor: outlined teal line
    L.polyline(r.line, { color: '#14B8A6', weight: 11, opacity: 0.9 }).addTo(layers.route);
    L.polyline(r.line, { color: '#0F172A', weight: 4, opacity: 1 }).addTo(layers.route);
    r.signals.forEach((j) => {
      j.marker = L.marker(j.p, { icon: divIcon('mk--sig', icon('traffic-cone'), 22) })
        .bindPopup(`<b>Junction ${j.id}</b><br>Signal priority will be requested on approach`)
        .addTo(layers.signals);
    });
    paint();
  }

  // ---------- destination ----------
  function showPick() {
    const quick = [...LR.data.hospitals, ...LR.data.incidents];
    sheet().innerHTML = `
      <div class="search">
        <div class="label-sm muted">Start from · now: ${esc(startName)} · or tap the map</div>
        <div class="chips">
          <button class="chip" id="e-gps">${icon('locate-fixed')}My GPS location</button>
          ${LR.data.starts.map((st) => `<button class="chip${st.name === startName ? ' is-on' : ''}" data-start="${st.id}">${icon('map-pin')}${esc(st.name)}</button>`).join('')}
        </div>
        <h2 class="title-md">Where is the emergency?</h2>
        <label class="input-field-icon">
          ${icon('search')}
          <input id="e-q" placeholder="Search a place in Mauritius" autocomplete="off">
        </label>
        <div class="chips">
          ${quick.map((d) => `<button class="chip" data-dest="${d.id}">${icon(d.id.startsWith('inc') ? 'triangle-alert' : 'hospital')}${esc(d.name.replace(' Hospital', ''))}</button>`).join('')}
        </div>
        <div class="results" id="e-results"></div>
      </div>`;
    paint();
    sheet().querySelectorAll('[data-dest]').forEach((b) => b.addEventListener('click', () => {
      const d = quick.find((x) => x.id === b.dataset.dest);
      planTo({ name: d.name, area: d.area, p: [d.lat, d.lng] });
    }));
    sheet().querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => {
      const st = LR.data.starts.find((x) => x.id === b.dataset.start);
      setStart([st.lat, st.lng], st.name);
    }));
    document.getElementById('e-gps').onclick = locate;
    searchBox(document.getElementById('e-q'), document.getElementById('e-results'), (d) => planTo(d));
  }

  async function planTo(d) {
    dest = d;
    LR.ui.unlockAudio();
    if (destMarker) destMarker.remove();
    destMarker = L.marker(d.p, { icon: divIcon('mk--dest', icon('flag'), 30) }).addTo(map);
    sheet().innerHTML = `<p class="body-md muted">${icon('loader')} Finding the fastest route with live traffic…</p>`;
    paint();
    try {
      routes = await LR.routing.plan(me, d.p, { emergency: true });
      chosen = 0;
      if (!routes.length) throw new Error('No route found');
      drawRoutes();
      map.fitBounds(L.latLngBounds(routes[0].line).pad(0.15), { paddingBottomRight: [0, 260] });
      showRoutes();
    } catch (e) {
      sheet().innerHTML = `<p class="alert alert-error">${esc(e.message)}. Check the internet connection.</p><button class="button-secondary" id="e-back">Change destination</button>`;
      document.getElementById('e-back').onclick = showPick;
    }
  }

  function showRoutes() {
    const r = routes[chosen];
    const saved = Math.max(0, r.normal - r.eta);
    const avoided = new Set(routes.flatMap((x) => x.blocked.map((o) => o.id)));
    r.blocked.forEach((o) => avoided.delete(o.id));
    sheet().innerHTML = `
      <div>
        <div class="label-sm muted">From ${esc(startName)} to ${esc(dest.name)}${dest.area ? ` · ${esc(dest.area)}` : ''}</div>
        <div class="eta"><span class="eta__big">${fmtMin(r.eta)}</span><span class="eta__unit">min</span>
          <span class="body-lg muted num">${fmtDist(r.distance)}</span></div>
      </div>
      ${LR.ui.congestionBar(r.levels)}
      <div class="badges">
        ${saved > 60 ? `<span class="badge badge--good">${icon('zap')}<span class="num">${fmtMin(saved)} min</span> saved with priority</span>` : ''}
        ${avoided.size ? `<span class="badge badge--accent">${icon('octagon-x')}Avoids ${avoided.size} obstructed road${avoided.size > 1 ? 's' : ''}</span>` : ''}
        ${r.blocked.length ? `<span class="badge badge--bad">${icon('triangle-alert')}Obstruction on route</span>` : ''}
        <span class="badge badge--accent">${icon('traffic-cone')}<span class="num">${r.signals.length}</span> signals with priority</span>
      </div>
      <button class="button-primary button-with-icon" id="e-start">${icon('navigation')}Start Emergency Navigation</button>
      ${routes.length > 1 ? `
        <div class="routes">
          ${routes.map((x, i) => `
            <button class="route-opt${i === chosen ? ' is-on' : ''}" data-r="${i}">
              <span class="route-opt__swatch"></span>
              <span><span class="label-lg num">${fmtMin(x.eta)} min</span> <span class="body-md muted num">· ${fmtDist(x.distance)}</span><br>
              <span class="body-md muted">${i === 0 ? 'Fastest now' : x.blocked.length ? 'Obstructed road' : `+${fmtMin(x.eta - routes[0].eta)} min`}</span></span>
              ${x.blocked.length ? icon('octagon-x') : ''}
            </button>`).join('')}
        </div>` : ''}
      <div class="button-row">
        <button class="button-secondary button-with-icon" id="e-change">${icon('map-pin')}Change start or destination</button>
        <button class="button-secondary button-with-icon" id="e-report">${icon('triangle-alert')}Report obstruction</button>
      </div>`;
    paint();
    sheet().querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { chosen = Number(b.dataset.r); drawRoutes(); showRoutes(); }));
    document.getElementById('e-start').onclick = startNav;
    document.getElementById('e-change').onclick = () => { clearRoute(); showPick(); };
    document.getElementById('e-report').onclick = () => reportObstruction(map.getCenter());
  }

  function clearRoute() {
    routes = []; dest = null;
    Object.values(layers).forEach((l) => l !== layers.cams && l !== layers.obs && l !== layers.units && l.clearLayers());
    if (destMarker) { destMarker.remove(); destMarker = null; }
  }

  // ---------- navigation (simulated drive for the demo) ----------
  function startNav() {
    LR.ui.unlockAudio();
    const r = routes[chosen];
    nav = { m: 0, last: performance.now(), stepIdx: 0, lastCheck: 0, lastTraffic: Date.now(), warned: new Set(), gps: gpsMode };
    setNavRoute(r);
    LR.ui.keepAwake(true);
    layers.alt.clearLayers();
    document.getElementById('e-banner').hidden = false;
    LR.ui.speak(`Emergency navigation started. ${fmtMin(r.eta)} minutes to ${dest.name}. Signal priority requested along the route.`);
    map.setView(me, 16);
    renderNavSheet();
    requestAnimationFrame(drive);
  }

  function renderNavSheet() {
    const r = nav.route;
    const remaining = Math.max(0, nav.total - nav.m);
    const etaS = r.eta * (remaining / nav.total);
    const arrive = new Date(Date.now() + etaS * 1000);
    sheet().innerHTML = `
      <div class="eta"><span class="eta__big">${fmtMin(etaS)}</span><span class="eta__unit">min</span>
        <span class="body-lg muted num">${fmtDist(remaining)} · arrive ${arrive.toTimeString().slice(0, 5)}</span></div>
      <div class="badges">
        <span class="badge badge--accent">${icon('traffic-cone')}<span class="num" id="e-sig-count">${r.signals.filter((j) => j.done).length}/${r.signals.length}</span> signals cleared</span>
        ${liveBadge()}
        <span class="badge">${icon(nav.gps ? 'locate-fixed' : 'play')}${nav.gps ? 'Live GPS' : 'Demo drive'}</span>
      </div>
      <div class="button-row">
        <button class="button-secondary button-with-icon" id="e-gm">${icon('map')}Test driver alert on Google Maps</button>
        <button class="button-secondary button-with-icon" id="e-civ">${icon('share-2')}Send link to a driver</button>
      </div>
      <button class="button-secondary button-with-icon" id="e-jam">${icon('cctv')}Demo: camera sees a jam ahead</button>
      <div class="button-row">
        <button class="button-secondary button-with-icon" id="e-report2">${icon('triangle-alert')}Report obstruction</button>
        <button class="button-primary button-danger button-with-icon" id="e-end" style="background:#EF4444;color:#fff">${icon('square')}End</button>
      </div>`;
    paint();
    document.getElementById('e-end').onclick = () => stopNav();
    document.getElementById('e-civ').onclick = shareDriverLink;
    document.getElementById('e-gm').onclick = () => window.open(driverTestUrl(), '_blank');
    document.getElementById('e-report2').onclick = () => reportObstruction(L.latLng(me));
    document.getElementById('e-jam').onclick = demoJamAhead;
  }

  function liveBadge() {
    const on = LR.bus.online() && session.token;
    return `<span class="badge ${on ? 'badge--good' : ''}" id="e-live">${icon(on ? 'radio-tower' : 'wifi-off')}${on ? 'Live: drivers ahead are alerted' : session.token ? 'Connecting…' : 'Offline: not shared'}</span>`;
  }

  /**
   * A Google Maps directions link along this vehicle's route ahead (from ~1.5 km
   * to ~5 km ahead). A driver with the LifeRoute extension who opens it has a
   * route that overlaps the ambulance's, so the extension alerts them.
   */
  function driverTestUrl() {
    const total = nav.total;
    const a = LR.geo.along(nav.route.line, Math.min(nav.m + 1500, total - 400)).p;
    const b = LR.geo.along(nav.route.line, Math.min(nav.m + 5000, total - 50)).p;
    return LR.app.gmapsDir(a, b);
  }

  async function shareDriverLink() {
    const url = driverTestUrl();
    const text = 'LifeRoute test: open this in Chrome with the LifeRoute extension. Google Maps will warn you when my ambulance uses your route.';
    try {
      if (navigator.share) { await navigator.share({ title: 'LifeRoute driver alert test', text, url }); return; }
      await navigator.clipboard.writeText(url);
      toast('Google Maps link copied. Send it to a driver who has the extension.');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      window.prompt('Copy this link and send it to the driver:', url);
    }
  }

  // ---------- re-routing on camera-detected congestion ----------
  const CAM_NEAR = 250;          // a camera watches the route if it is within 250 m of it
  const AHEAD = 12000;           // look this far ahead along the route

  /** Cameras on the route ahead of the vehicle, nearest first. */
  function camerasAhead() {
    const idx = LR.geo.distToLine(me, nav.route.line).idx;
    const rest = nav.route.line.slice(idx);
    const out = [];
    LR.data.cameras.forEach((c) => {
      const hit = LR.geo.distToLine([c.lat, c.lng], rest);
      if (hit.d > CAM_NEAR) return;
      const along = LR.geo.length(rest.slice(0, hit.idx + 1));
      if (along > 80 && along < AHEAD) out.push({ c, along });
    });
    return out.sort((a, b) => a.along - b.along);
  }

  /** If a camera ahead sees heavy traffic, look for a faster way round it. */
  async function checkTraffic() {
    if (!nav || nav.checking) return;
    const jam = camerasAhead().find(({ c }) => LR.ai.camera(c.id).level >= 2 && !nav.warned.has(c.id));
    if (!jam) return;
    nav.checking = true;
    nav.warned.add(jam.c.id);
    const s = LR.ai.camera(jam.c.id);
    const lv = LR.ai.LEVELS[s.level].label.toLowerCase();
    try {
      const fresh = await LR.routing.plan(me, dest.p, { emergency: true, around: [jam.c.lat, jam.c.lng] });
      if (!nav) return;
      const avoids = (r) => LR.geo.distToLine([jam.c.lat, jam.c.lng], r.line).d > CAM_NEAR;
      const through = fresh.find((r) => !avoids(r));
      const around = fresh.find((r) => avoids(r) && !r.blocked.length);
      const remaining = nav.route.eta * Math.max(0, 1 - nav.m / nav.total);
      const current = through ? through.eta : remaining;
      if (around && around.eta + 20 < current) {
        const saved = Math.max(1, Math.round((current - around.eta) / 60));
        routes = [around, ...fresh.filter((r) => r !== around)]; chosen = 0;
        drawRoutes();
        setNavRoute(around);
        layers.alt.clearLayers();
        LR.ui.speak(`Camera ${jam.c.id.replace('CAM-', '')} shows ${lv} traffic ahead. Re-routing around it, about ${saved} minute${saved === 1 ? '' : 's'} faster than going through the jam.`, true);
        toast(`${jam.c.id}: ${lv} traffic ahead · re-routed, ${saved} min faster than through the jam`);
        renderNavSheet();
      } else {
        LR.ui.speak(`Camera ${jam.c.id.replace('CAM-', '')} shows ${lv} traffic ahead. Your route is still the fastest. Signal priority stays on.`, true);
        toast(`${jam.c.id}: ${lv} traffic ahead · current route is still the fastest`);
      }
    } catch { /* keep current route */ }
    finally { if (nav) nav.checking = false; }
  }

  /** Demo: make the next camera on the route show a traffic jam. */
  function demoJamAhead() {
    if (!nav) return;
    let next = camerasAhead().find((x) => x.along > 1500);
    if (!next) {
      // no camera far enough ahead: move the nearest camera onto the road 2.5 km ahead
      const p = LR.geo.along(nav.route.line, nav.m + 2500).p;
      const cam = LR.data.cameras.slice().sort((a, b) => LR.geo.dist(p, [a.lat, a.lng]) - LR.geo.dist(p, [b.lat, b.lng]))[0];
      cam.lat = p[0]; cam.lng = p[1];
      drawCameras();
      next = { c: cam };
    }
    nav.warned.delete(next.c.id);
    toast(`${next.c.id} now shows heavy traffic footage · analysing…`);
    LR.vision.setFootage(next.c.id, 'highway-jam');
    nav.lastTraffic = 0;
  }

  function drive(now) {
    if (!nav) return;
    const dt = Math.min(0.5, (now - nav.last) / 1000);
    nav.last = now;
    if (!nav.gps) nav.m += 18 * 2 * dt;         // demo drive (time runs 2× faster); live GPS moves it otherwise
    const a = LR.geo.along(nav.route.line, nav.m);
    const b = LR.geo.along(nav.route.line, nav.m + 25);
    if (!nav.gps) { me = a.p; drawMe(); }
    if (!nav.userPanned) map.panTo(me, { animate: false });
    updateBanner();
    updateSignals();
    if (Math.round(nav.m) % 60 < 2) renderNavSheetLite();
    if (Date.now() - nav.lastCheck > 2000) {
      nav.lastCheck = Date.now();
      LR.bus.publish({
        id: session.id, kind: session.kind, service: session.service, p: me, heading: nav.gps && nav.heading != null ? nav.heading : LR.geo.bearing(a.p, b.p),
        line: nav.route.line, dest: dest.name, eta: nav.route.eta * Math.max(0, 1 - nav.m / nav.total),
      });
      const lb = document.getElementById('e-live');
      if (lb) { lb.outerHTML = liveBadge(); paint(); }
    }
    if (Date.now() - nav.lastTraffic > 6000) { nav.lastTraffic = Date.now(); checkTraffic(); }
    if (nav.gps ? LR.geo.dist(me, dest.p) < 40 : a.done) { arrive(); return; }
    requestAnimationFrame(drive);
  }

  function renderNavSheetLite() {
    const remaining = Math.max(0, nav.total - nav.m);
    const big = sheet().querySelector('.eta__big');
    if (big) big.textContent = fmtMin(nav.route.eta * (remaining / nav.total));
  }

  function updateBanner() {
    const steps = nav.route.steps;
    // find the next manoeuvre ahead of the vehicle
    let acc = 0, next = steps[steps.length - 1], distTo = 0;
    for (const st of steps) {
      acc += st.distance;
      if (acc > nav.m + 5) { next = steps[Math.min(steps.indexOf(st) + 1, steps.length - 1)]; distTo = acc - nav.m; break; }
    }
    document.getElementById('e-turn').textContent = LR.ui.stepText(next);
    document.getElementById('e-turn-dist').textContent = `in ${fmtDist(distTo)}`;
    const ic = document.getElementById('e-turn-icon');
    const want = LR.ui.stepIcon(next);
    if (ic.getAttribute('data-lucide') !== want) {
      ic.outerHTML = `<i data-lucide="${want}" id="e-turn-icon"></i>`;
      paint();
    }
  }

  /** Request signal priority (green wave) as the vehicle approaches each junction. */
  function updateSignals() {
    nav.route.signals.forEach((j) => {
      const d = LR.geo.dist(me, j.p);
      if (!j.requested && d < 400) {
        j.requested = true;
        j.marker?.setIcon(divIcon('mk--sig is-priority', icon('traffic-cone'), 22));
        paint();
        toast(`Junction ${j.id}: priority green requested`);
      }
      if (j.requested && !j.done && d > 60 && LR.geo.distToLine(j.p, nav.route.line.slice(LR.geo.distToLine(me, nav.route.line).idx)).d > 30) {
        j.done = true;
        const el = document.getElementById('e-sig-count');
        if (el) el.textContent = `${nav.route.signals.filter((x) => x.done).length}/${nav.route.signals.length}`;
      }
    });
  }

  async function checkReroute(newObstruction) {
    if (!nav) return;
    const rest = nav.route.line.slice(LR.geo.distToLine(me, nav.route.line).idx);
    const blocked = LR.data.obstructions.some((o) => LR.geo.distToLine([o.lat, o.lng], rest).d < 45);
    if (!blocked) return;
    try {
      const fresh = await LR.routing.plan(me, dest.p, { emergency: true });
      if (!fresh.length || fresh[0].blocked.length) return;
      routes = fresh; chosen = 0;
      drawRoutes();
      setNavRoute(routes[0]);
      LR.ui.speak('Obstruction ahead. Route recalculated.', true);
      toast(newObstruction ? 'New obstruction reported · route recalculated' : 'Route recalculated');
    } catch { /* keep current route */ }
  }

  function stopNav(silent) {
    if (!nav) return;
    nav = null;
    LR.ui.keepAwake(false);
    document.getElementById('e-banner').hidden = true;
    LR.bus.remove(session.id);
    if (!silent) { clearRoute(); showPick(); map.setView(me, 13); }
  }

  function arrive() {
    LR.ui.speak(`You have arrived at ${dest.name}.`);
    toast(`Arrived at ${dest.name}`);
    stopNav();
  }

  // ---------- obstructions ----------
  function reportObstruction(latlng) {
    const o = { id: `OBS-${Date.now() % 100000}`, type: 'debris', label: 'Road obstructed (crew report)', lat: latlng.lat, lng: latlng.lng, source: `Crew ${session.id}` };
    LR.bus.shareObstruction(o);
    toast('Obstruction reported to all units and drivers');
    if (dest && !nav) planTo(dest);
  }

  // ---------- cameras panel ----------
  const drawn = {};   // camera id -> footage key drawn in its canvas

  function renderCameras() {
    const h = LR.ai.hourNow();
    const vs = LR.vision.status(), os = LR.vision.oracleStatus();
    document.getElementById('cam-hour').textContent =
      `Time ${String(Math.floor(h)).padStart(2, '0')}:${h % 1 ? '30' : '00'} (${LR.vision.isPeak(h) ? 'peak' : 'off-peak'} footage). `
      + (vs === 'loading' ? 'Loading the vehicle detector…' : vs === 'failed' ? 'The vehicle detector could not load.' : '')
      + (os === 'working' ? ' Asking Oracle AI…' : os === 'failed' ? ' Oracle AI is unreachable; using the detector only.' : '');
    const list = document.getElementById('cam-list');
    if (list.children.length !== LR.data.cameras.length) {
      const opts = `<option value="auto">Auto (time of day)</option>${Object.entries(LR.vision.LIB).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}<option value="upload">Upload photo or video…</option>`;
      list.innerHTML = LR.data.cameras.map((c) => `
        <div class="cam" data-cam="${c.id}">
          <div><div class="label-lg">${esc(c.name)}</div><div class="cam__meta body-md muted" data-f="meta"></div></div>
          <div style="text-align:right"><span class="badge" data-f="level"></span><div class="body-md muted num" data-f="prob"></div></div>
          <div class="prob" title="Probability of congestion in 30 minutes"><span data-f="bar"></span></div>
          <canvas class="cam__shot" data-f="shot" width="480" height="270" aria-label="Camera footage with detected vehicles"></canvas>
          <div class="cam__ai body-md" data-f="ai"></div>
          <div class="cam__tools">
            <select class="cam__pick body-md" data-f="pick" aria-label="Footage for ${c.id}">${opts}</select>
            <button class="button-secondary cam__jam" data-f="jam">Simulate jam</button>
            <input type="file" accept="image/*,video/*" hidden data-f="file">
          </div>
        </div>`).join('');
      list.querySelectorAll('.cam').forEach((el) => {
        const id = el.dataset.cam;
        const pick = el.querySelector('[data-f=pick]'), file = el.querySelector('[data-f=file]');
        pick.addEventListener('change', () => {
          if (pick.value === 'upload') { file.click(); return; }
          LR.vision.setFootage(id, pick.value);
        });
        file.addEventListener('change', () => {
          const f = file.files[0];
          if (!f) { pick.value = 'auto'; return; }
          LR.vision.setFootage(id, { upload: URL.createObjectURL(f), kind: f.type.startsWith('video') ? 'video' : 'image', name: f.name });
          toast(`Analysing ${f.name}…`);
        });
        el.querySelector('[data-f=jam]').addEventListener('click', () => { pick.value = 'highway-jam'; LR.vision.setFootage(id, 'highway-jam'); });
      });
    }
    LR.data.cameras.forEach((c) => {
      const el = list.querySelector(`[data-cam="${c.id}"]`);
      const s = LR.ai.camera(c.id), r = LR.vision.results[c.id];
      const lv = LR.ai.LEVELS[s.level];
      const pc = Math.round(s.prob * 100);
      const f = (k) => el.querySelector(`[data-f=${k}]`);
      f('meta').innerHTML = `<span class="mono">${c.id}</span>${r ? `<span class="num">${r.count} vehicle${r.count === 1 ? "" : "s"} detected</span>` : `<span class="num">${s.count} veh/min (estimate)</span>`}<span class="num">${Math.round(s.speed)} km/h</span>${s.obstruction ? '<span style="color:#EF4444">Road blocked</span>' : ''}`;
      f('level').textContent = lv.label; f('level').style.color = lv.colour;
      f('prob').textContent = `${pc}% in 30 min`;
      f('bar').style.width = `${pc}%`; f('bar').style.background = pc > 70 ? '#EF4444' : pc > 40 ? '#F59E0B' : '#22C55E';
      const o = r && r.oracle;
      f('ai').innerHTML = !r ? '<span class="muted">Analysing footage…</span>'
        : `<span class="muted">${esc(r.label || '')}</span><br>`
          + (o ? `<b>Oracle AI:</b> ${esc(o.congestion)}${o.blocked ? `, road blocked (${esc(o.obstruction)})` : ''}. ${esc(o.summary)}`
               : '<span class="muted">Oracle AI verdict pending…</span>');
      const pick = f('pick');
      if (document.activeElement !== pick) pick.value = LR.vision.choice(c.id);
      if (r && drawn[c.id] !== r.key) { drawn[c.id] = r.key; LR.vision.draw(f('shot'), r); }
    });
  }

  // ---------- place search (OpenStreetMap Nominatim, Mauritius only) ----------
  function searchBox(input, out, pick) {
    let t = null;
    input.addEventListener('input', () => {
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 3) { out.innerHTML = ''; return; }
      t = setTimeout(async () => {
        try {
          const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=mu&limit=5&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'en' } });
          const list = await res.json();
          out.innerHTML = list.map((r, i) => `<button class="result" data-i="${i}">${icon('map-pin')}<span class="body-md">${esc(r.display_name.split(',').slice(0, 3).join(','))}</span></button>`).join('') || '<p class="body-md muted">No places found</p>';
          paint();
          out.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => {
            const r = list[Number(b.dataset.i)];
            pick({ name: r.display_name.split(',')[0], area: r.display_name.split(',')[1]?.trim(), p: [Number(r.lat), Number(r.lon)] });
          }));
        } catch { out.innerHTML = '<p class="body-md muted">Search is unavailable offline. Use a quick pick above.</p>'; }
      }, 450);
    });
  }

  return { open, searchBox };
})();
