/*
 * Live vehicle feed.
 *
 * Emergency vehicles send their position and the next few km of their route
 * to the LifeRoute live service (Oracle Autonomous Database + ORDS, see
 * oracle/liferoute_live.sql) every 2 seconds; every phone polls the live list,
 * so an ambulance on one phone warns drivers on other phones.
 * A BroadcastChannel also links tabs on the same device, and a few simulated
 * emergency units drive around Mauritius on real roads for the demo.
 */
window.LR = window.LR || {};

LR.bus = (() => {
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('liferoute') : null;
  const vehicles = new Map();   // id -> { id, kind, service, p, heading, line, eta, ts, sim }
  const listeners = [];
  let speedScale = 2;           // demo time runs faster than real life

  function emit() { listeners.forEach((fn) => fn(vehicles)); }
  function onChange(fn) { listeners.push(fn); }

  const API = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute';
  let online = null;            // null = not checked yet, true / false
  let lastLineKey = '', lastSent = 0;
  const token = () => LR.auth.session()?.token || null;

  async function post(path, body, keepalive) {
    const res = await fetch(`${API}/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: !!keepalive,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || `Live service error ${res.status}`), { status: res.status });
    return out;
  }

  /** Share my own position with every phone through the live service. */
  async function send(v) {
    const t = token();
    if (!t || Date.now() - lastSent < 1500) return;
    lastSent = Date.now();
    const { ahead, pace, jams } = aheadForDrivers(v);
    const body = { token: t, p: v.p.map((x) => Math.round(x * 1e6) / 1e6), heading: Math.round(v.heading || 0), ahead, pace, jams, dest: v.dest, eta: Math.round(v.eta || 0) };
    const key = v.line ? `${v.line.length}:${v.line[0]}:${v.line[v.line.length - 1]}` : '';
    if (v.line && (key !== lastLineKey || Math.random() < 0.05)) body.line = simplify(v.line);
    try {
      await post('position', body);
      if (body.line) lastLineKey = key;
      setOnline(true);
    } catch (e) {
      if (e.status === 401) LR.ui.toast('Your session expired. Sign in again to share your position.');
      setOnline(false);
    }
  }

  function publish(v) {
    vehicles.set(v.id, { ...v, ts: Date.now() });
    channel?.postMessage({ type: 'vehicle', v: { ...v, ts: Date.now() } });
    emit();
    if (v.id === LR.auth.session()?.id) send(v);
  }

  function remove(id) {
    vehicles.delete(id);
    channel?.postMessage({ type: 'remove', id });
    emit();
    const t = token();
    if (t && id === LR.auth.session()?.id) { lastLineKey = ''; post('stop', { token: t }, true).catch(() => {}); }
  }

  /** Keep at most ~600 points of a route (enough to draw it). */
  function simplify(line) {
    const step = Math.max(1, Math.ceil(line.length / 600));
    const out = line.filter((_, i) => i % step === 0);
    if (out[out.length - 1] !== line[line.length - 1]) out.push(line[line.length - 1]);
    return out.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
  }

  // ---------- poll the live service ----------
  const statusListeners = [];
  function setOnline(x) { if (online !== x) { online = x; statusListeners.forEach((fn) => fn(x)); } }
  function onStatus(fn) { statusListeners.push(fn); }
  let liveCount = 0;

  async function poll() {
    try {
      const t = token();
      const res = await fetch(`${API}/live${t ? `?token=${encodeURIComponent(t)}` : ''}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      const ses = LR.auth.session();
      const me = ses?.token ? `${ses.id}#${ses.token.slice(0, 8)}` : null;   // my own live entry (one per session)
      const seen = new Set();
      (data.vehicles || []).forEach((r) => {
        if (r.id === me) return;
        // the same vehicle may already be known from another tab on this device
        const local = [...vehicles.values()].find((v) => !v.remote && v.kind === r.kind && LR.geo.dist(v.p, r.p) < 40);
        if (local && !r.line) return;
        const id = `live:${r.id}`;
        seen.add(id);
        vehicles.set(id, {
          id, label: r.unit || r.id, kind: r.kind, service: r.service || '', p: r.p, heading: r.heading,
          line: r.line || r.ahead, ahead: r.ahead, dest: r.dest, eta: r.eta, ts: Date.now(), remote: true,
        });
      });
      vehicles.forEach((v, id) => { if (v.remote && !seen.has(id)) vehicles.delete(id); });
      liveCount = seen.size;
      (data.obstructions || []).forEach((o) => addObstruction(o));
      syncFloods(data.obstructions || []);
      setOnline(true);
      emit();
    } catch { setOnline(false); }
  }
  poll();
  setInterval(() => { if (!document.hidden) poll(); }, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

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
   * What drivers get: the vehicle's route for about the next 30 minutes (never
   * the last 300 m before its destination), at most ~400 points, and its
   * average speed, so each driver's browser can tell how many minutes away it is.
   */
  function aheadForDrivers(v) {
    const full = routeAhead(v, 80000);
    const rem = LR.geo.length(full);
    const pace = v.eta > 30 ? Math.min(40, Math.max(5, rem / v.eta)) : 15;
    const keep = Math.max(50, Math.min(rem - 300, pace * 1800 + 2000));
    const out = [full[0]];
    for (let k = 1, acc = 0; k < full.length; k++) {
      const d = LR.geo.dist(full[k - 1], full[k]);
      if (acc + d > keep) break;
      acc += d; out.push(full[k]);
    }
    const step = Math.max(1, Math.ceil(out.length / 390));
    const thin = out.filter((_, i) => i % step === 0);
    if (thin[thin.length - 1] !== out[out.length - 1]) thin.push(out[out.length - 1]);
    // traffic seen by the road cameras along that route: [[point index, level 1-3], ...]
    const jams = [];
    thin.forEach((p, i) => { const lv = LR.ai.factorAt(p).level; if (lv) jams.push([i, lv]); });
    return { ahead: thin, pace: Math.round(pace * 10) / 10, jams: jams.slice(0, 150) };
  }

  /** The next `max` metres of a vehicle's route, starting at the vehicle. */
  function routeAhead(v, max = 3000) {
    if (!v.line || v.line.length < 2) return [v.p];
    const i = LR.geo.distToLine(v.p, v.line).idx;
    const out = [v.p];
    let acc = 0;
    for (let k = i + 1; k < v.line.length && acc < max; k++) {
      acc += LR.geo.dist(out[out.length - 1], v.line[k]);
      out.push(v.line[k]);
    }
    return out.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
  }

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
    const t = token();
    if (t) post('obstruction', { token: t, ...o }).catch(() => {});
  }
  function onObstruction(fn) { obsListeners.push(fn); }
  /** Flooded roads come from the water sensors: update the depth, and reopen roads once the water is gone. */
  function syncFloods(list) {
    const live = new Map(list.filter((o) => String(o.id).startsWith('FLOOD-')).map((o) => [o.id, o]));
    let changed = null;
    LR.data.obstructions = LR.data.obstructions.filter((o) => {
      if (!String(o.id).startsWith('FLOOD-')) return true;
      const n = live.get(o.id);
      if (!n) { changed = o; return false; }
      if (n.depth !== o.depth) { o.depth = n.depth; o.label = n.label; changed = o; }
      return true;
    });
    if (changed) obsListeners.forEach((fn) => fn(changed));
  }

  return { vehicles, publish, remove, onChange, startSimulation, setSpeed, shareObstruction, onObstruction, onStatus, online: () => online, liveCount: () => liveCount, post, API };
})();
