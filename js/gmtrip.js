/*
 * Civilian: choose the trip on a map, as in Google Maps, then open it in
 * Google Maps. Tap the map to drop the destination pin (switch to "Start" to
 * drop a start pin; by default the trip starts at your location). Pins can be
 * dragged. The route is drawn (OSRM) so the driver sees what they picked.
 * On a phone, from your location, it opens turn-by-turn navigation (Google
 * only navigates from your own position; a trip from another place opens as a
 * route preview). On a computer it opens the directions, which the LifeRoute
 * extension reads.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('gm-trip');
  if (!form || !window.L) return;
  const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const pts = { from: null, to: null };      // from: null = my location
  let mode = 'to', map = null, me = null, meMk = null, line = null, seq = 0;
  const mk = {};

  $('gm-open').onclick = () => {
    form.hidden = !form.hidden;
    $('gm-open').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) { setup(); setTimeout(() => map.invalidateSize(), 60); form.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  };

  function setup() {
    if (map) return;
    map = L.map('gm-map', { zoomControl: true, attributionControl: true }).setView([-20.24, 57.55], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    map.on('click', (e) => place(mode, [e.latlng.lat, e.latlng.lng]));
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((p) => {
        me = [p.coords.latitude, p.coords.longitude];
        meMk = L.marker(me, { icon: L.divIcon({ className: '', html: '<div class="gm-me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false }).addTo(map);
        if (!pts.to) map.setView(me, 14);
        drawRoute();
      }, () => {}, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    }
    update();
  }

  function setMode(m) {
    mode = m;
    [['from', 'gm-m-from'], ['to', 'gm-m-to']].forEach(([k, id]) => {
      $(id).classList.toggle('is-on', k === m);
      $(id).setAttribute('aria-pressed', String(k === m));
    });
    update();
  }
  $('gm-m-from').onclick = () => setMode('from');
  $('gm-m-to').onclick = () => setMode('to');
  $('gm-here').onclick = () => {
    pts.from = null;
    if (mk.from) { map.removeLayer(mk.from); mk.from = null; }
    setMode('to'); drawRoute();
  };

  /** Drops (or moves) a pin and looks up the place's name. */
  function place(key, p) {
    pts[key] = { p, name: null };
    if (!mk[key]) {
      mk[key] = L.marker(p, { draggable: true, icon: L.divIcon({ className: '', html: `<div class="gm-pin gm-pin--${key}"></div>`, iconSize: [26, 26], iconAnchor: [13, 30] }) }).addTo(map);
      mk[key].on('dragend', () => { const ll = mk[key].getLatLng(); place(key, [ll.lat, ll.lng]); });
    } else mk[key].setLatLng(p);
    if (key === 'from') setMode('to'); else update();
    drawRoute();
    nameOf(key, p);
  }

  async function nameOf(key, p) {
    try {
      const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${p[0]}&lon=${p[1]}`, { headers: { 'Accept-Language': 'en' } })).json();
      if (pts[key] && pts[key].p === p) {
        const a = r.address || {};
        const town = a.town || a.city || a.village || a.suburb || '';
        const first = r.name || a.road || town || 'Chosen place';
        pts[key].name = town && town !== first ? `${first}, ${town}` : first;
        update();
      }
    } catch { /* keep the coordinates */ }
  }

  async function drawRoute() {
    const a = pts.from ? pts.from.p : me, b = pts.to && pts.to.p;
    const n = ++seq;
    if (line) { map.removeLayer(line); line = null; }
    if (!a || !b) return;
    try {
      const d = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`)).json();
      if (n !== seq || d.code !== 'Ok') return;
      line = L.polyline(d.routes[0].geometry.coordinates.map(([x, y]) => [y, x]), { color: '#2563EB', weight: 5, opacity: 0.85 }).addTo(map);
      map.fitBounds(line.getBounds().pad(0.15));
      pts.km = (d.routes[0].distance / 1000).toFixed(1);
      pts.min = Math.round((d.routes[0].duration * 1.25) / 60);
      update();
    } catch { /* route preview only */ }
  }

  const label = (pt) => pt.name || `${pt.p[0].toFixed(5)}, ${pt.p[1].toFixed(5)}`;
  function update() {
    const here = !pts.from;
    $('gm-from-t').textContent = here ? 'My location' : label(pts.from);
    $('gm-here').hidden = here;
    const to = $('gm-to-t');
    to.textContent = pts.to ? label(pts.to) + (pts.km ? ` · ${pts.km} km, about ${pts.min} min` : '') : 'Tap the map to choose where you go';
    to.classList.toggle('muted', !pts.to);
    $('gm-go').disabled = !pts.to;
    $('gm-go').lastChild.textContent = phone && here ? 'Navigate in Google Maps' : 'Open in Google Maps';
    $('gm-hint').textContent = mode === 'from' ? 'Tap the map where you start.'
      : !pts.to ? 'Tap the map where you are going. You can drag the pins.'
        : !phone ? 'Google Maps on a computer shows the directions; the LifeRoute extension then watches that route.'
          : here ? 'Google Maps starts turn-by-turn navigation from where you are.'
            : 'Google Maps only navigates from where you are: from another start it shows the route as a preview.';
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    if (!pts.to) return;
    const ll = (pt) => `${pt.p[0].toFixed(6)},${pt.p[1].toFixed(6)}`;
    let url = `https://www.google.com/maps/dir/?api=1&destination=${ll(pts.to)}&travelmode=driving`;
    if (pts.from) url += `&origin=${ll(pts.from)}`;
    else if (phone) url += '&dir_action=navigate';
    // phones: same tab, which Android hands straight to the Google Maps app; computers: a new tab
    if (phone) location.href = url; else window.open(url, '_blank', 'noopener');
  };
})();
