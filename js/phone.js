/*
 * LifeRoute phone alerts (Android, Chrome): free web push, no app.
 *
 * 1. Turn on alerts: the browser subscribes to push (Google's free push
 *    service) and the LifeRoute server stores the subscription.
 * 2. The driver sets LifeRoute's notification sound to our voice message.
 * 3. The driver saves their usual trips (route from OpenStreetMap / OSRM).
 * 4. Optional "I'm driving now": while the page is open it sends the real
 *    position and reads every update aloud.
 * The server checks every 10 s whether a live emergency vehicle will meet the
 * driver and sends the push; the service worker (sw.js) shows it.
 */
(() => {
  const API = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute';
  const VAPID = 'BE0UAgQpyF6617Zn1umi-pqL90nJ8xIm-Vd9oe7ATKEiz8oMd--UpmKQQAEhaqat_COWbpJMmDYAIXtIXUtM76k';
  const KEY = 'lr-phone';
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const $ = (id) => document.getElementById(id);
  const paint = () => window.lucide && lucide.createIcons();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let me = JSON.parse(localStorage.getItem(KEY) || 'null');   // { id, secret }

  function toast(text) {
    const el = $('toast'); el.textContent = text; el.classList.add('is-on');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('is-on'), 3500);
  }

  async function api(path, body) {
    const res = await fetch(`${API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || `Error ${res.status}`), { status: res.status });
    return out;
  }
  const auth = () => ({ id: me.id, secret: me.secret });

  // ---------------------------------------------------------------- voice
  function speak(text) {
    if (!('speechSynthesis' in window)) return false;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-GB'; u.rate = 1;
    const v = speechSynthesis.getVoices().find((x) => /en-GB/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
    return true;
  }
  const clip = new Audio('audio/liferoute-alert.wav');
  $('play-voice').onclick = () => { clip.currentTime = 0; clip.play().catch(() => {}); };

  // ---------------------------------------------------------------- step 1: alerts on/off
  const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  function b64ToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function turnOn() {
    const btn = $('s1-on'); if (btn) btn.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { renderStep1('Notifications are blocked. Tap the lock next to the address, then Permissions → Notifications → Allow.'); return; }
      const reg = await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID) });
      me = await api('phone/subscribe', { endpoint: sub.endpoint });
      localStorage.setItem(KEY, JSON.stringify(me));
      toast('Alerts are on');
      render();
    } catch (e) {
      renderStep1(`Could not turn alerts on: ${e.message}`);
    }
  }

  async function turnOff() {
    try { await api('phone/unsubscribe', auth()); } catch { /* already gone */ }
    try { const reg = await navigator.serviceWorker.getRegistration(); const sub = await reg?.pushManager.getSubscription(); await sub?.unsubscribe(); } catch { /* ignore */ }
    me = null; localStorage.removeItem(KEY);
    stopDriving();
    toast('Alerts are off');
    render();
  }

  function renderStep1(problem) {
    const box = $('s1-body');
    if (!pushOk) {
      box.innerHTML = '<p class="body-md ph__warn">This browser cannot receive alerts. On Android, open this page in Google Chrome.</p>';
      return;
    }
    if (me && !problem) {
      box.innerHTML = `<div class="ph__ok"><i data-lucide="circle-check"></i>Alerts are on for this phone</div>
        <button class="button-secondary" id="s1-off">Turn alerts off</button>`;
      paint();
      $('s1-off').onclick = turnOff;
      return;
    }
    box.innerHTML = `${problem ? `<p class="body-md ph__warn">${esc(problem)}</p>` : '<p class="body-md">Allow notifications from LifeRoute. You can turn them off at any time.</p>'}
      <button class="button-primary button-with-icon" id="s1-on"><i data-lucide="bell"></i>Turn on emergency alerts</button>`;
    paint();
    $('s1-on').onclick = turnOn;
  }

  // ---------------------------------------------------------------- step 2: test alert
  $('test-btn').onclick = async () => {
    $('test-msg').textContent = 'Sending…';
    try {
      await api('phone/test', auth());
      $('test-msg').textContent = 'Sent. It arrives in a few seconds. Lock your phone to hear it as a real alert would sound.';
    } catch (e) { $('test-msg').textContent = e.message; if (e.status === 401) turnOff(); }
  };

  // ---------------------------------------------------------------- step 3: trips
  let trips = [];
  async function loadTrips() {
    if (!me) { trips = []; renderTrips(); return; }
    try { trips = (await api('phone/trips', auth())).trips || []; } catch (e) { if (e.status === 401) { turnOff(); return; } }
    renderTrips();
  }
  function daysText(d) {
    if (d === '1111100') return 'Weekdays';
    if (d === '1111111') return 'Every day';
    if (d === '0000011') return 'Weekends';
    return DAYS.filter((_, i) => d[i] === '1').join(', ');
  }
  function renderTrips() {
    const box = $('trips');
    if (!me) { box.innerHTML = '<p class="body-md muted">Turn alerts on first.</p>'; return; }
    if (!trips.length) { box.innerHTML = '<p class="body-md muted">No trips yet. Add the trips you usually drive.</p>'; return; }
    box.innerHTML = trips.map((t) => `
      <div class="trip">
        <div class="label-lg">${esc(t.name)}</div>
        <button class="button-icon" data-del="${esc(t.id)}" aria-label="Delete trip ${esc(t.name)}"><i data-lucide="trash-2"></i></button>
        <div class="trip__meta body-md muted"><span class="num">${esc(t.depart)}</span> · ${esc(daysText(t.days))} · <span class="num">${Math.round(t.duration / 60)} min, ${(t.length / 1000).toFixed(1)} km</span></div>
      </div>`).join('');
    paint();
    box.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      try { await api('phone/untrip', { ...auth(), trip: b.dataset.del }); toast('Trip deleted'); loadTrips(); } catch (e) { toast(e.message); }
    });
  }

  // place search (OpenStreetMap Nominatim, Mauritius only)
  const picked = { from: null, to: null };
  function search(input, out, key) {
    let t = null;
    input.addEventListener('input', () => {
      picked[key] = null; updateRoute();
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 3) { out.innerHTML = ''; return; }
      t = setTimeout(async () => {
        try {
          const list = await (await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=mu&limit=5&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'en' } })).json();
          out.innerHTML = list.map((r, i) => `<button type="button" class="result" data-i="${i}"><i data-lucide="map-pin"></i><span class="body-md">${esc(r.display_name.split(',').slice(0, 3).join(','))}</span></button>`).join('') || '<p class="body-md muted">No places found</p>';
          paint();
          out.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => {
            const r = list[Number(b.dataset.i)];
            picked[key] = { name: r.display_name.split(',')[0], p: [Number(r.lat), Number(r.lon)] };
            input.value = picked[key].name; out.innerHTML = '';
            updateRoute();
          });
        } catch { out.innerHTML = '<p class="body-md muted">Search is unavailable right now.</p>'; }
      }, 450);
    });
  }
  search($('t-from'), $('r-from'), 'from');
  search($('t-to'), $('r-to'), 'to');
  $('t-here').onclick = () => {
    if (!navigator.geolocation) { toast('Location is not available'); return; }
    navigator.geolocation.getCurrentPosition((pos) => {
      picked.from = { name: 'My location', p: [pos.coords.latitude, pos.coords.longitude] };
      $('t-from').value = 'My location'; $('r-from').innerHTML = '';
      updateRoute();
    }, () => toast('Location was not allowed. Search for the place instead.'), { enableHighAccuracy: true, timeout: 10000 });
  };
  // days chips
  let days = '1111100';
  function renderDays() {
    $('t-days').innerHTML = DAYS.map((d, i) => `<button type="button" class="chip" data-d="${i}" aria-pressed="${days[i] === '1'}">${d}</button>`).join('');
    $('t-days').querySelectorAll('[data-d]').forEach((b) => b.onclick = () => {
      const i = Number(b.dataset.d);
      days = days.slice(0, i) + (days[i] === '1' ? '0' : '1') + days.slice(i + 1);
      renderDays();
    });
  }
  renderDays();

  let route = null;
  async function updateRoute() {
    route = null;
    $('t-route').textContent = '';
    if (!picked.from || !picked.to) return;
    $('t-route').textContent = 'Finding the route…';
    try {
      const [a, b] = [picked.from.p, picked.to.p];
      const d = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`)).json();
      if (d.code !== 'Ok') throw new Error('no route');
      const full = d.routes[0].geometry.coordinates.map(([x, y]) => [y, x]);
      const step = Math.max(1, Math.ceil(full.length / 300));
      const line = full.filter((_, i) => i % step === 0);
      if (line[line.length - 1] !== full[full.length - 1]) line.push(full[full.length - 1]);
      // typical traffic: free-flow time + 25 %
      route = { line, duration: Math.round(d.routes[0].duration * 1.25), distance: d.routes[0].distance };
      $('t-route').textContent = `${(route.distance / 1000).toFixed(1)} km, about ${Math.round(route.duration / 60)} min in usual traffic.`;
    } catch { $('t-route').textContent = 'Could not find a route between these places.'; }
  }

  $('add-trip').onclick = () => { $('trip-form').hidden = false; $('add-trip').hidden = true; $('t-from').focus(); };
  $('t-cancel').onclick = () => { $('trip-form').hidden = true; $('add-trip').hidden = false; };
  $('trip-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!route) { toast('Choose where you start and where you go'); return; }
    if (days === '0000000') { toast('Choose at least one day'); return; }
    $('t-save').disabled = true;
    try {
      await api('phone/trip', { ...auth(), name: `${picked.from.name} → ${picked.to.name}`, days, depart: $('t-time').value, duration: route.duration, line: route.line });
      toast('Trip saved');
      $('trip-form').reset(); $('t-time').value = '07:30'; picked.from = picked.to = null; route = null; $('t-route').textContent = '';
      $('trip-form').hidden = true; $('add-trip').hidden = false;
      loadTrips();
    } catch (err) { toast(err.message); }
    $('t-save').disabled = false;
  };

  // ---------------------------------------------------------------- step 4: driving now
  let watch = null, posTimer = null, inboxTimer = null, wake = null, lastFix = null, lastSaid = '';
  async function startDriving() {
    if (!navigator.geolocation) { toast('Location is not available'); return; }
    speak('LifeRoute is on. I will tell you when an emergency vehicle is coming your way.');   // also unlocks speech
    watch = navigator.geolocation.watchPosition((p) => { lastFix = [p.coords.latitude, p.coords.longitude]; },
      () => { $('drive-msg').textContent = 'Location was not allowed. Alerts use your saved trips instead.'; }, { enableHighAccuracy: true, maximumAge: 3000 });
    const sendPos = async () => { if (lastFix) { try { await api('phone/pos', { ...auth(), p: lastFix }); } catch { /* retry next time */ } } };
    posTimer = setInterval(sendPos, 10000); setTimeout(sendPos, 3000);
    inboxTimer = setInterval(checkInbox, 4000);
    try { wake = await navigator.wakeLock?.request('screen'); } catch { /* screen may turn off */ }
    $('drive-btn').innerHTML = '<i data-lucide="square"></i>Stop'; paint();
    $('drive-msg').textContent = 'Live: keep this page open. Your screen stays on.';
  }
  function stopDriving() {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    clearInterval(posTimer); clearInterval(inboxTimer); watch = null;
    try { wake?.release(); } catch { /* ignore */ }
    wake = null;
    $('drive-btn').innerHTML = '<i data-lucide="navigation"></i>I\'m driving now'; paint();
    $('drive-msg').textContent = '';
  }
  $('drive-btn').onclick = () => (watch !== null ? stopDriving() : startDriving());
  async function checkInbox() {
    try {
      const n = await api('phone/inbox', auth());
      const key = n.title ? `${n.title}|${n.body}` : '';
      if (key && key !== lastSaid && (n.age ?? 999) < 60) {
        lastSaid = key;
        $('drive-msg').textContent = `${n.title}. ${n.body}`;
        speak(`${n.title.replace(' · in ', ' in ')}. ${n.body}`);
      }
    } catch { /* keep trying */ }
  }

  // ---------------------------------------------------------------- live alert view (opened from a notification)
  let amap = null, evLayer = null, mineLayer = null, alertTimer = null, note = null;
  async function openAlert() {
    $('v-setup').hidden = true; $('v-alert').hidden = false;
    if (!amap) {
      amap = L.map('amap', { zoomControl: false, attributionControl: true }).setView([-20.25, 57.55], 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(amap);
      mineLayer = L.layerGroup().addTo(amap); evLayer = L.layerGroup().addTo(amap);
    }
    setTimeout(() => amap.invalidateSize(), 50);
    mineLayer.clearLayers();
    trips.forEach((t) => L.polyline(t.line, { color: '#2563EB', weight: 5, opacity: 0.85 }).addTo(mineLayer));
    await refreshAlert(true);
    clearInterval(alertTimer);
    alertTimer = setInterval(() => refreshAlert(false), 2500);
  }
  async function refreshAlert(first) {
    try {
      if (me) {
        const n = await api('phone/inbox', auth());
        if (n.title) note = n;
      }
    } catch { /* keep last */ }
    const box = $('a-box');
    if (!note) { $('a-title').textContent = 'No alert right now'; $('a-body').textContent = 'You will be warned when an emergency vehicle is going to reach you.'; }
    else {
      $('a-title').textContent = note.title; $('a-body').textContent = note.body;
      box.classList.toggle('is-passed', note.kind === 'passed');
      box.classList.toggle('is-warning', note.kind !== 'passed' && !/very close/i.test(note.title));
    }
    // the emergency vehicle(s) near the alert, moving live
    try {
      const live = await (await fetch(`${API}/live`, { cache: 'no-store' })).json();
      evLayer.clearLayers();
      const ref = note && note.lat ? [note.lat, note.lng] : null;
      const near = (live.vehicles || []).filter((v) => v.kind !== 'police' && (!ref || Math.hypot(v.p[0] - ref[0], (v.p[1] - ref[1]) * 0.94) < 0.15));
      near.forEach((v) => {
        if (v.ahead) L.polyline(v.ahead, { color: '#EF4444', weight: 4, opacity: 0.9, dashArray: '8 8' }).addTo(evLayer);
        L.marker(v.p, { icon: L.divIcon({ className: '', html: `<div class="mk-ev"><i data-lucide="${v.kind === 'fire' ? 'flame' : 'ambulance'}"></i></div>`, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(evLayer);
      });
      if (lastFix) L.marker(lastFix, { icon: L.divIcon({ className: '', html: '<div class="mk-me"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) }).addTo(evLayer);
      paint();
      if (first) {
        const pts = [...near.map((v) => v.p), ...(lastFix ? [lastFix] : []), ...trips.flatMap((t) => t.line)];
        amap.invalidateSize();
        if (pts.length) amap.fitBounds(L.latLngBounds(pts).pad(0.15), { paddingTopLeft: [0, 110], paddingBottomRight: [0, 150], maxZoom: 15 });
      }
    } catch { /* offline */ }
    if (first && note) {
      // opened by tapping the notification: read it aloud (if the browser allows it without a tap)
      const said = speak(`${note.title.replace(' · in ', ' in ')}. ${note.body}`);
      if (!said) toast('Tap "Read it aloud" to hear the alert');
    }
  }
  $('a-speak').onclick = () => { if (note) speak(`${note.title.replace(' · in ', ' in ')}. ${note.body}`); };
  $('a-back').onclick = () => { clearInterval(alertTimer); history.replaceState(null, '', 'phone.html'); $('v-alert').hidden = true; $('v-setup').hidden = false; };

  // ---------------------------------------------------------------- start
  function render() {
    renderStep1();
    const on = !!me;
    ['test-btn', 'add-trip', 'drive-btn'].forEach((id) => { $(id).disabled = !on; });
    loadTrips();
  }
  render();
  if (pushOk && me) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (location.hash === '#alert') loadTrips().then(openAlert);
  window.addEventListener('hashchange', () => { if (location.hash === '#alert') loadTrips().then(openAlert); });
})();
