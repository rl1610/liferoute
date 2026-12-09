/*
 * Live vehicle feed (prototype).
 *
 * In production, vehicles send GPS fixes to the LifeRoute server over an
 * encrypted connection and the server pushes updates to apps (WebSocket/MQTT).
 * Here a BroadcastChannel plays the part of the server, so two browser windows
 * on one computer (one emergency, one civilian) see each other live, and a few
 * simulated emergency units drive around Mauritius on real roads.
 */
window.LR = window.LR || {};

LR.bus = (() => {
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('liferoute') : null;
  const vehicles = new Map();   // id -> { id, kind, service, p, heading, line, eta, ts, sim }
  const listeners = [];
  let speedScale = 2;           // demo time runs faster than real life

  function emit() { listeners.forEach((fn) => fn(vehicles)); }
  function onChange(fn) { listeners.push(fn); }

  function publish(v) {
    vehicles.set(v.id, { ...v, ts: Date.now() });
    channel?.postMessage({ type: 'vehicle', v: { ...v, ts: Date.now() } });
    emit();
  }

  function remove(id) {
    vehicles.delete(id);
    channel?.postMessage({ type: 'remove', id });
    emit();
  }

  if (channel) {
    channel.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'vehicle') vehicles.set(m.v.id, m.v);
      if (m.type === 'remove') vehicles.delete(m.id);
      if (m.type === 'obstruction') { addObstruction(m.o); return; }
      emit();
    };
  }

  // forget vehicles that stopped reporting
  setInterval(() => {
    let changed = false;
    vehicles.forEach((v, id) => { if (Date.now() - v.ts > 15000) { vehicles.delete(id); changed = true; } });
    if (changed) emit();
  }, 5000);

  // ---------- simulated units ----------
  const sims = [];
  let simStarted = false;
  async function startSimulation(excludeId) {
    if (simStarted) return;
    simStarted = true;
    const all = [...LR.data.hospitals, ...LR.data.incidents];
    for (const unit of LR.data.fleet) {
      if (unit.id === excludeId || !unit.dest) continue;
      const dest = all.find((d) => d.id === unit.dest);
      try {
        const [best] = await LR.routing.plan(unit.start, [dest.lat, dest.lng], { emergency: true });
        if (!best) continue;
        sims.push({ unit, dest, line: best.line, total: LR.geo.length(best.line), m: 0, eta: best.eta });
      } catch { /* routing offline: skip this unit */ }
    }
  }

  let last = performance.now();
  function step(now) {
    const dt = Math.min(0.5, (now - last) / 1000);
    last = now;
    sims.forEach((s) => {
      s.m += 16 * speedScale * dt;          // ~58 km/h in real time
      if (s.m > s.total) s.m = 0;            // loop the demo run
      const a = LR.geo.along(s.line, s.m);
      const b = LR.geo.along(s.line, s.m + 25);
      s.pos = a.p;
      s.heading = LR.geo.bearing(a.p, b.p);
    });
    requestAnimationFrame(step);
  }
  requestAnimationFrame(step);

  // publish simulated units twice a second
  setInterval(() => {
    sims.forEach((s) => {
      if (!s.pos) return;
      const remaining = Math.max(0, s.total - s.m);
      vehicles.set(s.unit.id, {
        id: s.unit.id, kind: s.unit.kind, service: s.unit.service, p: s.pos, heading: s.heading,
        line: s.line, dest: s.dest.name, eta: (remaining / s.total) * s.eta, ts: Date.now(), sim: true,
      });
    });
    if (sims.length) emit();
  }, 500);

  function setSpeed(x) { speedScale = x; }

  /**
   * Feed for the Google Maps extension (prototype). The extension reads this
   * from the LifeRoute tab and passes it to Google Maps tabs. Only what drivers
   * need is shared: vehicle kind, position and the next ~3 km of its route.
   * In production this comes from the LifeRoute alert service instead.
   */
  function routeAhead(v) {
    if (!v.line || v.line.length < 2) return [];
    const i = LR.geo.distToLine(v.p, v.line).idx;
    const out = [v.p];
    let acc = 0;
    for (let k = i + 1; k < v.line.length && acc < 3000; k++) {
      acc += LR.geo.dist(out[out.length - 1], v.line[k]);
      out.push(v.line[k]);
    }
    return out.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
  }
  setInterval(() => {
    try {
      const list = [...vehicles.values()].filter((v) => Date.now() - v.ts < 10000)
        .map((v) => ({ id: v.id, kind: v.kind, p: v.p, ahead: routeAhead(v) }));
      localStorage.setItem('lr-feed', JSON.stringify({ ts: Date.now(), list }));
    } catch { /* storage unavailable */ }
  }, 1000);

  // ---------- obstruction reports shared with every unit and driver ----------
  const obsListeners = [];
  function addObstruction(o) {
    if (LR.data.obstructions.some((x) => x.id === o.id)) return;
    LR.data.obstructions.push(o);
    obsListeners.forEach((fn) => fn(o));
  }
  function shareObstruction(o) {
    addObstruction(o);
    channel?.postMessage({ type: 'obstruction', o });
  }
  function onObstruction(fn) { obsListeners.push(fn); }

  return { vehicles, publish, remove, onChange, startSimulation, setSpeed, shareObstruction, onObstruction };
})();
