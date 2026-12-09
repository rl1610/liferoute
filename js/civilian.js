/*
 * Civilian driver interface (light mode).
 *
 * Privacy: civilians never see exact emergency-vehicle positions, routes to
 * their destinations, or any police vehicle on the map. They only get the
 * number of vehicles approaching, a rough distance and direction, and the
 * short stretch of road nearby that should be kept clear.
 */
window.LR = window.LR || {};

LR.civilian = (() => {
  const { icon, paint, fmtMin, fmtDist, esc, divIcon, toast } = LR.ui;
  const WARN_M = 2500, CRITICAL_M = 700, CORRIDOR_M = 70;
  let map, me, meMarker, destMarker, layers = {};
  let route = null, alt = null, dest = null, nav = null;
  let sound = true, voiceReady = false, lastSpoken = { count: 0, level: 0, ts: 0 };
  let startName = 'Pailles (near the M1)';
  let started = false;
  let gpsStop = null, gpsMode = false;
  const testLink = new URLSearchParams(location.search).get('test') === 'path';
  const sheet = () => document.getElementById('c-sheet');

  function open() {
    if (!map) {
      map = LR.ui.map('cmap', false);
      layers = { route: L.layerGroup().addTo(map), alt: L.layerGroup().addTo(map), zones: L.layerGroup().addTo(map), obs: L.layerGroup().addTo(map) };
      document.getElementById('c-sound').addEventListener('click', (e) => {
        sound = !sound;
        e.currentTarget.setAttribute('aria-pressed', String(sound));
        e.currentTarget.innerHTML = icon(sound ? 'volume-2' : 'volume-x');
        paint();
        LR.ui.unlockAudio();
        toast(sound ? 'Voice alerts on' : 'Voice alerts off');
      });
      LR.bus.onObstruction(drawObstructions);
      LR.bus.onChange(updateLive);
      LR.bus.onStatus(updateLive);
      setInterval(checkEmergency, 1000);
      map.on('dragstart', () => { follow = false; });
    }
    me = me || [-20.1950, 57.4935];   // default: Pailles, near the M1 into Port Louis
    // opened from the emergency view: start on the ambulance's route
    const at = new URLSearchParams(location.search).get('at');
    if (at && !started) {
      const [a, b] = at.split(',').map(Number);
      if (Number.isFinite(a) && Number.isFinite(b)) { me = [a, b]; startName = 'on the ambulance route'; }
    }
    started = true;
    drawMe(); drawObstructions();
    map.setView(me, 13);
    if (!route) showPick();
    if (!voiceReady) LR.ui.toast(testLink ? 'Tap "Start the test" to join' : 'Tap "Turn on voice alerts" to hear the alerts');
    setTimeout(() => map.invalidateSize(), 50);
  }

  function drawMe() {
    if (!meMarker) meMarker = L.marker(me, { icon: divIcon('mk--car', icon('car'), 30), zIndexOffset: 900 }).addTo(map);
    meMarker.setLatLng(me);
    paint();
  }

  function drawObstructions() {
    if (!map) return;
    layers.obs.clearLayers();
    LR.data.obstructions.forEach((o) => {
      L.marker([o.lat, o.lng], { icon: divIcon('mk--obs', icon('triangle-alert'), 28) })
        .bindPopup(`<b>Road obstructed</b><br>${esc(o.label)}`).addTo(layers.obs);
    });
    paint();
  }

  // ---------- destination ----------
  function showPick() {
    sheet().innerHTML = `
      <div class="search">
        ${voiceBlock()}
        <div class="live-line body-md" id="c-live">${liveText()}</div>
        <div class="label-sm muted">Your car is at: ${esc(startName)}${gpsMode ? ' (following your GPS)' : ' · tap the map to move it'}</div>
        <div class="chips">
          <button class="chip" id="c-gps">${icon('locate-fixed')}My GPS location</button>
          ${LR.data.starts.map((st) => `<button class="chip" data-start="${st.id}">${icon('map-pin')}${esc(st.name)}</button>`).join('')}
        </div>
        <button class="button-secondary button-with-icon" id="c-path">${icon('siren')}Test: put me in an ambulance's path</button>
        ${gpsMode ? '' : `<button class="button-secondary button-with-icon" id="c-gps2">${icon('locate-fixed')}Drive for real: follow my GPS</button>`}
        <h2 class="title-md">Where are you going?</h2>
        <label class="input-field-icon">${icon('search')}<input id="c-q" placeholder="Search a place in Mauritius" autocomplete="off"></label>
        <div class="chips">${LR.data.places.map((d) => `<button class="chip" data-dest="${d.id}">${icon('map-pin')}${esc(d.name)}</button>`).join('')}</div>
        <div class="results" id="c-results"></div>
        <p class="body-md muted">Tip: tap the map to set where you are.</p>
      </div>`;
    paint();
    sheet().querySelectorAll('[data-dest]').forEach((b) => b.addEventListener('click', () => {
      const d = LR.data.places.find((x) => x.id === b.dataset.dest);
      planTo({ name: d.name, p: [d.lat, d.lng] });
    }));
    LR.emergency.searchBox(document.getElementById('c-q'), document.getElementById('c-results'), planTo);
    map.off('click').on('click', (e) => { if (!nav) setStart([e.latlng.lat, e.latlng.lng], 'the point you tapped'); });
    wirePick();
  }

  // ---------- voice ----------
  function voiceBlock() {
    return voiceReady ? '' : `
      <button class="button-primary button-with-icon" id="c-voice">${icon('volume-2')}${testLink ? 'Start the test (voice alerts on)' : 'Turn on voice alerts'}</button>`;
  }
  function enableVoice() {
    voiceReady = true;
    sound = true;
    LR.ui.unlockAudio();
    LR.ui.speak('Voice alerts are on. LifeRoute will tell you when emergency vehicles approach.');
    const btn = document.getElementById('c-voice');
    if (btn) btn.remove();
    LR.ui.keepAwake(true);
    if (testLink && !gpsMode && !nav) setTimeout(intoPath, 300);
  }

  /** Centre the map on the car in the part of the screen above the bottom sheet. */
  function showAboveSheet(zoom) {
    map.setView(me, zoom, { animate: false });
    const h = sheet().offsetHeight || 0;
    map.panBy([0, Math.min(h / 2, map.getSize().y / 3)], { animate: false });
  }

  // ---------- live connection ----------
  function liveText() {
    const on = LR.bus.online();
    const n = LR.bus.liveCount();
    if (on === false) return `${icon('wifi-off')}<span>Live alerts offline. Check the internet connection.</span>`;
    if (on === null) return `${icon('radio-tower')}<span>Connecting to live alerts…</span>`;
    return `${icon('radio-tower')}<span><b>Live alerts on.</b> ${n ? `${n} emergency vehicle${n === 1 ? '' : 's'} on duty now.` : 'No emergency vehicle on duty right now.'}</span>`;
  }
  let liveKey = '';
  function updateLive() {
    const el = document.getElementById('c-live');
    const key = `${LR.bus.online()}:${LR.bus.liveCount()}`;
    if (!el || key === liveKey) return;
    liveKey = key;
    el.innerHTML = liveText();
    paint();
  }

  // ---------- live GPS ----------
  let follow = true;
  function useGps() {
    if (gpsStop) gpsStop();
    toast('Finding your GPS position…');
    let first = true;
    gpsStop = LR.ui.watchGps((p, heading) => {
      if (first) { first = false; gpsMode = true; follow = true; setStart(p, 'My GPS location', true); return; }
      me = p;
      drawMe();
      if (follow) map.panTo(me, { animate: false });
      if (nav && nav.gps) {
        const hit = LR.geo.distToLine(me, route.line);
        if (hit.d <= 70) nav.m = nav.cum[hit.idx] + LR.geo.dist(route.line[hit.idx], me);   // progress only while on the route
        nav.heading = heading ?? LR.geo.bearing(me, LR.geo.along(route.line, nav.m + 20).p);
        nav.off = hit.d > 70 ? (nav.off || 0) + 1 : 0;
        if (nav.off >= 3 && Date.now() - (nav.lastReplan || 0) > 15000) { nav.lastReplan = Date.now(); replanFromHere(); }
      }
    }, (msg) => { if (first) toast(msg); });
  }
  function stopGps() { if (gpsStop) gpsStop(); gpsStop = null; gpsMode = false; }

  async function replanFromHere() {
    try {
      const list = await LR.routing.plan(me, dest.p, {});
      if (!nav || !list.length) return;
      route = list[0];
      setNavRoute();
      drawRoute();
      if (voiceReady && sound) LR.ui.speak('Recalculating.');
    } catch { /* keep route */ }
  }

  function setNavRoute() {
    nav.cum = [0];
    for (let i = 1; i < route.line.length; i++) nav.cum.push(nav.cum[i - 1] + LR.geo.dist(route.line[i - 1], route.line[i]));
    nav.total = nav.cum[nav.cum.length - 1];
    nav.m = 0;
  }

  // ---------- where the car is ----------
  function setStart(p, name, fromGps) {
    if (nav) return;
    if (!fromGps) stopGps();
    me = p;
    startName = name;
    drawMe();
    showAboveSheet(15);
    if (dest) planTo(dest); else showPick();
  }

  /** Demo: place the car about 1.5 km ahead of an emergency vehicle on its route. */
  function intoPath() {
    const units = [...LR.bus.vehicles.values()].filter((v) => v.line && v.line.length > 1 && v.kind !== 'police');
    if (!units.length) { toast('Emergency units are still starting. Try again in a few seconds.'); return; }
    // real (live) emergency vehicles first, then the simulated ones
    const v = units.sort((a, b) => (b.remote ? 1 : 0) - (a.remote ? 1 : 0) || LR.geo.dist(me, a.p) - LR.geo.dist(me, b.p))[0];
    const i = LR.geo.distToLine(v.p, v.line).idx;
    let m = 0;
    for (let k = 0; k < i; k++) m += LR.geo.dist(v.line[k], v.line[k + 1]);
    if (!voiceReady) enableVoice();
    const total = LR.geo.length(v.line);
    setStart(LR.geo.along(v.line, Math.min(m + 1500, Math.max(m + 300, total - 50))).p, v.remote ? 'in the path of a live emergency vehicle' : 'in the path of a simulated emergency vehicle');
    toast(v.remote ? 'A live emergency vehicle is heading your way. The alert will come in a few seconds.' : 'A simulated emergency vehicle is heading your way. The alert will come in a few seconds.');
  }

  function wirePick() {
    document.getElementById('c-voice')?.addEventListener('click', enableVoice);
    document.getElementById('c-path').onclick = intoPath;
    document.getElementById('c-gps').onclick = useGps;
    const g2 = document.getElementById('c-gps2');
    if (g2) g2.onclick = () => { if (!voiceReady) enableVoice(); useGps(); };
    sheet().querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => {
      const st = LR.data.starts.find((x) => x.id === b.dataset.start);
      setStart([st.lat, st.lng], st.name);
    }));
  }

  async function planTo(d) {
    dest = d;
    LR.ui.unlockAudio();
    if (destMarker) destMarker.remove();
    destMarker = L.marker(d.p, { icon: divIcon('mk--dest', icon('flag'), 30) }).addTo(map);
    sheet().innerHTML = `<p class="body-md muted">Finding your route…</p>`;
    try {
      const list = await LR.routing.plan(me, d.p, {});
      route = list[0];
      alt = null;
      drawRoute();
      map.fitBounds(L.latLngBounds(route.line).pad(0.15), { paddingBottomRight: [0, 220] });
      showRoute();
    } catch (e) {
      sheet().innerHTML = `<p class="alert alert-error">${esc(e.message)}. Check the internet connection.</p>`;
    }
  }

  function drawRoute() {
    layers.route.clearLayers(); layers.alt.clearLayers();
    if (alt) L.polyline(alt.line, { color: '#22C55E', weight: 6, opacity: 0.9, dashArray: '10 8' }).addTo(layers.alt);
    if (route) L.polyline(route.line, { color: '#2563EB', weight: 6, opacity: 0.95 }).addTo(layers.route);
  }

  function showRoute() {
    sheet().innerHTML = `
      <div>
        <div class="label-sm muted">To ${esc(dest.name)}</div>
        <div class="eta"><span class="eta__big">${fmtMin(route.eta)}</span><span class="eta__unit">min</span>
          <span class="body-lg muted num">${fmtDist(route.distance)}</span></div>
      </div>
      ${LR.ui.congestionBar(route.levels)}
      ${voiceBlock()}
      <div id="c-reroute"></div>
      <button class="button-primary button-with-icon" id="c-go">${icon('navigation')}Continue to Navigation</button>
      <button class="button-secondary" id="c-change">Change destination</button>`;
    paint();
    document.getElementById('c-go').onclick = startNav;
    document.getElementById('c-voice')?.addEventListener('click', enableVoice);
    document.getElementById('c-change').onclick = () => { stopNav(); route = null; layers.route.clearLayers(); layers.alt.clearLayers(); showPick(); };
    renderReroute();
  }

  // ---------- emergency awareness ----------
  let approaching = [];       // [{ v, d, rel }]
  let corridors = [];          // EV route lines that cross my route ahead

  function checkEmergency() {
    if (!map) return;
    approaching = [];
    corridors = [];
    const ahead = route ? route.line.slice(LR.geo.distToLine(me, route.line).idx, LR.geo.distToLine(me, route.line).idx + 120) : null;
    LR.bus.vehicles.forEach((v) => {
      const d = LR.geo.dist(me, v.p);
      if (d > WARN_M || !v.line || v.line.length < 2) return;
      // is the vehicle heading my way? (my position, or my next stretch of road, lies on its route ahead of it)
      const onPath = LR.geo.distToLine(me, v.line).d < CORRIDOR_M;
      const crosses = ahead && LR.geo.overlap(ahead, v.line, CORRIDOR_M) > 0.05;
      if (!onPath && !crosses) return;
      const myIdx = LR.geo.distToLine(me, v.line).idx;
      const itsIdx = LR.geo.distToLine(v.p, v.line).idx;
      if (onPath && itsIdx > myIdx + 2) return;          // it has already passed me
      approaching.push({ v, d, rel: relative(v) });
      corridors.push(v.line);
    });
    drawZones();
    updateAlert();
    renderReroute();
  }

  function relative(v) {
    if (!nav && !route) return 'nearby';
    const myHeading = nav ? nav.heading : route ? LR.geo.bearing(route.line[0], route.line[Math.min(5, route.line.length - 1)]) : 0;
    const diff = ((LR.geo.bearing(me, v.p) - myHeading + 540) % 360) - 180;
    if (Math.abs(diff) > 135) return 'behind you';
    if (Math.abs(diff) < 45) return 'ahead';
    return diff > 0 ? 'to your right' : 'to your left';
  }

  /** Show only the nearby stretch of road to keep clear; never the vehicle itself or police. */
  function drawZones() {
    layers.zones.clearLayers();
    approaching.forEach(({ v }) => {
      if (v.kind === 'police') return;   // police movements are never drawn for civilians
      const i = LR.geo.distToLine(me, v.line).idx;
      const near = v.line.slice(Math.max(0, i - 60), i + 25);
      if (near.length > 1) L.polyline(near, { color: '#EF4444', weight: 9, opacity: 0.35 }).addTo(layers.zones);
    });
  }

  function updateAlert() {
    const box = document.getElementById('c-alert');
    if (!approaching.length) {
      if (!box.hidden) { box.hidden = true; toast('The emergency vehicles have passed'); }
      lastSpoken = { count: 0, level: 0, ts: 0 };
      return;
    }
    const n = approaching.length;
    const nearest = Math.min(...approaching.map((a) => a.d));
    const level = nearest < CRITICAL_M ? 2 : 1;
    const rel = approaching.sort((a, b) => a.d - b.d)[0].rel;
    const band = nearest < 400 ? 'Very close' : nearest < 1000 ? 'Within 1 km' : `About ${Math.round(nearest / 500) / 2} km`;
    const word = n === 1 ? 'emergency vehicle' : 'emergency vehicles';
    const advice = level === 2 ? 'Keep left, slow down and give way.' : 'Be ready to keep left and give way.';
    box.hidden = false;
    box.classList.toggle('is-warning', level === 1);
    box.classList.toggle('is-pulse', level === 2);
    document.getElementById('c-alert-title').textContent = `${n} ${word} approaching`;
    document.getElementById('c-alert-sub').textContent = `${band}${rel === 'nearby' ? '' : ` ${rel}`}. ${advice}`;
    // speak when the number or the urgency changes, and remind every 25 s
    if (!voiceReady && n !== lastSpoken.count) { toast('Turn on voice alerts to hear this warning'); lastSpoken = { count: n, level, ts: Date.now() }; }
    if (voiceReady && sound && (n !== lastSpoken.count || level > lastSpoken.level || Date.now() - lastSpoken.ts > 25000)) {
      const nWord = ['', 'One', 'Two', 'Three', 'Four', 'Five'][n] || String(n);
      const km = Math.round(nearest / 500) / 2;
      const dist = nearest < 1000 ? `about ${Math.round(nearest / 100) * 100} metres` : `about ${km} kilometre${km === 1 ? '' : 's'}`;
      LR.ui.speak(`Attention. ${nWord} ${word} approaching, ${dist} ${rel === 'nearby' ? 'away' : rel}. ${advice}`, level === 2);
      lastSpoken = { count: n, level, ts: Date.now() };
    }
  }

  // ---------- rerouting suggestion ----------
  let rerouteBusy = false, rerouteFor = '';
  async function renderReroute() {
    const box = document.getElementById('c-reroute');
    if (!box) return;
    const conflict = route && corridors.length ? Math.max(...corridors.map((c) => LR.geo.overlap(route.line, c, CORRIDOR_M))) : 0;
    if (!route || conflict < 0.03) { box.innerHTML = ''; alt = null; drawRoute(); return; }
    const key = corridors.length + ':' + route.distance;
    if (!alt && !rerouteBusy && rerouteFor !== key) {
      rerouteBusy = true; rerouteFor = key;
      try {
        const list = await LR.routing.plan(me, dest.p, { avoid: corridors });
        const best = list.find((r) => (r.conflict || 0) < conflict - 0.02);
        alt = best || null;
        drawRoute();
      } catch { /* offline */ }
      rerouteBusy = false;
    }
    box.innerHTML = alt ? `
      <div class="alert" style="border-left:4px solid #F59E0B">
        ${icon('git-branch')}
        <div style="display:grid;gap:8px;flex:1">
          <div><div class="label-lg">Your route crosses an emergency route</div>
          <div class="body-md muted">Take this alternative to keep the way clear: <b class="num">${fmtMin(alt.eta)} min</b> (${alt.eta > route.eta ? `+${fmtMin(alt.eta - route.eta)} min` : 'no extra time'}).</div></div>
          <button class="button-primary button-with-icon" id="c-accept">${icon('check')}Accept Alternative Route</button>
        </div>
      </div>` : `
      <div class="alert" style="border-left:4px solid #F59E0B">${icon('triangle-alert')}
        <p class="body-md">Your route crosses an emergency route. Keep left and give way when they pass.</p></div>`;
    paint();
    const btn = document.getElementById('c-accept');
    if (btn) btn.onclick = () => {
      route = alt; alt = null; rerouteFor = '';
      drawRoute(); showRoute();
      if (nav) { setNavRoute(); renderNavSheet(); }
      LR.ui.speak('Alternative route accepted. Thank you for keeping the way clear.');
    };
  }

  // ---------- navigation (simulated drive for the demo) ----------
  function startNav() {
    if (nav || !route) return;
    LR.ui.unlockAudio();
    nav = { m: 0, last: performance.now(), heading: 0, lastSheet: 0, gps: gpsMode };
    setNavRoute();
    follow = true;
    LR.ui.keepAwake(true);
    document.getElementById('s-civilian').classList.add('navigating');
    document.getElementById('c-banner').hidden = false;
    map.setView(me, 16);
    renderNavSheet();
    if (voiceReady && sound) LR.ui.speak(`Navigation started. ${fmtMin(route.eta)} minutes to ${dest.name}.`);
    requestAnimationFrame(drive);
  }

  /** The bottom sheet while driving: time left, distance, arrival, End. */
  function renderNavSheet() {
    const remaining = Math.max(0, nav.total - nav.m);
    const etaS = route.eta * (remaining / nav.total);
    const arrive = new Date(Date.now() + etaS * 1000);
    sheet().innerHTML = `
      <div>
        <div class="label-sm muted">To ${esc(dest.name)}</div>
        <div class="eta"><span class="eta__big" id="c-eta">${fmtMin(etaS)}</span><span class="eta__unit">min</span>
          <span class="body-lg muted num" id="c-left">${fmtDist(remaining)} · arrive ${arrive.toTimeString().slice(0, 5)}</span></div>
      </div>
      ${voiceBlock()}
      <div id="c-reroute"></div>
      <button class="button-secondary button-with-icon" id="c-end">${icon('square')}End navigation</button>`;
    paint();
    document.getElementById('c-voice')?.addEventListener('click', enableVoice);
    document.getElementById('c-end').onclick = () => { stopNav(); showRoute(); };
    renderReroute();
  }

  function updateNavSheet() {
    const remaining = Math.max(0, nav.total - nav.m);
    const etaS = route.eta * (remaining / nav.total);
    const e = document.getElementById('c-eta');
    const l = document.getElementById('c-left');
    if (e) e.textContent = fmtMin(etaS);
    if (l) l.textContent = `${fmtDist(remaining)} · arrive ${new Date(Date.now() + etaS * 1000).toTimeString().slice(0, 5)}`;
  }

  /** Turn-by-turn banner: the next manoeuvre and how far away it is. */
  function updateBanner() {
    const steps = route.steps || [];
    if (!steps.length) return;
    let acc = 0, next = steps[steps.length - 1], distTo = 0;
    for (let k = 0; k < steps.length; k++) {
      acc += steps[k].distance;
      if (acc > nav.m + 5) { next = steps[Math.min(k + 1, steps.length - 1)]; distTo = acc - nav.m; break; }
    }
    document.getElementById('c-turn').textContent = LR.ui.stepText(next);
    document.getElementById('c-turn-dist').textContent = `in ${fmtDist(distTo)}`;
    const ic = document.getElementById('c-turn-icon');
    const want = LR.ui.stepIcon(next);
    if (ic && ic.getAttribute('data-lucide') !== want) {
      ic.outerHTML = `<i data-lucide="${want}" id="c-turn-icon"></i>`;
      paint();
    }
  }

  function drive(now) {
    if (!nav) return;
    const dt = Math.min(0.5, (now - nav.last) / 1000);
    nav.last = now;
    // slow down when an emergency vehicle is very close (giving way)
    const close = approaching.some((a) => a.d < CRITICAL_M);
    if (!nav.gps) {
      nav.m += (close ? 4 : 13) * 2 * dt;
      const a0 = LR.geo.along(route.line, nav.m);
      const b0 = LR.geo.along(route.line, nav.m + 20);
      me = a0.p;
      nav.heading = LR.geo.bearing(a0.p, b0.p);
      drawMe();
      if (follow) map.panTo(me, { animate: false });
    }
    const a = LR.geo.along(route.line, nav.m);
    updateBanner();
    if (now - nav.lastSheet > 1000) { nav.lastSheet = now; updateNavSheet(); }
    if (nav.gps ? LR.geo.dist(me, dest.p) < 40 : a.done) {
      toast(`Arrived at ${dest.name}`);
      if (voiceReady && sound) LR.ui.speak(`You have arrived at ${dest.name}.`);
      stopNav();
      showRoute();
      return;
    }
    requestAnimationFrame(drive);
  }

  function stopNav() {
    nav = null;
    document.getElementById('s-civilian')?.classList.remove('navigating');
    const bn = document.getElementById('c-banner');
    if (bn) bn.hidden = true;
  }

  /** Demo helper: place the car (also done by tapping the map). */
  function setPosition(p) { setStart(p, 'the chosen point'); }

  return { open, setPosition };
})();
