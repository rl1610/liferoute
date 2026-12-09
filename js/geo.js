/* Geometry helpers (lat/lng in degrees, distances in metres). */
window.LR = window.LR || {};

LR.geo = (() => {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;

  function dist(a, b) {
    const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  /** Distance from point p to segment a-b (local flat projection, fine at city scale). */
  function distToSegment(p, a, b) {
    const k = Math.cos(rad(p[0]));
    const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    return dist(p, [ay + t * dy, (ax + t * dx) / k]);
  }

  /** Distance from p to a polyline, plus the index of the closest segment. */
  function distToLine(p, line) {
    let best = Infinity, idx = 0;
    for (let i = 0; i < line.length - 1; i++) {
      const d = distToSegment(p, line[i], line[i + 1]);
      if (d < best) { best = d; idx = i; }
    }
    return { d: best, idx };
  }

  function bearing(a, b) {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  /** Point at distance `m` along a polyline; returns { p, idx, done }. */
  function along(line, m) {
    let acc = 0;
    for (let i = 0; i < line.length - 1; i++) {
      const seg = dist(line[i], line[i + 1]);
      if (acc + seg >= m) {
        const t = seg ? (m - acc) / seg : 0;
        return { p: [line[i][0] + (line[i + 1][0] - line[i][0]) * t, line[i][1] + (line[i + 1][1] - line[i][1]) * t], idx: i, done: false };
      }
      acc += seg;
    }
    return { p: line[line.length - 1], idx: line.length - 2, done: true };
  }

  function length(line) {
    let s = 0;
    for (let i = 0; i < line.length - 1; i++) s += dist(line[i], line[i + 1]);
    return s;
  }

  /** Share (0..1) of line A that runs within `tol` metres of line B. */
  function overlap(a, b, tol = 40) {
    if (!a.length || !b.length) return 0;
    let near = 0, total = 0;
    for (let i = 0; i < a.length - 1; i += 2) {
      const seg = dist(a[i], a[i + 1]);
      total += seg;
      if (distToLine(a[i], b).d < tol) near += seg;
    }
    return total ? near / total : 0;
  }

  return { dist, distToSegment, distToLine, bearing, along, length, overlap };
})();
