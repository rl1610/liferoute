/*
 * Civilian: choose where you start and where you go, then open the trip in
 * Google Maps. On a phone, starting from "My location" opens Google Maps
 * turn-by-turn navigation (Google only navigates from your own position; a
 * trip from another place opens as a route preview). On a computer it opens
 * the directions, which the LifeRoute extension reads.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('gm-trip');
  if (!form) return;
  const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const paint = () => window.lucide && lucide.createIcons();
  const pick = { from: null, to: null };     // from: null = my location

  $('gm-open').onclick = () => {
    form.hidden = !form.hidden;
    $('gm-open').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) { update(); $('gm-to').focus(); }
  };

  function update() {
    const here = !pick.from;
    $('gm-here').classList.toggle('is-on', here);
    $('gm-here').setAttribute('aria-pressed', String(here));
    $('gm-go').disabled = !pick.to || (!here && !pick.from);
    const nav = phone && here;
    $('gm-go').lastChild.textContent = nav ? 'Navigate in Google Maps' : 'Open in Google Maps';
    $('gm-hint').textContent = !phone
      ? 'Google Maps on a computer shows the directions; the LifeRoute extension then watches that route.'
      : here ? 'Google Maps starts turn-by-turn navigation from where you are.'
        : 'Google Maps only navigates from where you are: from another place it shows the route as a preview. Choose My location to drive it.';
  }

  function search(input, out, key) {
    let t = null;
    input.addEventListener('input', () => {
      pick[key] = null; update();
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 3) { out.innerHTML = ''; return; }
      t = setTimeout(async () => {
        try {
          const list = await (await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=mu&limit=5&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'en' } })).json();
          out.innerHTML = list.map((r, i) => `<button type="button" class="result" data-i="${i}"><i data-lucide="map-pin"></i><span class="body-md">${esc(r.display_name.split(',').slice(0, 3).join(','))}</span></button>`).join('')
            || '<p class="body-md muted">No places found</p>';
          paint();
          out.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => {
            const r = list[Number(b.dataset.i)];
            pick[key] = { name: r.display_name.split(',')[0], q: `${r.display_name.split(',')[0].trim()}, Mauritius`, p: [Number(r.lat), Number(r.lon)] };
            input.value = pick[key].name; out.innerHTML = '';
            update();
          });
        } catch { out.innerHTML = '<p class="body-md muted">Search is unavailable right now.</p>'; }
      }, 450);
    });
  }
  search($('gm-from'), $('gm-from-r'), 'from');
  search($('gm-to'), $('gm-to-r'), 'to');
  // an empty "From" means my location
  $('gm-from').addEventListener('input', () => { if (!$('gm-from').value.trim()) { pick.from = null; update(); } });
  $('gm-here').onclick = () => { pick.from = null; $('gm-from').value = ''; $('gm-from-r').innerHTML = ''; update(); };

  form.onsubmit = (e) => {
    e.preventDefault();
    if (!pick.to) return;
    const q = (p) => encodeURIComponent(p.q);
    let url = `https://www.google.com/maps/dir/?api=1&destination=${q(pick.to)}&travelmode=driving`;
    if (pick.from) url += `&origin=${q(pick.from)}`;
    else if (phone) url += '&dir_action=navigate';
    window.open(url, '_blank', 'noopener');
  };
  update();
})();
