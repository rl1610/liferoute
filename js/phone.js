/*
 * LifeRoute phone alerts (Android, Chrome): free web push, no app.
 *
 * 1. Turn on alerts: the browser subscribes to push (Google's free push
 *    service) and the LifeRoute server stores the subscription. Alerts then
 *    arrive even when Chrome is closed (ring + vibrate + message).
 * 2. Voice alerts: while driving, the page keeps a near-silent audio loop
 *    playing (so Android keeps it running with the screen locked or Google
 *    Maps in front) and speaks every alert with recorded voice clips.
 * 3. Usual trips (route from OpenStreetMap / OSRM) for when voice is off.
 * 4. Demo: the server sends a demo ambulance along real roads to this phone.
 * The server checks every 10 s whether a live emergency vehicle will meet the
 * driver and sends the push; the service worker (sw.js) shows it and hands it
 * to this page when voice alerts are on.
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
  // Recorded clips (Hazel, en-GB, 16 kHz WAV) joined into one sentence per alert.
  const MS = [1, 2, 3, 5, 10, 15, 20, 30];
  const clipCache = {};
  function pcmOf(buf) {
    const dv = new DataView(buf);
    for (let o = 12; o + 8 <= buf.byteLength;) {
      const id = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
      const size = dv.getUint32(o + 4, true);
      if (id === 'data') return new Uint8Array(buf, o + 8, Math.min(size, buf.byteLength - o - 8));
      o += 8 + size + (size & 1);
    }
    return new Uint8Array(0);
  }
  const loadClip = (name) => (clipCache[name] ||= fetch(`audio/voice/${name}.wav`).then((r) => {
    if (!r.ok) throw new Error('clip');
    return r.arrayBuffer();
  }).then(pcmOf).catch((e) => { delete clipCache[name]; throw e; }));
  async function sentence(names) {
    const parts = await Promise.all(names.map(loadClip));
    const gap = new Uint8Array(Math.round(16000 * 0.15) * 2);
    const chunks = [];
    parts.forEach((p, i) => { if (i) chunks.push(gap); chunks.push(p); });
    const len = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(44 + len);
    const dv = new DataView(out.buffer);
    const str = (o, t) => [...t].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF'); dv.setUint32(4, 36 + len, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, len, true);
    let o = 44;
    chunks.forEach((c) => { out.set(c, o); o += c.length; });
    return { url: URL.createObjectURL(new Blob([out], { type: 'audio/wav' })), secs: len / 32000 };
  }
  /** The clips that say this alert. */
  function clipsFor(n) {
    if (n.kind === 'test') return ['test'];
    const kind = /^fire/i.test(n.title) ? 'k-fire' : 'k-ambulance';
    if (n.kind === 'passed') return [kind, 'passed'];
    if (/very close/i.test(n.title) || (n.eta ?? 99) < 45) return ['attention', kind, 'in-0'];
    const ms = MS.find((m) => (n.eta ?? 1800) <= m * 60) || 30;
    return ['attention', kind, `in-${ms}`, /heavy/i.test(n.body) ? 'adv-heavy' : 'adv'];
  }
  const textFor = (n) => `${n.title.replace(' · in ', ' in ').replace(' · ', '. ')}. ${n.body}`;
  function speakTts(text) {   // fallback: the phone's own text-to-speech
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-GB';
    speechSynthesis.speak(u);
  }

  // One audio element: in voice mode it loops a near-silent sound, which keeps
  // the page running in the background; alerts are played through it.
  let player = null, voiceOn = false, queue = Promise.resolve();
  function keepAlive() {
    if (!player || !voiceOn) return;
    player.loop = true; player.src = 'audio/voice/keepalive.wav';
    player.play().catch(() => {});
  }
  function say(names, fallbackText) {
    queue = queue.then(async () => {
      let s;
      try { s = await sentence(names); } catch { if (fallbackText) speakTts(fallbackText); return; }
      const el = voiceOn && player ? player : new Audio();
      await new Promise((resolve) => {
        const t = setTimeout(resolve, (s.secs + 4) * 1000);
        const done = () => { clearTimeout(t); resolve(); };
        el.loop = false; el.src = s.url;
        el.onended = done; el.onerror = done;
        el.play().catch(() => { if (fallbackText) speakTts(fallbackText); done(); });
      });
      el.onended = null; el.onerror = null;
      URL.revokeObjectURL(s.url);
      if (el === player) keepAlive();
    });
    return queue;
  }
  const soundOn = () => !!(voiceOn && player && !player.paused);
  // if Android stopped the background sound, restart it as soon as the page is in front again
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && voiceOn && player && player.paused) keepAlive();
  });
  let lastSaid = '';
  /** Says an alert once (it can arrive from the service worker and from polling). */
  function announce(n) {
    if (!n || !n.title) return;
    const key = n.at || `${n.title}|${n.body}`;
    if (key === lastSaid) return;
    lastSaid = key;
    $('drive-msg').textContent = `${n.title}. ${n.body}`;
    say(clipsFor(n), textFor(n));
    // LifeRoute on screen: show the emergency vehicle approaching on the map straight away
    if (!document.hidden && n.kind !== 'test' && $('v-alert').hidden) { history.replaceState(null, '', 'phone.html#alert'); openAlert(); }
  }
  $('play-voice').onclick = () => say(['attention', 'k-ambulance', 'in-3', 'adv']);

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
      $('test-msg').textContent = voiceOn ? 'Sent. You will hear it in a few seconds, also with the screen locked.' : 'Sent. It arrives in a few seconds. Start voice alerts to hear it spoken.';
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

  // ---------------------------------------------------------------- step 2: voice alerts (driving)
  let watch = null, posTimer = null, inboxTimer = null, lastFix = null, lastFixAt = 0;

  function gotFix(p) { lastFix = [p.coords.latitude, p.coords.longitude]; lastFixAt = Date.now(); }
  function setDriveBtn() {
    $('drive-btn').innerHTML = voiceOn ? '<i data-lucide="square"></i>Stop voice alerts' : '<i data-lucide="volume-2"></i>Start voice alerts';
    paint();
  }
  /** Opens the Google Maps app (the driver chooses their trip there) without closing this page: it must keep running to speak. */
  function openMaps() {
    const https = 'https://www.google.com/maps/dir/?api=1&travelmode=driving';
    if (/Android/i.test(navigator.userAgent)) {
      location.href = `intent://www.google.com/maps/dir/?api=1&travelmode=driving#Intent;scheme=https;package=com.google.android.apps.maps;S.browser_fallback_url=${encodeURIComponent(https)};end`;
    } else window.open(https, '_blank', 'noopener');
  }
  $('go-maps').onclick = openMaps;
  function mediaSession(on) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = on ? new MediaMetadata({
      title: 'LifeRoute voice alerts are on',
      artist: 'Listening for emergency vehicles',
      artwork: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    }) : null;
    for (const a of ['pause', 'stop']) {
      try { navigator.mediaSession.setActionHandler(a, on ? () => stopDriving() : null); } catch { /* not supported */ }
    }
  }
  function startDriving(opts = {}) {
    // everything that plays sound starts here, inside the tap (Chrome allows it then)
    voiceOn = true;
    player = player || new Audio();
    keepAlive();
    mediaSession(true);
    ['attention', 'k-ambulance', 'k-fire', 'in-0', 'adv', 'passed', 'test'].forEach((c) => loadClip(c).catch(() => {}));
    if (!opts.noMaps) {
      // Chrome cannot START a sound once the page is in the background, only keep one
      // going: open Google Maps once the background sound is really playing (and still
      // within the tap's few seconds, so Android lets the page open the Maps app)
      let opened = false;
      const go = () => { if (opened) return; opened = true; openMaps(); say(['on']); };
      player.addEventListener('playing', go, { once: true });
      setTimeout(go, 1500);
    } else say(['on']);
    if (navigator.geolocation) {
      // note: Chrome sends no new positions while this page is in the background;
      // on a saved trip the server then moves the driver along it at its usual speed
      watch = navigator.geolocation.watchPosition(gotFix,
        () => { $('drive-msg').textContent = 'Location was not allowed. Alerts use your saved trips instead.'; }, { enableHighAccuracy: true, maximumAge: 3000 });
    }
    const sendPos = async () => {
      if (!lastFix) return;
      try { await api('phone/pos', { ...auth(), p: lastFix, age: Math.round((Date.now() - lastFixAt) / 1000) }); } catch { /* retry next time */ }
    };
    posTimer = setInterval(sendPos, 10000); setTimeout(sendPos, 3000);
    inboxTimer = setInterval(checkInbox, 4000);
    setDriveBtn();
    $('go-maps').hidden = !!opts.noMaps;
    $('drive-msg').innerHTML = '<span class="ph__live">Voice alerts are on</span>You can lock the screen or use Google Maps. Keep the volume up.';
  }
  function stopDriving() {
    voiceOn = false;
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    clearInterval(posTimer); clearInterval(inboxTimer); watch = null;
    if (player) { player.pause(); player.removeAttribute('src'); }
    mediaSession(false);
    if (me) api('phone/endnow', auth()).catch(() => {});
    setDriveBtn();
    $('go-maps').hidden = true;
    $('drive-msg').textContent = '';
  }
  $('drive-btn').onclick = () => (voiceOn ? stopDriving() : startDriving());
  async function checkInbox() {
    try {
      const n = await api('phone/inbox', auth());
      if (n.title && (n.age ?? 999) < 90) announce(n);
    } catch { /* keep trying */ }
  }
  // a push arrived: the service worker hands the alert to this page
  if (pushOk) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'lr-alert') return;
      // "I'm speaking it" only if sound is really playing; otherwise the notification must ring
      if (e.ports && e.ports[0]) e.ports[0].postMessage({ voice: soundOn() });
      if (voiceOn) announce(e.data.note);
    });
  }

  // ---------------------------------------------------------------- demo: send an ambulance to me
  let demoSecs = 180, demoTimer = null, demoEnd = 0, demo = null;
  const metres = (a, b) => Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));
  function offset(p, m, deg) {
    const br = deg * Math.PI / 180;
    return [p[0] + (m * Math.cos(br)) / 111320, p[1] + (m * Math.sin(br)) / (111320 * Math.cos(p[0] * Math.PI / 180))];
  }
  $('demo-mins').querySelectorAll('[data-s]').forEach((b) => b.onclick = () => {
    demoSecs = Number(b.dataset.s);
    $('demo-mins').querySelectorAll('[data-s]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  const whereAmI = () => new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Location is not available on this phone.')); return; }
    navigator.geolocation.getCurrentPosition((p) => resolve([p.coords.latitude, p.coords.longitude]),
      () => reject(new Error('Allow location so the ambulance knows where you are.')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 });
  });
  /** A road route from a few km away, through the phone's position, and a little beyond. */
  async function demoRoute(P, secs) {
    const want = Math.max(900, (secs * 13) / 1.35);      // straight-line distance for ~47 km/h on real roads
    const b0 = Math.floor(Math.random() * 8) * 45;
    for (let k = 0; k < 8; k++) {
      const b = (b0 + k * 45) % 360;
      const S = offset(P, want, b), E = offset(P, 1500, b + 180);
      let d;
      try {
        d = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${S[1]},${S[0]};${P[1]},${P[0]};${E[1]},${E[0]}?overview=full&geometries=geojson&continue_straight=true`)).json();
      } catch { continue; }
      if (d.code !== 'Ok') continue;
      const toMe = d.routes[0].legs[0].distance;
      if (toMe < want * 0.7 || toMe > want * 2.6) continue;      // started across the sea or far round
      const here = [d.waypoints[1].location[1], d.waypoints[1].location[0]];
      const full = d.routes[0].geometry.coordinates.map(([x, y]) => [y, x]);
      let hi = 0;
      full.forEach((q, i) => { if (metres(q, here) < metres(full[hi], here)) hi = i; });
      // after passing the phone: drive on ~1.2 km, but stop before the road comes back towards the phone
      let cut = full.length, run = 0, away = false;
      for (let i = hi + 1; i < full.length; i++) {
        run += metres(full[i - 1], full[i]);
        const dd = metres(full[i], here);
        if (dd > 250) away = true;
        if ((away && dd < 200) || run > 1200) { cut = i; break; }
      }
      const line = full.slice(0, cut);
      const step = Math.max(1, Math.ceil(line.length / 900));
      const thin = line.filter((_, i) => i % step === 0 || i === line.length - 1);
      return { line: thin, here };
    }
    throw new Error('No road route found around you. Try again, or stand nearer a road.');
  }
  function tickDemo() {
    const left = Math.round((demoEnd - Date.now()) / 1000);
    if (left > 0) {
      $('demo-msg').innerHTML = `<span class="ph__live">Demo ambulance on its way</span>Reaches you in about <span class="num">${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span>`;
    } else if (left > -100) {
      $('demo-msg').innerHTML = '<span class="ph__live">Demo ambulance passing you</span>';
    } else {
      endDemo('Demo finished. You can send another one.');
    }
  }
  function endDemo(text) {
    clearInterval(demoTimer); demoTimer = null; demo = null;
    $('demo-run').hidden = true;
    $('demo-msg').textContent = text || '';
  }
  $('demo-btn').onclick = async () => {
    if (!voiceOn) startDriving({ noMaps: true });     // inside the tap, so the voice is allowed to play
    $('demo-btn').disabled = true;
    $('demo-msg').textContent = 'Finding where you are…';
    try {
      const P = lastFix || await whereAmI();
      $('demo-msg').textContent = 'Finding a road route for the ambulance…';
      const r = await demoRoute(P, demoSecs);
      const out = await api('phone/demo', { ...auth(), line: r.line, here: r.here, seconds: demoSecs });
      demo = r; lastSaid = '';
      demoEnd = Date.now() + out.eta * 1000;
      $('demo-run').hidden = false;
      clearInterval(demoTimer); tickDemo(); demoTimer = setInterval(tickDemo, 1000);
      toast('The demo ambulance has set off');
    } catch (e) {
      $('demo-msg').textContent = e.message || 'Could not start the demo.';
      if (e.status === 401) turnOff();
    }
    $('demo-btn').disabled = !me;
  };
  $('demo-stop').onclick = async () => {
    try { await api('phone/undemo', auth()); } catch { /* it ends by itself */ }
    endDemo('Demo stopped.');
  };
  $('demo-map').onclick = () => { location.hash = '#alert'; };

  // ---------------------------------------------------------------- live alert view (opened from a notification)
  // Shown on Google Maps (key restricted to this website; at most 300 map loads a day).
  // If Google Maps cannot load, the same view falls back to OpenStreetMap.
  const GMAPS_KEY = 'AIzaSyBKlRUOMKfNqMmto-6Wx5Ot_-H6hnRmSqc';
  let view = null, alertTimer = null, note = null;
  const evIcon = (kind) => {
    const el = document.createElement('div');
    el.className = 'mk-ev';
    try { el.appendChild(lucide.createElement(lucide.icons[kind === 'fire' ? 'Flame' : 'Ambulance'])); } catch { el.textContent = '+'; }
    return el;
  };
  /** Moves a marker smoothly from where it is to p over ~2.4 s (until the next update), so the vehicle visibly drives. */
  function glide(m, from, to, setPos) {
    cancelAnimationFrame(m.__anim);
    if (!from || Math.abs(from[0] - to[0]) + Math.abs(from[1] - to[1]) > 0.02) { setPos(to); m.__at = to; return; }   // first fix or a jump
    const t0 = performance.now(), dur = 2400;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const p = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
      setPos(p); m.__at = p;
      if (k < 1) m.__anim = requestAnimationFrame(step);
    };
    m.__anim = requestAnimationFrame(step);
  }
  function loadGoogle() {
    if (window.google && google.maps && google.maps.importLibrary) return Promise.resolve();
    return (loadGoogle.p = loadGoogle.p || new Promise((resolve, reject) => {
      window.__lrGmReady = resolve;
      window.gm_authFailure = () => { if (view && view.google) useLeaflet(); };   // key refused / over the daily limit
      const sc = document.createElement('script');
      sc.src = `https://maps.googleapis.com/maps/api/js?key=${GMAPS_KEY}&v=weekly&loading=async&callback=__lrGmReady`;
      sc.async = true; sc.onerror = reject;
      document.head.appendChild(sc);
      setTimeout(() => reject(new Error('Google Maps did not load')), 9000);
    }));
  }
  async function googleView() {
    await loadGoogle();
    const { Map } = await google.maps.importLibrary('maps');
    const { AdvancedMarkerElement } = await google.maps.importLibrary('marker');
    const el = $('amap'); el.innerHTML = ''; el.classList.add('is-google');
    const map = new Map(el, { center: { lat: -20.25, lng: 57.55 }, zoom: 12, mapId: 'DEMO_MAP_ID', disableDefaultUI: true, zoomControl: true, gestureHandling: 'greedy', clickableIcons: false });
    const ll = (p) => ({ lat: p[0], lng: p[1] });
    let lines = [], userMoved = false;
    map.addListener('dragstart', () => { userMoved = true; });
    const marks = {};
    const mark = (id, pos, content) => {
      const m = marks[id];
      if (m) glide(m, m.__at, pos, (p) => { m.position = ll(p); });
      else { marks[id] = new AdvancedMarkerElement({ map, position: ll(pos), content }); marks[id].__at = pos; }
    };
    return {
      google: true,
      get userMoved() { return userMoved; },
      lines(list) {
        lines.forEach((l) => l.setMap(null));
        lines = list.map(([pts, st]) => new google.maps.Polyline(st.dash
          ? { map, path: pts.map(ll), strokeOpacity: 0, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: st.color, strokeWeight: 4, scale: 3 }, offset: '0', repeat: '14px' }] }
          : { map, path: pts.map(ll), strokeColor: st.color, strokeWeight: st.weight || 5, strokeOpacity: st.opacity ?? 0.85 }));
      },
      vehicles(list) {
        const keep = new Set(list.map((v) => 'ev' + v.id));
        Object.keys(marks).filter((k) => k.startsWith('ev') && !keep.has(k)).forEach((k) => { cancelAnimationFrame(marks[k].__anim); marks[k].map = null; delete marks[k]; });
        list.forEach((v) => mark('ev' + v.id, v.p, evIcon(v.kind)));
      },
      me(pos) {
        if (!pos) return;
        const d = document.createElement('div'); d.className = 'mk-me';
        mark('me', pos, d);
      },
      fit(pts) {
        if (!pts.length) return;
        const bb = new google.maps.LatLngBounds();
        pts.forEach((p) => bb.extend(ll(p)));
        map.fitBounds(bb, { top: 120, bottom: 160, left: 24, right: 24 });
        google.maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 16) map.setZoom(16); });
      },
    };
  }
  function leafletView() {
    const el = $('amap'); el.innerHTML = ''; el.classList.remove('is-google');
    if (el._leaflet_id) delete el._leaflet_id;
    const map = L.map(el, { zoomControl: false }).setView([-20.25, 57.55], 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    const lineLayer = L.layerGroup().addTo(map);
    const marks = {};
    let userMoved = false;
    map.on('dragstart', () => { userMoved = true; });
    const mark = (id, pos, html) => {
      const m = marks[id];
      if (m) glide(m, m.__at, pos, (p) => m.setLatLng(p));
      else { marks[id] = L.marker(pos, { icon: L.divIcon({ className: '', html, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(map); marks[id].__at = pos; }
    };
    setTimeout(() => map.invalidateSize(), 50);
    return {
      google: false,
      get userMoved() { return userMoved; },
      lines(list) {
        lineLayer.clearLayers();
        list.forEach(([pts, st]) => L.polyline(pts, { color: st.color, weight: st.weight || 4, opacity: st.opacity ?? 0.9, dashArray: st.dash ? '8 8' : null }).addTo(lineLayer));
      },
      vehicles(list) {
        const keep = new Set(list.map((v) => 'ev' + v.id));
        Object.keys(marks).filter((k) => k.startsWith('ev') && !keep.has(k)).forEach((k) => { cancelAnimationFrame(marks[k].__anim); map.removeLayer(marks[k]); delete marks[k]; });
        list.forEach((v) => mark('ev' + v.id, v.p, evIcon(v.kind).outerHTML));
      },
      me(pos) { if (pos) mark('me', pos, '<div class="mk-me"></div>'); },
      fit(pts) { map.invalidateSize(); if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.15), { paddingTopLeft: [0, 110], paddingBottomRight: [0, 150], maxZoom: 16 }); },
    };
  }
  function useLeaflet() { view = leafletView(); refreshAlert(true); }

  async function openAlert() {
    $('v-setup').hidden = true; $('v-alert').hidden = false;
    // where the driver is (opened from a notification, the page may not know yet)
    if (navigator.geolocation && !lastFix) navigator.geolocation.getCurrentPosition(gotFix, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    if (!view) {
      openAlert.making = openAlert.making || googleView().catch(() => leafletView());   // build the map once
      view = await openAlert.making;
    }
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
      const ref = note && note.lat ? [note.lat, note.lng] : null;
      let near = (live.vehicles || []).filter((v) => v.kind !== 'police' && (!ref || Math.hypot(v.p[0] - ref[0], (v.p[1] - ref[1]) * 0.94) < 0.15));
      // an alert is about one vehicle: show that one (other units on duty nearby would only confuse)
      const mine = note && note.ev ? near.filter((v) => v.id === note.ev) : [];
      if (mine.length) near = mine;
      const lines = trips.map((t) => [t.line, { color: '#2563EB', weight: 5 }]);
      if (demo) lines.push([demo.line, { color: '#94A3B8', weight: 3, opacity: 0.6 }]);
      near.forEach((v) => {
        if (!v.ahead) return;
        lines.push([v.ahead, { color: '#EF4444', dash: true }]);
        // traffic on its route, from the AI road cameras: 1 light, 2 heavy, 3 jammed
        (v.jams || []).forEach(([i, lvl]) => {
          const seg = v.ahead.slice(Math.max(0, i - 4), i + 5);
          if (seg.length > 1 && lvl >= 1) lines.push([seg, { color: ['#EAB308', '#F97316', '#B91C1C'][Math.min(lvl, 3) - 1], weight: 9, opacity: 0.75 }]);
        });
      });
      view.lines(lines);
      view.vehicles(near);
      view.me(demo ? demo.here : lastFix);
      const mePos = demo ? demo.here : lastFix;
      if (first) {
        const pts = demo ? [...demo.line, ...near.map((v) => v.p)] : [...near.map((v) => v.p), ...(lastFix ? [lastFix] : []), ...trips.flatMap((t) => t.line)];
        view.fit(pts);
        refreshAlert.n = 0;
      } else if (!view.userMoved && near.length && mePos && ++refreshAlert.n % 4 === 0) {
        // like a navigation app: keep the vehicle and the driver in view, zooming in as it gets closer
        view.fit([...near.map((v) => v.p), mePos]);
      }
    } catch { /* offline */ }
    if (voiceOn && note && (note.age ?? 999) < 90) announce(note);     // voice mode: new alerts are spoken as they come
  }
  $('a-speak').onclick = () => { if (note) say(clipsFor(note), textFor(note)); };
  $('a-back').onclick = () => { clearInterval(alertTimer); history.replaceState(null, '', 'phone.html'); $('v-alert').hidden = true; $('v-setup').hidden = false; };

  // ---------------------------------------------------------------- start
  function render() {
    renderStep1();
    const on = !!me;
    ['test-btn', 'add-trip', 'drive-btn', 'demo-btn'].forEach((id) => { $(id).disabled = !on; });
    loadTrips();
  }
  render();
  // the phone may have lost its push permission or subscription (site data cleared,
  // permission reset): then alerts would silently stop, so ask to turn them on again
  async function checkStillOn() {
    if (!pushOk || !me) return;
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      const sub = Notification.permission === 'granted' ? await reg.pushManager.getSubscription() : null;
      if (!sub) renderStep1('Alerts were switched off on this phone (notification permission or browser data was reset). Turn them on again.');
    } catch { /* keep the page usable */ }
  }
  checkStillOn();
  if (location.hash === '#alert') loadTrips().then(openAlert);
  window.addEventListener('hashchange', () => { if (location.hash === '#alert') loadTrips().then(openAlert); });
})();
