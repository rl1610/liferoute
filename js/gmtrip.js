/*
 * Civilian (home page): choose the trip like in Google Maps (js/tripmap.js),
 * then open it in Google Maps. On a phone, from "Your location", it opens
 * turn-by-turn navigation (Google only navigates from your own position; from
 * another start it shows the route). On a computer it opens the directions,
 * which the LifeRoute extension reads.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('gm-trip');
  if (!form || !window.TripMap) return;
  const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  let picker = null;

  $('gm-open').onclick = () => {
    form.hidden = !form.hidden;
    $('gm-open').setAttribute('aria-expanded', String(!form.hidden));
    if (form.hidden) return;
    if (!picker) picker = TripMap.create($('gm-picker'), { onChange: update, height: 300 });
    setTimeout(() => picker.invalidate(), 60);
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  function update(t) {
    const here = !t.from;
    $('gm-go').disabled = !t.to;
    $('gm-go').lastChild.textContent = phone && here ? 'Navigate in Google Maps' : 'Open in Google Maps';
    $('gm-hint').textContent = !t.to ? ''
      : !phone ? 'Google Maps on a computer shows the directions; the LifeRoute extension then watches that route.'
        : here ? 'Google Maps starts turn-by-turn navigation from where you are. For spoken LifeRoute alerts while you drive, use the phone page.'
          : 'Google Maps only navigates from where you are: from another start it shows the route as a preview.';
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    const t = picker && picker.trip();
    if (!t || !t.to) return;
    const ll = (v) => `${v.p[0].toFixed(6)},${v.p[1].toFixed(6)}`;
    let url = `https://www.google.com/maps/dir/?api=1&destination=${ll(t.to)}&travelmode=driving`;
    if (t.from) url += `&origin=${ll(t.from)}`;
    else if (phone) url += '&dir_action=navigate';
    // phones: same tab, which Android hands straight to the Google Maps app; computers: a new tab
    if (phone) location.href = url; else window.open(url, '_blank', 'noopener');
  };
})();
