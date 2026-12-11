/*
 * Routing: real road geometry from OSRM (open-source routing on OpenStreetMap),
 * re-scored with live camera congestion and obstructions to pick the route
 * with the lowest ETA.
 *
 * Emergency vehicles lose much less time in traffic than other cars (drivers
 * give way and intersections give them a green light), so their congestion
 * delay is reduced by PRIORITY_RELIEF.
 */
window.LR = window.LR || {};

LR.routing = (() => {
  const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
  const PRIORITY_RELIEF = 0.55;   // share of congestion delay removed for emergency vehicles
  const BLOCK_M = 45;             // a route passing this close to an obstruction is blocked
  const cache = new Map();

  async function fetchRoutes(from, to, extraVia) {
    const pts = [from, ...(extraVia || []), to].map((p) => `${p[1].toFixed(5)},${p[0].toFixed(5)}`).join(';');
    const key = pts;
    if (cache.has(key)) return cache.get(key);
    const url = `${OSRM}${pts}?alternatives=3&overview=full&geometries=geojson&steps=true&annotations=duration,distance`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Routing service answered ${res.status}`);
    const json = await res.json();
    if (json.code !== 'Ok') throw new Error(json.message || 'No route found');
    const routes = json.routes.map((r) => ({
      line: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      base: r.duration,
      distance: r.distance,
      segDur: r.legs.flatMap((l) => l.annotation.duration),
      steps: r.legs.flatMap((l) => l.steps),
    }));
    cache.set(key, routes);
    return routes;
  }

  /** Signal-controlled junctions along a route (major intersections, spaced out). */
  function junctions(route) {
    const out = [];
    let last = null;
    route.steps.forEach((st) => {
      (st.intersections || []).forEach((ix) => {
        if ((ix.bearings || []).length < 3) return;
        const p = [ix.location[1], ix.location[0]];
        if (last && LR.geo.dist(last, p) < 1300) return;
        out.push({ id: `J-${out.length + 1}`, p });
        last = p;
      });
    });
    return out.slice(0, 10);
  }

  // Deepest water each vehicle can safely drive through (cm). Flooded roads come
  // from the water sensors with their depth; a fire engine gets through deeper water.
  const WADE_CM = { ambulance: 25, police: 25, fire: 45 };
  let vehicleKind = 'ambulance';
  function setVehicle(kind) { vehicleKind = kind || 'ambulance'; }
  /** Does this obstruction block the current vehicle? */
  function blocks(o) {
    if (o.type === 'flooding' && typeof o.depth === 'number') return o.depth >= (WADE_CM[vehicleKind] ?? 25);
    return true;
  }

  /** Score a route with live congestion and obstructions. */
  function score(route, emergency) {
    let eta = 0, normal = 0;
    const levels = [0, 0, 0, 0];
    const line = route.line;
    for (let i = 0; i < line.length - 1; i++) {
      const base = route.segDur[i] || 0;
      const { factor, level } = LR.ai.factorAt(line[i]);
      if (level !== null) levels[level] += base;
      normal += base * factor;
      // signal priority and drivers moving aside help less when traffic is at a standstill
      const relief = level === 3 ? PRIORITY_RELIEF * 0.4 : PRIORITY_RELIEF;
      eta += emergency ? base * (1 + (factor - 1) * (1 - relief)) : base * factor;
    }
    const blocked = LR.data.obstructions.filter((o) => blocks(o) && LR.geo.distToLine([o.lat, o.lng], line).d < BLOCK_M);
    return {
      ...route,
      eta,                       // seconds, with live traffic (and priority for emergency vehicles)
      normal,                    // seconds a normal car would need in the same traffic
      blocked,
      levels,
      signals: junctions(route),
    };
  }

  /**
   * Best routes from `from` to `to`, lowest ETA first.
   * opts.emergency: apply priority; opts.avoid: polylines to keep away from (civilian rerouting).
   */
  async function plan(from, to, opts = {}) {
    let routes = await fetchRoutes(from, to);
    // OSRM may give a single route; ask for detours via nearby points so there is a real choice
    if (routes.length < 2 || opts.avoid?.length) {
      const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const off = Math.max(0.01, LR.geo.dist(from, to) / 111000 / 4);
      const vias = [[mid[0] + off, mid[1] - off], [mid[0] - off, mid[1] + off]];
      for (const v of vias) {
        try { routes = routes.concat(await fetchRoutes(from, to, [v])); } catch { /* ignore */ }
      }
    }
    // opts.around: a congested point to bypass; try detours on both sides of it
    if (opts.around) {
      const b = (LR.geo.bearing(from, to) * Math.PI) / 180;
      const side = [Math.cos(b + Math.PI / 2), Math.sin(b + Math.PI / 2)];   // perpendicular (north, east)
      for (const k of [0.018, -0.018, 0.03, -0.03]) {
        const v = [opts.around[0] + side[0] * k, opts.around[1] + side[1] * k];
        try { routes = routes.concat(await fetchRoutes(from, to, [v])); } catch { /* ignore */ }
      }
    }
    // drop near-duplicates
    const unique = [];
    routes.forEach((r) => {
      if (!unique.some((u) => Math.abs(u.distance - r.distance) < 150 && LR.geo.overlap(r.line, u.line) > 0.9)) unique.push(r);
    });
    let scored = unique.map((r) => score(r, !!opts.emergency));
    if (opts.avoid?.length) {
      scored.forEach((r) => {
        r.conflict = Math.max(...opts.avoid.map((a) => LR.geo.overlap(r.line, a, 60)));
      });
    }
    scored.sort((a, b) => {
      if (!!a.blocked.length !== !!b.blocked.length) return a.blocked.length ? 1 : -1;
      if (opts.avoid?.length && Math.abs((a.conflict || 0) - (b.conflict || 0)) > 0.05) return (a.conflict || 0) - (b.conflict || 0);
      return a.eta - b.eta;
    });
    return scored.slice(0, 4);
  }

  return { blocks, setVehicle, WADE_CM, plan, score, PRIORITY_RELIEF };
})();
