/*
 * Emergency driver sign-in.
 *
 * The vehicle ID and PIN are checked by the LifeRoute live service (Oracle
 * database, PIN stored only as a salted SHA-256 hash, 5 wrong PINs lock the
 * vehicle for a minute). It returns a random token valid for one 8-hour shift;
 * only signed-in crews can share positions and see police units and routes.
 * The vehicle QR code fills in the vehicle ID (signed with a demo secret).
 * If the live service cannot be reached, a local check lets the demo run
 * without sharing positions.
 */
window.LR = window.LR || {};

LR.auth = (() => {
  const DEMO_SECRET = 'liferoute-demo-2027';
  const SHIFT_MS = 8 * 60 * 60 * 1000;
  const MAX_TRIES = 5, LOCK_MS = 60 * 1000;
  let tries = 0, lockedUntil = 0;

  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function signature(id) {
    return (await sha256(`${id}|${DEMO_SECRET}`)).slice(0, 16);
  }

  /** Text stored in a vehicle's QR code. */
  async function qrPayload(id) {
    return `LIFEROUTE|${id}|${await signature(id)}`;
  }

  /** Check a scanned QR code; returns the vehicle ID or throws. */
  async function verifyQr(text) {
    const [tag, id, sig] = String(text).trim().split('|');
    if (tag !== 'LIFEROUTE' || !id || !sig) throw new Error('This is not a LifeRoute vehicle code.');
    if (sig !== (await signature(id))) throw new Error('This vehicle code is not genuine.');
    if (!LR.data.fleet.some((v) => v.id === id)) throw new Error('This vehicle is not registered.');
    return id;
  }

  async function signIn(id, pin, viaQr) {
    id = String(id).trim().toUpperCase();
    try {
      const res = await fetch(`${LR.bus.API}/signin`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, pin: String(pin) }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(out.error || 'Sign-in failed.'), { fromServer: true });
      const vehicle = LR.data.fleet.find((v) => v.id === out.id);
      const session = { id: out.id, service: out.service, kind: out.kind, token: out.token, viaQr: !!viaQr,
        exp: Date.now() + (out.hours || 8) * 3600 * 1000, start: vehicle?.start };
      sessionStorage.setItem('lr-session', JSON.stringify(session));
      return session;
    } catch (e) {
      if (e.fromServer) throw e;
      LR.ui.toast('Live service unreachable: signed in on this device only (position not shared).');
    }
    if (Date.now() < lockedUntil) {
      throw new Error(`Too many wrong PINs. Try again in ${Math.ceil((lockedUntil - Date.now()) / 1000)} s.`);
    }
    const vehicle = LR.data.fleet.find((v) => v.id === String(id).trim().toUpperCase());
    const expected = await sha256(`${LR.data.demoPin}|salt`);
    if (!vehicle || (await sha256(`${pin}|salt`)) !== expected) {
      tries += 1;
      if (tries >= MAX_TRIES) { lockedUntil = Date.now() + LOCK_MS; tries = 0; }
      throw new Error('Vehicle ID or PIN not recognised.');
    }
    tries = 0;
    const session = { id: vehicle.id, service: vehicle.service, kind: vehicle.kind, viaQr: !!viaQr, exp: Date.now() + SHIFT_MS };
    sessionStorage.setItem('lr-session', JSON.stringify(session));
    return session;
  }

  function session() {
    try {
      const s = JSON.parse(sessionStorage.getItem('lr-session') || 'null');
      return s && s.exp > Date.now() ? s : null;
    } catch { return null; }
  }

  function signOut() { sessionStorage.removeItem('lr-session'); }

  return { qrPayload, verifyQr, signIn, session, signOut };
})();
