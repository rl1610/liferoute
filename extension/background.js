/*
 * LifeRoute extension service worker.
 *  - fetches the live emergency vehicles from the LifeRoute live service (Oracle Cloud);
 *  - computes the driver's road route between the Google Maps waypoints (OSRM);
 *  - speaks alerts with chrome.tts (works without clicking on the page).
 * Drivers get no police vehicles, unit IDs or destinations: only position and
 * the next few km of each emergency vehicle's route.
 */
const LIVE = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute/live';
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const routeCache = new Map();

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'speak' && msg.text) {
    chrome.tts.stop();
    chrome.tts.speak(msg.text, { lang: 'en-GB', rate: 1.0 });
    return false;
  }
  if (msg?.type === 'live') {
    fetch(LIVE, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => reply({ ok: true, ts: Date.now(), vehicles: d.vehicles || [], obstructions: d.obstructions || [] }))
      .catch((e) => reply({ ok: false, error: e.message }));
    return true;   // async reply
  }
  if (msg?.type === 'route' && Array.isArray(msg.points) && msg.points.length >= 2) {
    const key = JSON.stringify(msg.points);
    if (routeCache.has(key)) { reply({ ok: true, line: routeCache.get(key) }); return false; }
    const coords = msg.points.map(([lat, lng]) => `${lng},${lat}`).join(';');
    fetch(`${OSRM}${coords}?overview=full&geometries=geojson`)
      .then((r) => r.json())
      .then((d) => {
        if (d.code !== 'Ok') throw new Error(d.code);
        const line = d.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        routeCache.set(key, line);
        reply({ ok: true, line });
      })
      .catch((e) => reply({ ok: false, error: e.message }));
    return true;
  }
  return false;
});
