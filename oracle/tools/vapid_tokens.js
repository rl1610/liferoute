// Renew the LifeRoute phone-alert sender tokens (VAPID) — run on the developer's computer:
//   cd oracle/tools && npm install oracledb && node vapid_tokens.js
// The private key stays in C:/Users/User/.oci/liferoute_vapid_private.pem (create it with vapid_keys.js).
// Signs VAPID tokens (ES256 JWT) for the next 400 days, two per day, and loads them into lr_vapid.
// The private key never leaves this computer; nothing secret is printed.
const crypto = require('crypto'); const fs = require('fs'); const { connect, oracledb } = require('./dbconn');   // reads credentials from ~/.oci, never prints them
const priv = crypto.createPrivateKey(fs.readFileSync('C:/Users/User/.oci/liferoute_vapid_private.pem'));
const AUDS = ['https://fcm.googleapis.com', 'https://updates.push.services.mozilla.com', 'https://web.push.apple.com'];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const rows = [];
const start = Math.floor(Date.now() / 1000);
for (const aud of AUDS) for (let k = 1; k <= 800; k++) {
  const exp = start + k * 12 * 3600;
  const head = b64({ typ: 'JWT', alg: 'ES256' }) + '.' + b64({ aud, exp, sub: 'https://rl1610.github.io/liferoute/' });
  const sig = crypto.sign('sha256', Buffer.from(head), { key: priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  rows.push({ aud, exp: new Date(exp * 1000).toISOString().slice(0, 19).replace('T', ' '), jwt: head + '.' + sig });
}
(async () => {
  const c = await connect();
  await c.execute('DELETE FROM lr_vapid');
  await c.executeMany('INSERT INTO lr_vapid (aud, exp, jwt) VALUES (:aud, TO_TIMESTAMP(:exp, \'YYYY-MM-DD HH24:MI:SS\'), :jwt)', rows,
    { bindDefs: { aud: { type: oracledb.STRING, maxSize: 100 }, exp: { type: oracledb.STRING, maxSize: 20 }, jwt: { type: oracledb.STRING, maxSize: 1000 } } });
  await c.commit();
  const r = await c.execute(`SELECT aud, COUNT(*) n, MIN(exp) first_exp, MAX(exp) last_exp FROM lr_vapid GROUP BY aud ORDER BY aud`);
  r.rows.forEach((x) => console.log(x.AUD, x.N, 'tokens, valid until', x.LAST_EXP.toISOString().slice(0, 10)));
  const t = await c.execute(`SELECT TO_CHAR(SYS_EXTRACT_UTC(SYSTIMESTAMP),'YYYY-MM-DD HH24:MI') now_utc, (SELECT TO_CHAR(MIN(exp),'YYYY-MM-DD HH24:MI') FROM lr_vapid) first_exp, (SELECT COUNT(*) FROM lr_vapid WHERE aud='https://fcm.googleapis.com' AND exp > SYS_EXTRACT_UTC(SYSTIMESTAMP) + INTERVAL '1' HOUR AND exp < SYS_EXTRACT_UTC(SYSTIMESTAMP) + INTERVAL '23' HOUR) usable FROM dual`);
  console.log('UTC now', t.rows[0].NOW_UTC, '| first token expires (UTC)', t.rows[0].FIRST_EXP, '| tokens usable right now', t.rows[0].USABLE);
  await c.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
