/*
 * LifeRoute trip picker: works like Google Maps directions.
 *
 *  - "Your location" (start) and "Choose destination" boxes, with search
 *    (OpenStreetMap / Nominatim, Mauritius), a swap button and suggestions
 *    ("Your location", "Choose on map", matching places).
 *  - Tap the map to set the destination (or the start, after "Choose on
 *    map" from the start box); pins can be dragged.
 *  - Locate button (centre on me), the route drawn with its time and distance
 *    (OSRM, + 25 % for usual traffic).
 *
 * TripMap.create(container, { onChange(trip), height }) -> { trip(), invalidate() }
 *   trip(): { from: null (= my location) | {p, name}, to: null | {p, name}, me: [lat,lng] | null,
 *             route: null | { line (<= 300 pts), full, duration (s), km } }
 */
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const paint = () => window.lucide && lucide.createIcons();
  const short = (r) => {
    const a = r.address || {};
    const town = a.town || a.city || a.village || a.suburb || '';
    const first = r.name || a.road || town || r.display_name?.split(',')[0] || 'Chosen place';
    return town && town !== first ? `${first}, ${town}` : first;
  };

  function create(root, opts = {}) {
    const st = { from: null, to: null, me: null, route: null, active: 'to', seq: 0 };
    root.classList.add('tp');
    root.innerHTML = `
      <div class="tp__box">
        <div class="tp__fields">
          <label class="tp__row"><span class="tp__dot tp__dot--from" aria-hidden="true"></span>
            <input class="tp__in" data-k="from" placeholder="Your location" autocomplete="off" aria-label="Start: your location or search a place"></label>
          <label class="tp__row"><span class="tp__dot tp__dot--to" aria-hidden="true"></span>
            <input class="tp__in" data-k="to" placeholder="Choose destination" autocomplete="off" aria-label="Destination: search a place or tap the map"></label>
        </div>
        <button type="button" class="tp__swap" aria-label="Swap start and destination"><i data-lucide="arrow-up-down"></i></button>
      </div>
      <div class="tp__list" role="listbox" hidden></div>
      <div class="tp__mapwrap">
        <div class="tp__map" style="height:${opts.height || 300}px"></div>
        <div class="tp__hint body-md"></div>
        <button type="button" class="tp__locate" aria-label="Show my location"><i data-lucide="locate-fixed"></i></button>
      </div>
      <div class="tp__sum body-md"></div>`;
    paint();
    const $ = (s) => root.querySelector(s);
    const inp = { from: $('[data-k="from"]'), to: $('[data-k="to"]') };
    const list = $('.tp__list');

    // ---------------------------------------------------------------- map
    const map = L.map($('.tp__map'), { zoomControl: false }).setView([-20.24, 57.55], 10);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    const pins = {};
    let meMk = null, line = null;
    const pinIcon = (k) => L.divIcon({ className: '', html: `<div class="tp__pin tp__pin--${k}"></div>`, iconSize: [26, 26], iconAnchor: [13, 30] });
    map.on('click', (e) => {
      // like Google Maps: with suggestions open (or the keyboard up), a tap on the map only closes them
      if (!list.hidden || document.activeElement === inp.from || document.activeElement === inp.to) {
        closeList(); inp.from.blur(); inp.to.blur(); inp.from.value = label('from'); inp.to.value = label('to');
        return;
      }
      set(st.active, { p: [e.latlng.lat, e.latlng.lng], name: null }, true);
      if (st.active === 'from') setActive('to');
    });

    function locate(thenSetFrom) {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition((p) => {
        st.me = [p.coords.latitude, p.coords.longitude];
        if (!meMk) meMk = L.marker(st.me, { interactive: false, icon: L.divIcon({ className: '', html: '<div class="tp__me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }).addTo(map);
        else meMk.setLatLng(st.me);
        if (thenSetFrom) set('from', null);
        if (!st.to && !st.from) map.setView(st.me, 15);
        route();
      }, () => { if (thenSetFrom) hint('Location is off: allow it, or search your start.'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 });
    }
    $('.tp__locate').onclick = () => { if (st.me) map.setView(st.me, 16); locate(false); };

    // ---------------------------------------------------------------- fields
    function setActive(k) { st.active = k; hint(); }
    function hint(text) {
      const t = text || (st.active === 'from' ? 'Tap the map where you start' : st.route ? '' : st.to ? 'Drag the pins or tap to change the destination' : 'Search above, or tap the map where you are going');
      $('.tp__hint').textContent = t;
      $('.tp__hint').hidden = !t;          // out of the way once the route is shown
    }
    function label(k) {
      const v = st[k];
      if (k === 'from' && !v) return '';
      return v ? (v.name || `${v.p[0].toFixed(5)}, ${v.p[1].toFixed(5)}`) : '';
    }
    /** Sets the start (null = my location) or destination, and its pin. */
    function set(k, v, lookUpName) {
      st[k] = v;
      if (pins[k]) { map.removeLayer(pins[k]); delete pins[k]; }
      if (v) {
        pins[k] = L.marker(v.p, { draggable: true, icon: pinIcon(k) }).addTo(map);
        pins[k].on('dragend', () => { const ll = pins[k].getLatLng(); set(k, { p: [ll.lat, ll.lng], name: null }, true); });
        if (lookUpName) nameOf(k, v);
      }
      inp[k].value = label(k);
      route();
    }
    function nameOf(k, v) {
      fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${v.p[0]}&lon=${v.p[1]}&addressdetails=1`, { headers: { 'Accept-Language': 'en' } })
        .then((r) => r.json()).then((r) => { if (st[k] === v) { v.name = short(r); inp[k].value = label(k); changed(); } }).catch(() => {});
    }
    function closeList() { list.hidden = true; list.innerHTML = ''; }
    function showList(k, results) {
      const items = [];
      if (k === 'from') items.push({ act: 'me', icon: 'locate-fixed', text: 'Your location' });
      items.push({ act: 'map', icon: 'map-pin', text: 'Choose on map' });
      (results || []).forEach((r, i) => items.push({ act: 'r', i, icon: 'map-pin', text: r.display_name.split(',').slice(0, 3).join(','), r }));
      list.innerHTML = items.map((x, j) => `<button type="button" class="tp__item" data-j="${j}"><i data-lucide="${x.icon}"></i><span>${esc(x.text)}</span></button>`).join('')
        + (results && !results.length ? '<p class="tp__none body-md">No places found</p>' : '');
      list.hidden = false;
      paint();
      // keep the keyboard up until the choice is made (otherwise the page jumps under the finger)
      list.querySelectorAll('[data-j]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); });
      list.querySelectorAll('[data-j]').forEach((b) => b.onclick = () => {
        const x = items[Number(b.dataset.j)];
        closeList(); inp[k].blur();
        if (x.act === 'me') { set('from', null); if (!st.me) locate(true); setActive('to'); }
        else if (x.act === 'map') { setActive(k); inp[k].value = label(k); }
        else {
          set(k, { p: [Number(x.r.lat), Number(x.r.lon)], name: short(x.r) });
          if (!st.route) map.setView(st[k].p, 15);
          setActive('to');
        }
      });
    }
    let searchT = null;
    for (const k of ['from', 'to']) {
      inp[k].addEventListener('focus', () => {
        inp[k].select(); showList(k, null);
        // phones: bring the boxes to the top so the suggestions show above the keyboard
        if (matchMedia('(max-width: 700px)').matches) setTimeout(() => root.scrollIntoView({ block: 'start', behavior: 'smooth' }), 350);
      });
      inp[k].addEventListener('input', () => {
        clearTimeout(searchT);
        const q = inp[k].value.trim();
        if (q.length < 3) { showList(k, null); return; }
        searchT = setTimeout(async () => {
          try {
            const r = await (await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=mu&limit=5&addressdetails=1&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'en' } })).json();
            if (inp[k].value.trim() === q) showList(k, r);     // still what the person typed
          } catch { showList(k, []); }
        }, 400);
      });
      inp[k].addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeList(); inp[k].value = label(k); inp[k].blur(); } if (e.key === 'Enter') e.preventDefault(); });
      inp[k].addEventListener('blur', () => setTimeout(() => { if (!root.contains(document.activeElement)) { closeList(); inp[k].value = label(k); } }, 250));
    }
    $('.tp__swap').onclick = () => {
      const a = st.from || (st.me ? { p: st.me, name: 'Your location' } : null);
      const b = st.to;
      if (!b) return;
      set('to', a); set('from', b);
    };

    // ---------------------------------------------------------------- route
    async function route() {
      const n = ++st.seq;
      if (line) { map.removeLayer(line); line = null; }
      st.route = null;
      changed();
      const a = st.from ? st.from.p : st.me, b = st.to && st.to.p;
      if (!a || !b) return;
      try {
        const d = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`)).json();
        if (n !== st.seq || d.code !== 'Ok') return;
        const full = d.routes[0].geometry.coordinates.map(([x, y]) => [y, x]);
        const step = Math.max(1, Math.ceil(full.length / 300));
        st.route = {
          full, line: full.filter((_, i) => i % step === 0 || i === full.length - 1),
          duration: Math.max(60, Math.round(d.routes[0].duration * 1.25)), km: (d.routes[0].distance / 1000).toFixed(1),
        };
        line = L.polyline(full, { color: '#1A73E8', weight: 6, opacity: 0.9 }).addTo(map);
        map.fitBounds(line.getBounds().pad(0.15));
        changed();
      } catch { /* no route: the pins stay */ }
    }
    function changed() {
      const r = st.route;
      $('.tp__sum').innerHTML = r ? `<b class="tp__time">${Math.round(r.duration / 60)} min</b> <span class="muted">(${r.km} km) · usual traffic</span>`
        : st.to && !st.from && !st.me ? '<span class="muted">Waiting for your location…</span>' : '';
      hint();
      opts.onChange && opts.onChange(api.trip());
    }

    const api = {
      trip: () => ({ from: st.from, to: st.to, me: st.me, route: st.route }),
      invalidate: () => map.invalidateSize(),
    };
    hint();
    locate(false);
    return api;
  }

  window.TripMap = { create };
})();
