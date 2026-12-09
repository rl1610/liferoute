/*
 * Emergency driver sign-in (prototype).
 *
 * Two factors: the vehicle's signed QR code (something the crew has) and the
 * driver's PIN (something they know). PINs are only compared as SHA-256 hashes;
 * repeated wrong PINs lock sign-in; sessions expire after one shift.
 *
 * Production design (see docs): QR codes signed with the dispatch centre's
 * private key (ECDSA) and verified with its public key, PIN checked on the
 * server, short-lived tokens over TLS, and the device bound to the vehicle.
 * The prototype signs QR codes with a demo secret so it runs without a server.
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
