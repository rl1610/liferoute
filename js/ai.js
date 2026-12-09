/*
 * Road-camera AI (simulated for the prototype).
 *
 * In the real system each camera runs an edge model (vehicle detection and
 * tracking, e.g. a YOLO-class detector on an NVIDIA Jetson / Coral device) and
 * sends only counts and speeds, never video, to the LifeRoute server. A
 * forecasting model (gradient boosting / LSTM trained on historical counts)
 * turns these into the probability that the road becomes congested soon.
 *
 * Here the feed is simulated from a realistic daily traffic profile, and the
 * forecast uses a small logistic model with the same inputs, so the rest of
 * the app (routing, alerts) works exactly as it would with real cameras.
 */
window.LR = window.LR || {};

LR.ai = (() => {
  const LEVELS = [
    { key: 'free', label: 'Free-flowing', colour: '#22C55E', factor: 1.0 },
    { key: 'moderate', label: 'Moderate', colour: '#EAB308', factor: 1.35 },
    { key: 'heavy', label: 'Heavy', colour: '#F59E0B', factor: 1.8 },
    { key: 'severe', label: 'Severe', colour: '#EF4444', factor: 2.6 },
  ];

  let hourOverride = null;
  const state = {};

  /** Mauritius local time (UTC+4) as a decimal hour. */
  function hourNow() {
    if (hourOverride !== null) return hourOverride;
    const d = new Date();
    return (d.getUTCHours() + 4 + d.getUTCMinutes() / 60) % 24;
  }

  /** Typical weekday demand curve (0..1): morning peak ~7:45, evening peak ~17:00. */
  function demand(h) {
    const g = (mu, s) => Math.exp(-((h - mu) ** 2) / (2 * s * s));
    return 0.12 + 0.88 * Math.max(g(7.75, 1.0), 0.85 * g(17.0, 1.2), 0.45 * g(12.5, 1.5));
  }

  const sigmoid = (x) => 1 / (1 + Math.exp(-x));

  function tick() {
    const h = hourNow();
    LR.data.cameras.forEach((c) => {
      const s = state[c.id] || (state[c.id] = { occ: c.base * demand(h), prev: c.base * demand(h), noise: 0 });
      s.prev = s.occ;
      s.noise = s.noise * 0.85 + (Math.random() - 0.5) * 0.06;
      // occupancy: share of the road in use (from vehicle detections)
      const target = Math.min(0.98, c.base * demand(h) + s.noise);
      s.occ = s.occ + (target - s.occ) * 0.35;
      const trend = s.occ - s.prev;
      // free-flow speed 60 km/h, falls as occupancy rises (Greenshields-style)
      s.speed = Math.max(4, 60 * (1 - s.occ ** 1.6));
      s.count = Math.round(8 + 42 * s.occ + Math.random() * 3); // vehicles per minute
      // forecast: probability of congestion in the next 30 minutes
      const nextPeak = demand((h + 0.5) % 24) - demand(h);
      s.prob = sigmoid(-4.2 + 7.5 * s.occ + 35 * trend + 6 * nextPeak);
      s.level = s.occ < 0.4 ? 0 : s.occ < 0.6 ? 1 : s.occ < 0.78 ? 2 : 3;
      // the obstruction detector flags stopped vehicles blocking lanes
      s.obstruction = LR.data.obstructions.some((o) => o.source && o.source.startsWith(c.id));
    });
    listeners.forEach((fn) => fn());
  }

  const listeners = [];
  function onUpdate(fn) { listeners.push(fn); }

  function camera(id) { return state[id]; }

  /** Delay factor for a point on the road: from the nearest camera within 1.2 km. */
  function factorAt(p) {
    let best = null, bestD = 1200;
    LR.data.cameras.forEach((c) => {
      const d = LR.geo.dist(p, [c.lat, c.lng]);
      if (d < bestD) { bestD = d; best = c; }
    });
    if (!best) return { factor: 1, level: null };
    const s = state[best.id];
    return { factor: LEVELS[s.level].factor, level: s.level, camera: best.id };
  }

  function setHour(h) { hourOverride = h; Object.keys(state).forEach((k) => delete state[k]); tick(); }

  tick();
  setInterval(tick, 5000);

  return { LEVELS, tick, onUpdate, camera, factorAt, setHour, hourNow };
})();
