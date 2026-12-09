/* Emergency services interface (dark mode). */
window.LR = window.LR || {};

LR.emergency = (() => {
  const { icon, paint, fmtMin, fmtDist, esc, divIcon, kindIcon, toast } = LR.ui;
  let map, me, meMarker, destMarker, session, startName = 'Port Louis';
  let layers = {};
  let routes = [], chosen = 0, dest = null;
  let nav = null;                       // { route, m, total, startTs }
  let showUnits = true;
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
      LR.ai.onUpdate(() => { drawCameras(); if (!document.getElementById('cam-panel').hidden) renderCameras(); });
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

  /** Use real GPS when the device is in Mauritius. */
  function locate() {
    if (!navigator.geolocation) { toast('GPS is not available on this device'); return; }
    navigator.geolocation.getCurrentPosition((pos) => {
      const p = [pos.coords.latitude, pos.coords.longitude];
      if (p[0] < -19.9 && p[0] > -20.6 && p[1] > 57.25 && p[1] < 57.85) setStart(p, 'My GPS location');
      else toast('Your GPS position is outside Mauritius. Pick a starting point or tap the map.');
    }, () => toast('Location permission was not given. Pick a starting point or tap the map.'), { enableHighAccuracy: true, timeout: 8000 });
  }

  /** Move the vehicle's starting point (before navigation). */
  function setStart(p, name) {
    if (nav) return;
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
      LR.auth.signOut();
      LR.bus.remove(session.id);
      LR.app.go('start');
    });
    const range = document.getElementById('hour-range');
    range.value = String(Math.round(LR.ai.hourNow() * 2) / 2);
    range.addEventListener('input', () => {
      LR.ai.setHour(Number(range.value));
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
        .bindPopup(`<b>${esc(c.name)}</b><br>${lv.label} · <span class="num">${Math.round(s.speed)} km/h</span><br>Congestion in 30 min: <b class="num">${Math.round(s.prob * 100)}%</b>`)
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
        .bindPopup(`<b class="mono">${esc(v.id)}</b> · ${esc(v.service)}<br>To ${esc(v.dest || '—')}<br>ETA <b class="num">${fmtMin(v.eta || 0)} min</b>`)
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
    nav = { route: r, m: 0, total: LR.geo.length(r.line), last: performance.now(), stepIdx: 0, lastCheck: Date.now() };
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
        <span class="badge badge--good">${icon('users')}Nearby drivers alerted</span>
      </div>
      <button class="button-secondary button-with-icon" id="e-gmaps">${icon('map')}Test driver alert in Google Maps</button>
      <div class="button-row">
        <button class="button-secondary button-with-icon" id="e-report2">${icon('triangle-alert')}Report obstruction</button>
        <button class="button-primary button-danger button-with-icon" id="e-end" style="background:#EF4444;color:#fff">${icon('square')}End</button>
      </div>`;
    paint();
    document.getElementById('e-end').onclick = () => stopNav();
    document.getElementById('e-gmaps').onclick = () => {
      // open Google Maps about 1.2 km ahead on this route, where drivers should get the alert
      const p = LR.geo.along(nav.route.line, nav.m + 1200).p;
      window.open(`https://www.google.com/maps/@${p[0].toFixed(5)},${p[1].toFixed(5)},17z`, '_blank');
    };
    document.getElementById('e-report2').onclick = () => reportObstruction(L.latLng(me));
  }

  function drive(now) {
    if (!nav) return;
    const dt = Math.min(0.5, (now - nav.last) / 1000);
    nav.last = now;
    nav.m += 18 * 2 * dt;                       // demo speed (time runs 2× faster)
    const a = LR.geo.along(nav.route.line, nav.m);
    const b = LR.geo.along(nav.route.line, nav.m + 25);
    me = a.p;
    drawMe();
    map.panTo(me, { animate: false });
    updateBanner();
    updateSignals();
    if (Math.round(nav.m) % 60 < 2) renderNavSheetLite();
    if (Date.now() - nav.lastCheck > 4000) {
      nav.lastCheck = Date.now();
      LR.bus.publish({
        id: session.id, kind: session.kind, service: session.service, p: me, heading: LR.geo.bearing(a.p, b.p),
        line: nav.route.line.slice(Math.max(0, a.idx)), dest: dest.name, eta: nav.route.eta * (1 - nav.m / nav.total),
      });
    }
    if (a.done) { arrive(); return; }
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
      nav.route = routes[0]; nav.m = 0; nav.total = LR.geo.length(routes[0].line);
      LR.ui.speak('Obstruction ahead. Route recalculated.', true);
      toast(newObstruction ? 'New obstruction reported · route recalculated' : 'Route recalculated');
    } catch { /* keep current route */ }
  }

  function stopNav(silent) {
    if (!nav) return;
    nav = null;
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
  function renderCameras() {
    const h = LR.ai.hourNow();
    document.getElementById('cam-hour').textContent = `Time: ${String(Math.floor(h)).padStart(2, '0')}:${h % 1 ? '30' : '00'}.`;
    document.getElementById('cam-list').innerHTML = LR.data.cameras.map((c) => {
      const s = LR.ai.camera(c.id);
      const lv = LR.ai.LEVELS[s.level];
      const pc = Math.round(s.prob * 100);
      const pcol = pc > 70 ? '#EF4444' : pc > 40 ? '#F59E0B' : '#22C55E';
      return `<div class="cam">
        <div><div class="label-lg">${esc(c.name)}</div>
          <div class="cam__meta body-md muted"><span class="mono">${c.id}</span><span class="num">${s.count} veh/min</span><span class="num">${Math.round(s.speed)} km/h</span>${s.obstruction ? '<span style="color:#EF4444">Obstruction detected</span>' : ''}</div></div>
        <div style="text-align:right"><span class="badge" style="color:${lv.colour}">${lv.label}</span><div class="body-md muted num">${pc}% in 30 min</div></div>
        <div class="prob" title="Probability of congestion in 30 minutes"><span style="width:${pc}%;background:${pcol}"></span></div>
      </div>`;
    }).join('');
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
