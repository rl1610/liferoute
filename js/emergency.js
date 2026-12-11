/* Emergency services interface (dark mode). */
window.LR = window.LR || {};

LR.emergency = (() => {
  const { icon, paint, fmtMin, fmtDist, esc, divIcon, kindIcon, toast } = LR.ui;
  let map, me, meMarker, destMarker, session, startName = 'Port Louis';
  let layers = {};
  let routes = [], chosen = 0, dest = null;
  let nav = null;                       // { route, m, total, startTs }
  let showUnits = false;   // other units: shown with the radio-tower button
  let gpsStop = null, gpsMode = false;   // following the phone's real GPS
  const sheet = () => document.getElementById('e-sheet');

  // ---------- setup ----------
  function open(s) {
    session = s;
    LR.routing.setVehicle(s.kind);   // how deep the water can be for this vehicle
    document.getElementById('e-unit').textContent = s.id;
    if (!map) {
      map = LR.ui.map('emap', true);
      layers = {
        cams: L.layerGroup().addTo(map), obs: L.layerGroup().addTo(map), units: L.layerGroup().addTo(map),
        alt: L.layerGroup().addTo(map), route: L.layerGroup().addTo(map), traffic: L.layerGroup().addTo(map), suggest: L.layerGroup().addTo(map), signals: L.layerGroup().addTo(map),
        sensors: L.layerGroup().addTo(map),
      };
      pollSensors(); setInterval(pollSensors, 5000);
      setInterval(pollIncidents, 5000);
      wire();
      // tap the map to set where the vehicle starts
      map.on('click', (e) => { if (!nav) setStart([e.latlng.lat, e.latlng.lng], 'the point you tapped'); });
      // let the crew look around the map; follow the vehicle again after 8 s
      map.on('dragstart', () => { if (nav) { nav.userPanned = true; clearTimeout(nav.panT); nav.panT = setTimeout(() => { if (nav) nav.userPanned = false; }, 8000); } });
      LR.bus.onStatus(() => { const lb = document.getElementById('e-live'); if (lb && nav) { lb.outerHTML = liveBadge(); paint(); } });
      LR.ai.onUpdate(() => { drawCameras(); drawTraffic(); if (!document.getElementById('cam-panel').hidden) renderCameras(); });
      LR.vision.onUpdate(() => { if (!document.getElementById('cam-panel').hidden) renderCameras(); });
      LR.vision.refresh();
      LR.bus.onChange(drawUnits);
      LR.bus.onObstruction(() => { drawObstructions(); if (nav) checkReroute(true); });
    }
    const unit = LR.data.fleet.find((v) => v.id === s.id);
    me = unit.start.slice();
    drawCameras(); drawObstructions(); drawMe();
    incSeen.clear(); incShown = null; document.getElementById('e-inc').hidden = true;
    if (s.kind === 'fire') pollIncidents();   // flood incidents are for the Fire and Rescue Service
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
    return;   // the cameras are not shown on the map: their traffic shows on the route, details in the cameras panel
    // eslint-disable-next-line no-unreachable
    LR.data.cameras.forEach((c) => {
      const s = LR.ai.camera(c.id);
      const lv = LR.ai.LEVELS[s.level];
      L.marker([c.lat, c.lng], { icon: divIcon('mk--cam', icon('cctv'), 26) })
        .on('add', (e) => { e.target.getElement().firstChild.style.background = lv.colour; })
        .bindPopup(`<b>${esc(c.name)}</b><br>${lv.label} · <span class="num">${Math.round(s.speed)} km/h</span>${s.seen !== null && s.seen !== undefined ? `<br><span class="num">${s.seen}</span> vehicles in view` : ''}<br>Congestion in 30 min: <b class="num">${Math.round(s.prob * 100)}%</b>`)
        .addTo(layers.cams);
    });
    paint();
  }

  function drawObstructions() {
    if (!map) return;
    layers.obs.clearLayers();
    const ic = { accident: 'car-front', roadworks: 'construction', flooding: 'waves', debris: 'triangle-alert' };
    LR.data.obstructions.forEach((o) => {
      const flooded = o.type === 'flooding';
      const tag = flooded ? `Flooded${typeof o.depth === 'number' ? ` · ${Math.round(o.depth)} cm` : ''}` : 'Closed';
      const html = `<div class="mk-closed ${flooded ? 'mk-closed--flood' : ''}">${icon(ic[o.type] || 'triangle-alert')}<span>${tag}</span></div>`;
      L.marker([o.lat, o.lng], { icon: L.divIcon({ className: '', html, iconSize: [110, 30], iconAnchor: [15, 15] }), zIndexOffset: 400 })
        .bindPopup(() => obstructionPopup(o), { minWidth: 230 })
        .on('popupopen', (e) => wireObstructionPopup(o, e.popup))
        .addTo(layers.obs);
    });
    paint();
  }

  /** Details of a closed or flooded road; fire crews can respond to a flood and go there from here. */
  function obstructionPopup(o) {
    const flooded = o.type === 'flooding';
    const limit = LR.routing.WADE_CM[session?.kind] ?? 25;
    let html = `<div class="obs-pop"><b>${flooded ? 'Flooded road' : 'Obstructed road'}</b><br>${esc(o.label)}`
      + (flooded && typeof o.depth === 'number'
        ? `<br>${LR.routing.blocks(o) ? `<b style="color:#EF4444">Too deep for your vehicle</b> (limit ${limit} cm): re-routed` : `Your vehicle can drive through (limit ${limit} cm)`}` : '')
      + `<br><span style="color:#64748B">Source: ${esc(o.source)}</span>`;
    if (flooded && session?.kind === 'fire') {
      const inc = incList.find((i) => i.obs === o.id && i.status !== 'closed');
      if (inc && inc.mine) html += `<div class="obs-pop__state">You are responding.</div><button class="button-primary" data-obs-go="nav">${icon('navigation')}Navigate there</button>`;
      else if (inc && inc.status === 'assigned') html += `<div class="obs-pop__state"><b>${esc(inc.unit)}</b> is responding.</div><button class="button-secondary" data-obs-go="also">${icon('navigation')}Go there too</button>`;
      else html += `<button class="button-primary" data-obs-go="respond">${icon('siren')}Respond and go there</button>`;
    }
    return `${html}</div>`;
  }
  function wireObstructionPopup(o, popup) {
    paint();
    const el = popup.getElement();
    el?.querySelectorAll('[data-obs-go]').forEach((b) => b.onclick = async () => {
      map.closePopup();
      const inc = incList.find((i) => i.obs === o.id && i.status !== 'closed')
        || { id: `obs:${o.id}`, place: (o.label.match(/\((.*)\)$/) || [])[1] || 'flooded road', depth: o.depth || 0, lat: o.lat, lng: o.lng };
      if (b.dataset.obsGo === 'respond' && !String(inc.id).startsWith('obs:')) await incAction('respond', inc);
      else await incAction('go', inc);
    });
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
    // priority corridor: outlined teal line, with live traffic inside it
    L.polyline(r.line, { color: '#14B8A6', weight: 12, opacity: 0.9 }).addTo(layers.route);
    drawTraffic();
    r.signals.forEach((j) => {
      j.marker = L.marker(j.p, { icon: divIcon('mk--sig', icon('traffic-cone'), 22) })
        .bindPopup(`<b>Junction ${j.id}</b><br>Signal priority will be requested on approach`)
        .addTo(layers.signals);
    });
    paint();
  }

  /** Live traffic along the active route, coloured like a traffic map (from the road cameras). */
  const TRAFFIC_COLOURS = ['#22C55E', '#EAB308', '#F97316', '#EF4444'];
  function trafficRuns(line) {
    const runs = [];
    let cur = null;
    for (let i = 0; i < line.length; i++) {
      const lv = LR.ai.factorAt(line[i]).level ?? 0;
      if (!cur || cur.lv !== lv) { if (cur) cur.pts.push(line[i]); cur = { lv, pts: [line[i]] }; runs.push(cur); }
      else cur.pts.push(line[i]);
    }
    return runs.filter((r) => r.pts.length > 1);
  }
  function drawTraffic() {
    if (!map || !layers.traffic) return;
    layers.traffic.clearLayers();
    const r = nav ? nav.route : routes[chosen];
    if (!r) return;
    const from = nav ? Math.max(0, LR.geo.distToLine(me, r.line).idx) : 0;
    L.polyline(r.line.slice(0, from + 1), { color: '#0F172A', weight: 5, opacity: 1 }).addTo(layers.traffic);
    trafficRuns(r.line.slice(from)).forEach((run) => {
      L.polyline(run.pts, { color: TRAFFIC_COLOURS[run.lv], weight: 5, opacity: 1 }).addTo(layers.traffic);
    });
  }
  const trafficLegend = () => `<div class="traffic-legend body-md muted">Traffic on route:
    ${['Free', 'Moderate', 'Heavy', 'Severe'].map((t, i) => `<span><i style="background:${TRAFFIC_COLOURS[i]}"></i>${t}</span>`).join('')}</div>`;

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
      ${trafficLegend()}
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
    nav = { m: 0, last: performance.now(), stepIdx: 0, lastCheck: 0, lastTraffic: Date.now(), startedAt: Date.now(), warned: new Set(), gps: gpsMode };
    setNavRoute(r);
    LR.ui.keepAwake(true);
    layers.alt.clearLayers();
    document.getElementById('e-banner').hidden = false;
    LR.ui.speak(`Emergency navigation started. ${fmtMin(r.eta)} minutes to ${dest.name}. Signal priority requested along the route.`);
    map.setView(me, 16);
    renderNavSheet();
    startTicker();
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
      <div id="e-suggest"></div>
      ${trafficLegend()}
      <button class="button-secondary button-with-icon" id="e-jam">${icon('cctv')}Demo: camera sees a jam ahead</button>
      <div class="button-row">
        <button class="button-secondary button-with-icon" id="e-report2">${icon('triangle-alert')}Report obstruction</button>
        <button class="button-primary button-danger button-with-icon" id="e-end" style="background:#EF4444;color:#fff">${icon('square')}End</button>
      </div>`;
    paint();
    document.getElementById('e-end').onclick = () => stopNav();
    renderSuggestion();
    document.getElementById('e-report2').onclick = () => reportObstruction(L.latLng(me));
    document.getElementById('e-jam').onclick = demoJamAhead;
  }

  function liveBadge() {
    const on = LR.bus.online() && session.token;
    return `<span class="badge ${on ? 'badge--good' : ''}" id="e-live">${icon(on ? 'radio-tower' : 'wifi-off')}${on ? 'Live: drivers ahead are alerted' : session.token ? 'Connecting…' : 'Offline: not shared'}</span>`;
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

  /**
   * Look for a faster route while driving:
   *  - straight away when a camera ahead sees heavy traffic (with detours around it);
   *  - otherwise every 30 s, in case traffic changed elsewhere.
   * A faster route is suggested to the crew (map + voice); they choose to take it or not.
   */
  async function checkTraffic() {
    if (!nav || nav.checking || nav.suggest || nav.demoBusy) return;
    const jam = camerasAhead().find(({ c }) => LR.ai.camera(c.id).level >= 2 && !nav.warned.has(c.id));
    if (!jam && Date.now() - (nav.lastGeneral || nav.startedAt || 0) < 30000) return;
    nav.checking = true;
    if (jam) nav.warned.add(jam.c.id); else nav.lastGeneral = Date.now();
    try {
      const fresh = await LR.routing.plan(me, dest.p, { emergency: true, ...(jam ? { around: [jam.c.lat, jam.c.lng] } : {}) });
      if (!nav) return;
      const rest = nav.route.line.slice(LR.geo.distToLine(me, nav.route.line).idx);
      const same = (r) => LR.geo.overlap(r.line, rest, 40) > 0.85;
      const avoids = (r) => !jam || LR.geo.distToLine([jam.c.lat, jam.c.lng], r.line).d > CAM_NEAR;
      const rescored = () => LR.routing.score({ ...nav.route, line: rest, segDur: nav.route.segDur.slice(LR.geo.distToLine(me, nav.route.line).idx) }, true).eta;
      // the route I am on (through the jam, if there is one) vs the fastest other route
      const current = fresh.find(same) || (jam && fresh.find((r) => !avoids(r)));
      const currentEta = current ? current.eta : rescored();
      const better = fresh.find((r) => r !== current && !same(r) && !r.blocked.length);
      nav.lastGeneral = Date.now();
      const lv = jam ? LR.ai.LEVELS[LR.ai.camera(jam.c.id).level].label.toLowerCase() : null;
      const where = jam ? `${lv[0].toUpperCase()}${lv.slice(1)} traffic at ${jam.c.name} (${jam.c.id})` : 'Traffic on your route has changed';
      if (better && better.eta + 45 < currentEta) {
        const saved = Math.max(1, Math.round((currentEta - better.eta) / 60));
        nav.suggest = { route: better, saved, where, until: Date.now() + 45000 };
        L.polyline(better.line, { color: '#0F172A', weight: 10, opacity: 0.9 }).addTo(layers.suggest);
        L.polyline(better.line, { color: '#22C55E', weight: 6, opacity: 1, dashArray: '12 8' }).addTo(layers.suggest);
        LR.ui.speak(`${jam ? `Camera ${jam.c.id.replace('CAM-', '')} shows ${lv} traffic ahead. ` : ''}A faster route is available, saving about ${saved} minute${saved === 1 ? '' : 's'}. Tap take faster route to switch.`, true);
        renderSuggestion();
      } else if (jam) {
        LR.ui.speak(`Camera ${jam.c.id.replace('CAM-', '')} shows ${lv} traffic ahead. No faster route; stay on this route. Signal priority stays on.`, true);
        toast(`${where} · no faster route, keep going`);
      }
    } catch { /* keep current route */ }
    finally { if (nav) nav.checking = false; }
  }

  /** The suggestion card in the navigation sheet. */
  function renderSuggestion() {
    const box = document.getElementById('e-suggest');
    if (!box) return;
    const sg = nav && nav.suggest;
    if (!sg) { box.innerHTML = ''; return; }
    box.innerHTML = `
      <div class="suggest">
        <div class="suggest__head">${icon('git-branch')}<div><div class="label-lg">Faster route available · saves ${sg.saved} min</div>
          <div class="body-md muted">${esc(sg.where)}. New route shown in green.</div></div></div>
        <div class="button-row">
          <button class="button-primary button-with-icon" id="e-take">${icon('check')}Take faster route</button>
          <button class="button-secondary" id="e-keep">Keep my route</button>
        </div>
      </div>`;
    paint();
    document.getElementById('e-take').onclick = () => {
      const r = sg.route;
      nav.suggest = null; layers.suggest.clearLayers();
      routes = [r]; chosen = 0;
      setNavRoute(r);
      drawRoutes();
      LR.ui.speak(`Route changed. ${fmtMin(r.eta)} minutes to ${dest.name}.`, true);
      renderNavSheet();
    };
    document.getElementById('e-keep').onclick = dismissSuggestion;
  }
  function dismissSuggestion() {
    if (!nav) return;
    nav.suggest = null; layers.suggest.clearLayers();
    nav.lastGeneral = Date.now();
    renderSuggestion();
  }

  /**
   * Demo: put a traffic jam on a camera ahead. It picks the camera where a jam
   * would change the best route (so the suggestion can be shown), then that
   * camera's footage switches to a real jam photo, analysed by both AIs.
   */
  async function demoJamAhead() {
    if (!nav || nav.demoBusy) return;
    nav.demoBusy = true;
    const btn = document.getElementById('e-jam');
    if (btn) btn.disabled = true;
    toast('Demo: choosing a camera on your route…');
    const cands = camerasAhead().filter((x) => x.along > 1500).slice(0, 4);
    let best = null;
    for (const { c } of cands) {
      const prev = LR.vision.results[c.id];
      LR.ai.setVision(c.id, { score: 1, count: 30, oracle: { congestion: 'severe', forecast: 'severe', forecast_probability: 95 } });   // what-if only
      try {
        const fr = await LR.routing.plan(me, dest.p, { emergency: true, around: [c.lat, c.lng] });
        const avoids = (r) => LR.geo.distToLine([c.lat, c.lng], r.line).d > CAM_NEAR;
        const thr = fr.find((r) => !avoids(r)), ar = fr.find((r) => avoids(r) && !r.blocked.length);
        const gain = thr && ar ? thr.eta - ar.eta : -Infinity;
        if (!best || gain > best.gain) best = { c, gain };
      } catch { /* try the next camera */ }
      finally { LR.ai.setVision(c.id, prev || null); }
      if (!nav) return;
    }
    let cam = best && best.c;
    if (!cam) {
      // no camera on the route ahead: move the nearest camera onto the road 2.5 km ahead
      const p = LR.geo.along(nav.route.line, nav.m + 2500).p;
      cam = LR.data.cameras.slice().sort((a, b) => LR.geo.dist(p, [a.lat, a.lng]) - LR.geo.dist(p, [b.lat, b.lng]))[0];
      cam.lat = p[0]; cam.lng = p[1];
      drawCameras();
    }
    nav.warned.delete(cam.id);
    toast(`${cam.id} now shows a traffic jam · analysing the footage…`);
    LR.vision.setFootage(cam.id, 'highway-jam');
    nav.lastTraffic = 0;
    nav.demoBusy = false;
    if (btn) btn.disabled = false;
  }

  /**
   * The vehicle keeps driving and reporting its position even when this tab is
   * in the background (browsers pause animation frames there): a small worker
   * ticks once a second and moves it on while the tab is hidden.
   */
  let ticker = null;
  function startTicker() {
    if (ticker || !window.Worker) return;
    try {
      ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1000);'], { type: 'text/javascript' })));
      ticker.onmessage = () => { if (nav && document.hidden) step(performance.now()); };
    } catch { ticker = null; }
  }

  function drive(now) {
    if (!nav) return;
    if (step(now) && nav) requestAnimationFrame(drive);
  }

  /** One step of navigation; false when the trip has ended. */
  function step(now) {
    const dt = Math.min(document.hidden ? 2 : 0.5, Math.max(0, (now - nav.last) / 1000));
    nav.last = now;
    if (!nav.gps) nav.m += 18 * 2 * dt;         // demo drive (time runs 2× faster); live GPS moves it otherwise
    const a = LR.geo.along(nav.route.line, nav.m);
    const b = LR.geo.along(nav.route.line, nav.m + 25);
    if (!nav.gps) { me = a.p; drawMe(); }
    if (!nav.userPanned && !document.hidden) map.panTo(me, { animate: false });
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
    if (Date.now() - nav.lastTraffic > 6000) {
      nav.lastTraffic = Date.now();
      if (nav.suggest && Date.now() > nav.suggest.until) dismissSuggestion();   // no answer: keep the route
      checkTraffic();
      drawTraffic();
    }
    if (nav.gps ? LR.geo.dist(me, dest.p) < 40 : a.done) { arrive(); return false; }
    return true;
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
    const blocked = LR.data.obstructions.some((o) => LR.routing.blocks(o) && LR.geo.distToLine([o.lat, o.lng], rest).d < 45);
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

  // ---------- water sensors (Wi-Fi, on flood-prone roads) ----------
  let sensors = [];
  const warnedFlood = new Set();
  async function pollSensors() {
    if (!map || document.hidden) return;
    try {
      sensors = (await (await fetch(`${LR.bus.API}/sensors`, { cache: 'no-store' })).json()).sensors || [];
    } catch { return; }
    sensors.forEach((s) => {
      // a flood is predicted on the route ahead: warn the crew before the road closes
      if (nav && s.flood_in != null && s.flood_in <= 15 && !warnedFlood.has(s.id)) {
        const rest = nav.route.line.slice(LR.geo.distToLine(me, nav.route.line).idx);
        if (LR.geo.distToLine([s.lat, s.lng], rest).d < 60) {
          warnedFlood.add(s.id);
          toast(`Flood predicted on your route at ${s.name} in about ${s.flood_in} min`);
          LR.ui.speak(`Warning. The road at ${s.name.replace(/·/g, ',')} is likely to flood in about ${s.flood_in} minutes.`, true);
        }
      }
    });
    paint();
  }
  // ---------- flood incidents (Fire and Rescue Service) ----------
  const incSeen = new Set();       // incidents already announced
  let incShown = null, incList = [];
  // street name for floods that are not at a named sensor (e.g. the phone demo flood)
  const placeCache = {};
  function placeOf(i) {
    if (!/^(Demo flooded road|Flooded road)$/.test(i.place)) return i.place;
    if (placeCache[i.id] === undefined) {
      placeCache[i.id] = null;
      fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${i.lat}&lon=${i.lng}`, { headers: { 'Accept-Language': 'en' } })
        .then((r) => r.json()).then((r) => {
          const a = r.address || {};
          const road = a.road || r.name, town = a.town || a.city || a.village || a.suburb;
          placeCache[i.id] = [road, town].filter(Boolean).join(', ') || null;
          renderIncident();
        }).catch(() => {});
    }
    return placeCache[i.id] ? `${placeCache[i.id]}${/^Demo/.test(i.place) ? ' (demo)' : ''}` : i.place;
  }
  async function pollIncidents() {
    if (!map || !session || session.kind !== 'fire' || !session.token || document.hidden) return;
    try {
      const out = await (await fetch(`${LR.bus.API}/incidents?token=${encodeURIComponent(session.token)}`, { cache: 'no-store' })).json();
      incList = (out.incidents || []).map((i) => ({ ...i, place: placeOf(i) }));
    } catch { return; }
    // new flood: alert the crew (voice + card)
    incList.filter((i) => i.status !== 'closed' && !incSeen.has(i.id)).forEach((i) => {
      incSeen.add(i.id);
      LR.ui.speak(`Flood alert. ${i.place.replace(/·/g, ',')}: ${Math.round(i.depth)} centimetres of water. Fire and Rescue, please respond.`, true);
      toast(`Flood alert · ${i.place}`);
    });
    // a flood we announced has cleared
    incList.filter((i) => i.status === 'closed' && incSeen.has(i.id) && !incSeen.has(`${i.id}:closed`)).forEach((i) => {
      incSeen.add(`${i.id}:closed`);
      LR.ui.speak(`The flood at ${i.place.replace(/·/g, ',')} has cleared.`);
      toast(`Flood cleared · ${i.place}`);
    });
    renderIncident();
  }
  function renderIncident() {
    const el = document.getElementById('e-inc');
    const open = incList.filter((i) => i.status !== 'closed');
    const i = open.find((x) => x.mine) || open.find((x) => x.status === 'open') || open[0]
      || incList.find((x) => x.status === 'closed' && x.id === incShown);
    if (!i || (nav && i.mine && dest && dest.id === i.id)) { el.hidden = true; incShown = i ? i.id : null; return; }   // driving there: the banner shows the way
    incShown = i.id;
    const ago = i.age < 60 ? 'just now' : `${Math.round(i.age / 60)} min ago`;
    const more = open.length > 1 ? `<span class="inc-card__more">+${open.length - 1} more</span>` : '';
    let state, actions;
    if (i.status === 'closed') { state = i.solved_by ? `Solved by <b>${esc(i.solved_by)}</b>: road open again, drivers informed.` : 'The water has gone: road open again, drivers informed.'; actions = `<button class="button-secondary" data-inc="hide">OK</button>`; }
    else if (i.mine) { state = '<b>You are responding.</b>'; actions = `${nav && dest && dest.id === i.id ? '' : `<button class="button-secondary" data-inc="go">${icon('navigation')}Navigate</button>`}<button class="button-primary" data-inc="solve">${icon('circle-check')}Mark as solved</button><button class="button-secondary" data-inc="release">Release</button>`; }
    else if (i.status === 'assigned') { state = `<b>${esc(i.unit)}</b> is responding.`; actions = `<button class="button-secondary" data-inc="show">${icon('map')}Show</button>`; }
    else { state = 'No fire crew responding yet.'; actions = `<button class="button-primary" data-inc="respond">${icon('siren')}Respond</button><button class="button-secondary" data-inc="show">${icon('map')}Show</button>`; }
    el.className = `inc-card ${i.status === 'closed' ? 'is-closed' : ''} ${nav ? 'with-nav' : ''}`;
    el.innerHTML = `<div class="inc-card__icon">${icon(i.status === 'closed' ? 'circle-check' : 'waves')}</div>
      <div class="inc-card__text"><div class="inc-card__title">${i.status === 'closed' ? (i.solved_by ? 'Flood solved' : 'Flood cleared') : 'Flood alert'} · ${esc(i.place)} ${more}</div>
        <div class="inc-card__sub"><span class="num">${Math.round(i.depth)} cm</span> of water · ${esc(i.source || 'water sensor')} · ${ago}</div>
        <div class="inc-card__state">${state}</div>
        <div class="inc-card__actions">${actions}</div></div>`;
    el.hidden = false;
    paint();
    el.querySelectorAll('[data-inc]').forEach((b) => b.onclick = () => incAction(b.dataset.inc, i));
  }
  async function incAction(what, i) {
    const post = (path) => fetch(`${LR.bus.API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: session.token, id: i.id }) });
    if (what === 'show') { map.setView([i.lat, i.lng], 15); return; }
    if (what === 'hide') { incShown = null; document.getElementById('e-inc').hidden = true; return; }
    if (what === 'release') { await post('incident/release').catch(() => {}); toast('Incident released'); await pollIncidents(); return; }
    if (what === 'solve') {
      const res = await post('incident/solve').catch(() => null);
      const out = res ? await res.json().catch(() => ({})) : {};
      if (!res || !res.ok) { toast(out.error || 'Could not mark it as solved'); return; }
      incSeen.add(`${i.id}:closed`);
      if (nav && dest && dest.id === i.id) stopNav(true);
      LR.ui.speak(`Flood at ${i.place.replace(/·/g, ',')} marked as solved. The road is open again and drivers are informed.`);
      toast('Flood solved · road open · drivers informed');
      incShown = i.id;
      await pollIncidents();
      return;
    }
    if (what === 'respond') {
      const res = await post('incident/respond').catch(() => null);
      const out = res ? await res.json().catch(() => ({})) : {};
      if (!res || !res.ok) { toast(out.error || 'Could not take the incident'); await pollIncidents(); return; }
      i.mine = true; i.status = 'assigned'; i.unit = session.id;
      toast(`${session.id} responding to ${i.place}`);
    }
    // respond / navigate: emergency route to the flood (a fire engine can drive through up to 45 cm)
    if (nav) stopNav(true);
    await planTo({ id: i.id, name: `Flood · ${i.place}`, area: `${Math.round(i.depth)} cm of water`, p: [i.lat, i.lng] });
    if (routes.length) startNav();
    renderIncident();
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
      + (os === 'working' ? ' Asking the traffic AI…' : os === 'failed' ? ' The traffic AI is unreachable; using the detector only.' : '');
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
        : `<span class="muted">${esc(r.label || '')}</span>${o && o.blocked ? `<br><b style="color:#EF4444">Road blocked</b> (${esc(o.obstruction)})` : ''}`;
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
