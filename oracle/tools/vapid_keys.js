// Creates the LifeRoute VAPID key pair (once) and prints only the PUBLIC key.
const crypto = require('crypto'); const fs = require('fs');
const KEY = 'C:/Users/User/.oci/liferoute_vapid_private.pem';
if (!fs.existsSync(KEY)) {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  fs.writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log('new key pair created');
}
const priv = crypto.createPrivateKey(fs.readFileSync(KEY));
const jwk = crypto.createPublicKey(priv).export({ format: 'jwk' });
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
console.log('PUBLIC', raw.toString('base64url'));
