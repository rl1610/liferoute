/*
 * Road-camera congestion model.
 *
 * Each camera's congestion comes from its footage (see vision.js):
 *   - COCO-SSD in the browser counts the vehicles and how much road they cover;
 *   - Oracle AI (OCI Generative AI, Llama 4 Scout vision) rates the scene
 *     free / moderate / heavy / severe and spots blocked roads.
 * Both are combined into an occupancy value (0..1). Until the footage has been
 * analysed, a daily traffic profile is used. A small logistic model then
 * forecasts the probability of congestion in the next 30 minutes.
 */
window.LR = window.LR || {};

LR.ai = (() => {
  const LEVELS = [
    { key: 'free', label: 'Free-flowing', colour: '#22C55E', factor: 1.0 },
    { key: 'moderate', label: 'Moderate', colour: '#EAB308', factor: 1.35 },
    { key: 'heavy', label: 'Heavy', colour: '#F59E0B', factor: 1.8 },
    { key: 'severe', label: 'Severe', colour: '#EF4444', factor: 4.0 },
  ];

  let hourOverride = null;
  const state = {};
  const vision = {};   // camera id -> { occ, count, blocked, oracle }
  const ORACLE_OCC = { free: 0.2, moderate: 0.5, heavy: 0.72, severe: 0.92 };

  /** Combine the vehicle detector and the vision AI into one occupancy value. */
  function visionOcc(r) {
    const det = r.score;
    const o = r.oracle && ORACLE_OCC[r.oracle.congestion];
    if (o === undefined || o === null) return det;
    return Math.min(0.98, 0.45 * det + 0.55 * o);
  }

  /** Called by vision.js when a camera's footage has been analysed. */
  function setVision(id, r) {
    if (!r) { delete vision[id]; return; }
    vision[id] = { occ: visionOcc(r), count: r.count, blocked: !!(r.oracle && r.oracle.blocked), oracle: r.oracle || null };
    const s = state[id];
    if (s) s.occ = s.prev = vision[id].occ;   // jump straight to what the camera sees
    tick();
  }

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
      // occupancy: share of the road in use (from the camera footage when analysed)
      const v = vision[c.id];
      const target = v ? Math.max(0, Math.min(0.98, v.occ + s.noise * 0.3))
                       : Math.min(0.98, c.base * demand(h) + s.noise);
      s.occ = s.occ + (target - s.occ) * (v ? 0.6 : 0.35);
      s.fromCamera = !!v;
      s.seen = v ? v.count : null;
      s.oracle = v ? v.oracle : null;
      const trend = s.occ - s.prev;
      // free-flow speed 60 km/h, falls as occupancy rises (Greenshields-style)
      s.speed = Math.max(4, 60 * (1 - s.occ ** 1.6));
      s.count = Math.round(8 + 42 * s.occ + Math.random() * 3); // vehicles per minute
      // forecast: probability of congestion in the next 30 minutes, predicted by the
      // vision AI from the camera image and the time of day; until it answers, a small model
      const ai = v && v.oracle && typeof v.oracle.forecast_probability === 'number' ? v.oracle : null;
      s.aiForecast = !!ai;
      s.forecast = ai ? ai.forecast : null;
      s.forecastReason = ai ? ai.forecast_reason : null;
      if (ai) s.prob = Math.max(0, Math.min(1, ai.forecast_probability / 100));
      else {
        const nextPeak = demand((h + 0.5) % 24) - demand(h);
        s.prob = sigmoid(-4.2 + 7.5 * s.occ + 35 * trend + 6 * nextPeak);
      }
      s.level = s.occ < 0.4 ? 0 : s.occ < 0.6 ? 1 : s.occ < 0.78 ? 2 : 3;
      // the obstruction detector flags stopped vehicles blocking lanes
      s.obstruction = (v && v.blocked) || LR.data.obstructions.some((o) => o.source && o.source.startsWith(c.id));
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

  return { LEVELS, tick, onUpdate, camera, factorAt, setHour, hourNow, setVision, demand };
})();
