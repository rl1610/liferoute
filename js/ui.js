/* Shared UI helpers: maps, markers, formatting, voice alerts, toasts. */
window.LR = window.LR || {};

LR.ui = (() => {
  const icon = (name) => `<i data-lucide="${name}"></i>`;
  const paint = () => window.lucide && lucide.createIcons();

  const fmtMin = (s) => (s < 60 ? '<1' : String(Math.round(s / 60)));
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function map(el, dark) {
    const m = L.map(el, { zoomControl: false, attributionControl: true }).setView(LR.data.centre, LR.data.zoom);
    // Free OpenStreetMap tiles; the emergency (dark) mode darkens them with a CSS filter.
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · routes <a href="https://project-osrm.org">OSRM</a>',
    }).addTo(m);
    return m;
  }

  function divIcon(cls, inner, size) {
    return L.divIcon({ className: '', html: `<div class="mk ${cls}">${inner}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  }

  const kindIcon = { ambulance: 'ambulance', fire: 'flame', police: 'shield' };

  let toastTimer = null;
  function toast(text) {
    const el = document.getElementById('toast');
    el.textContent = text;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), 3200);
  }

  // ---------- voice alerts ----------
  let audioCtx = null;
  function chime(urgent) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const now = audioCtx.currentTime;
      (urgent ? [880, 660, 880] : [660, 880]).forEach((f, i) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + i * 0.18);
        g.gain.exponentialRampToValueAtTime(0.25, now + i * 0.18 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.16);
        o.connect(g).connect(audioCtx.destination);
        o.start(now + i * 0.18); o.stop(now + i * 0.18 + 0.18);
      });
    } catch { /* audio not available */ }
  }

  function speak(text, urgent) {
    chime(urgent);
    if (!('speechSynthesis' in window)) return;
    setTimeout(() => {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB'; u.rate = 1.0;
      speechSynthesis.speak(u);
    }, urgent ? 600 : 400);
  }

  /** Browsers only allow sound after a tap; call this from any button press. */
  function unlockAudio() {
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* ignore */ }
  }

  function congestionBar(levels) {
    const total = levels.reduce((a, b) => a + b, 0);
    if (!total) return '<div class="congestion-bar"><span style="width:100%;background:#64748B"></span></div>';
    return `<div class="congestion-bar" aria-hidden="true">${levels.map((v, i) =>
      `<span style="width:${(v / total) * 100}%;background:${LR.ai.LEVELS[i].colour}"></span>`).join('')}</div>`;
  }

  function stepText(st) {
    const name = st.name ? ` onto ${st.name}` : '';
    const m = st.maneuver || {};
    const mod = m.modifier ? m.modifier.replace('sharp ', '').replace('slight ', 'slightly ') : '';
    switch (m.type) {
      case 'depart': return `Head ${dirWord(m.bearing_after)}${st.name ? ` on ${st.name}` : ''}`;
      case 'arrive': return 'Arrive at destination';
      case 'roundabout': case 'rotary': return `At the roundabout, take exit ${m.exit || 1}${name}`;
      case 'merge': return `Merge${name}`;
      case 'fork': return `Keep ${mod}${name}`;
      default: return mod === 'straight' ? `Continue${name}` : `Turn ${mod}${name}`;
    }
  }
  function dirWord(b) { return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round((b || 0) / 45) % 8]; }
  function stepIcon(st) {
    const m = st.maneuver || {};
    if (m.type === 'arrive') return 'flag';
    if (m.type === 'roundabout' || m.type === 'rotary') return 'rotate-cw';
    if (/left/.test(m.modifier || '')) return 'corner-up-left';
    if (/right/.test(m.modifier || '')) return 'corner-up-right';
    return 'arrow-up';
  }

  // ---------- keep the phone screen on while driving ----------
  let wakeLock = null, wantAwake = false;
  async function keepAwake(on) {
    wantAwake = on;
    try {
      if (on && !wakeLock && 'wakeLock' in navigator) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { /* not allowed right now */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && wantAwake) keepAwake(true); });

  // ---------- live GPS ----------
  const inMauritius = (p) => p[0] < -19.9 && p[0] > -20.6 && p[1] > 57.25 && p[1] < 57.85;

  /** Follow the phone's GPS. onFix([lat,lng], heading|null, accuracy); returns a stop function. */
  function watchGps(onFix, onError) {
    if (!navigator.geolocation) { onError?.('GPS is not available on this device.'); return () => {}; }
    const id = navigator.geolocation.watchPosition((pos) => {
      const p = [pos.coords.latitude, pos.coords.longitude];
      if (!inMauritius(p)) { onError?.('Your GPS position is outside Mauritius. Pick a place or tap the map.'); return; }
      onFix(p, Number.isFinite(pos.coords.heading) ? pos.coords.heading : null, pos.coords.accuracy);
    }, (e) => onError?.(e.code === 1
      ? 'Location permission was not given. Allow location for this site in the browser settings, or pick a place.'
      : 'Waiting for GPS… go outside or near a window.'), { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    return () => navigator.geolocation.clearWatch(id);
  }

  return { icon, paint, fmtMin, fmtDist, esc, map, divIcon, kindIcon, toast, speak, chime, unlockAudio, congestionBar, stepText, stepIcon, keepAwake, watchGps, inMauritius };
})();
