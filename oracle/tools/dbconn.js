// Shared helper: connects to SpyTrash ADB using ~/.oci files. Never prints secrets.
const fs = require("fs");
const path = require("path");
const oracledb = require("oracledb");
const env = Object.fromEntries(
  fs.readFileSync("C:/Users/User/.oci/spytrash_db.env", "utf8").split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()])
);
const CONNECT = "(description= (retry_count=20)(retry_delay=3)(address=(protocol=tcps)(port=1522)(host=adb.uk-london-1.oraclecloud.com))(connect_data=(service_name=ga0fb18922eafd0_spytrashdb_low.adb.oraclecloud.com))(security=(ssl_server_dn_match=yes)))";
oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
exports.oracledb = oracledb;
exports.connect = () => oracledb.getConnection({
  user: env.DB_USER, password: env.DB_PASSWORD, connectString: CONNECT,
  walletLocation: "C:/Users/User/.oci/wallet", walletPassword: env.WALLET_PASSWORD,
});
