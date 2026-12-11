-- =====================================================================
-- LifeRoute — live service (Oracle Autonomous Database + ORDS)
--
-- Lets an emergency vehicle on one phone warn civilian drivers on other
-- phones. Emergency crews sign in (vehicle ID + PIN, checked here, never in
-- the browser), then send their GPS position and the next few km of their
-- route every 2 seconds. Drivers' phones poll the live list.
--
--   POST /ords/admin/liferoute/signin       {"id","pin"}            -> {"token","id","kind","service","expires"}
--   POST /ords/admin/liferoute/position     {"token","p":[lat,lng],"heading","pace","ahead":[[lat,lng]..],
--                                             "line":[[lat,lng]..] (optional), "dest","eta"}
--   POST /ords/admin/liferoute/stop         {"token"}
--   POST /ords/admin/liferoute/obstruction  {"token","type","label","lat","lng","source"}
--   GET  /ords/admin/liferoute/live[?token=] -> {"ts","vehicles":[..],"obstructions":[..]}
--
-- Privacy: without a crew token the live list has no destinations, no full
-- routes and no unit IDs — only what a driver needs (all emergency vehicles,
-- police included, so drivers can give way to them).
-- Each statement ends with a line containing only "/".
-- =====================================================================

CREATE TABLE IF NOT EXISTS lr_units (
  id        VARCHAR2(20) PRIMARY KEY,
  kind      VARCHAR2(20) NOT NULL,
  service   VARCHAR2(60) NOT NULL,
  pin_hash  RAW(32) NOT NULL
)
/

CREATE TABLE IF NOT EXISTS lr_tokens (
  token    VARCHAR2(64) PRIMARY KEY,
  unit_id  VARCHAR2(20) NOT NULL,
  expires  TIMESTAMP NOT NULL
)
/

CREATE TABLE IF NOT EXISTS lr_signin_fail (
  unit_id  VARCHAR2(20),
  at       TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

CREATE TABLE IF NOT EXISTS lr_live (
  unit_id  VARCHAR2(20) PRIMARY KEY,
  lat      NUMBER(9,6) NOT NULL,
  lng      NUMBER(9,6) NOT NULL,
  heading  NUMBER(5,1),
  ahead    CLOB CHECK (ahead IS JSON),
  line     CLOB CHECK (line IS JSON),
  dest     VARCHAR2(100),
  eta      NUMBER,
  updated  TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

-- average speed of the vehicle over its remaining route (m/s), so drivers can be told how many minutes away it is
DECLARE n PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_LIVE' AND column_name = 'PACE';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_live ADD (pace NUMBER(6,2))'; END IF;
  EXECUTE IMMEDIATE 'ALTER TABLE lr_live MODIFY (unit_id VARCHAR2(30))';   -- unit + session
  -- traffic along the route ahead: [[point index, level 1-3], ...] from the road cameras
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_LIVE' AND column_name = 'JAMS';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_live ADD (jams VARCHAR2(4000))'; END IF;
END;
/

CREATE TABLE IF NOT EXISTS lr_obs (
  id       VARCHAR2(40) PRIMARY KEY,
  type     VARCHAR2(20),
  label    VARCHAR2(120),
  lat      NUMBER(9,6),
  lng      NUMBER(9,6),
  source   VARCHAR2(60),
  created  TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

-- demo fleet: every demo vehicle uses PIN 2468 (stored only as a salted SHA-256 hash)
MERGE INTO lr_units u
USING (
  SELECT 'AMB-0147' id, 'ambulance' kind, 'SAMU ambulance' service FROM dual UNION ALL
  SELECT 'AMB-0210', 'ambulance', 'SAMU ambulance' FROM dual UNION ALL
  SELECT 'FIRE-0032', 'fire', 'Fire and Rescue Service' FROM dual UNION ALL
  SELECT 'POL-0581', 'police', 'Police' FROM dual
) s ON (u.id = s.id)
WHEN NOT MATCHED THEN INSERT (id, kind, service, pin_hash)
  VALUES (s.id, s.kind, s.service,
          STANDARD_HASH(s.id || '|2468|liferoute', 'SHA256'))
/

COMMIT
/

CREATE OR REPLACE PACKAGE liferoute_live AUTHID DEFINER AS
  PROCEDURE signin(p_body BLOB);
  PROCEDURE position(p_body BLOB);
  PROCEDURE stop(p_body BLOB);
  PROCEDURE obstruction(p_body BLOB);
  PROCEDURE live(p_token VARCHAR2);
END liferoute_live;
/

CREATE OR REPLACE PACKAGE BODY liferoute_live AS

  c_max_body CONSTANT PLS_INTEGER := 200000;

  PROCEDURE fail(p_status PLS_INTEGER, p_msg VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(-20000 - p_status, p_msg);
  END fail;

  PROCEDURE send(p_status PLS_INTEGER, p_json CLOB) IS
    l_len PLS_INTEGER := NVL(DBMS_LOB.GETLENGTH(p_json), 0);
    l_pos PLS_INTEGER := 1;
  BEGIN
    OWA_UTIL.STATUS_LINE(p_status, NULL, FALSE);
    OWA_UTIL.MIME_HEADER('application/json', FALSE, 'UTF-8');
    HTP.P('Cache-Control: no-store');
    OWA_UTIL.HTTP_HEADER_CLOSE;
    WHILE l_pos <= l_len LOOP
      HTP.PRN(DBMS_LOB.SUBSTR(p_json, 8000, l_pos));
      l_pos := l_pos + 8000;
    END LOOP;
  END send;

  PROCEDURE send_error IS
    l_msg VARCHAR2(4000) := REGEXP_SUBSTR(SQLERRM, '^[^' || CHR(10) || ']*');
    l_out JSON_OBJECT_T := JSON_OBJECT_T();
  BEGIN
    IF SQLCODE BETWEEN -20599 AND -20400 THEN
      l_out.put('error', REGEXP_REPLACE(l_msg, '^ORA-[0-9]+: ', ''));
      send(-SQLCODE - 20000, l_out.to_clob);
    ELSE
      l_out.put('error', 'Server error: ' || l_msg);
      send(500, l_out.to_clob);
    END IF;
  END send_error;

  FUNCTION body_json(p_body BLOB) RETURN JSON_OBJECT_T IS
  BEGIN
    IF p_body IS NULL OR DBMS_LOB.GETLENGTH(p_body) = 0 THEN fail(400, 'Empty request.'); END IF;
    IF DBMS_LOB.GETLENGTH(p_body) > c_max_body THEN fail(413, 'Request too large.'); END IF;
    BEGIN
      RETURN JSON_OBJECT_T.parse(p_body);
    EXCEPTION WHEN OTHERS THEN
      fail(400, 'The request is not valid JSON.');
    END;
  END body_json;

  /** Unit ID for a valid crew token, or an error. */
  FUNCTION unit_for(p_token VARCHAR2) RETURN VARCHAR2 IS
    l_id lr_tokens.unit_id%TYPE;
  BEGIN
    SELECT unit_id INTO l_id FROM lr_tokens
     WHERE token = p_token AND expires > SYSTIMESTAMP;
    RETURN l_id;
  EXCEPTION WHEN NO_DATA_FOUND THEN
    fail(401, 'Your session has expired. Sign in again.');
  END unit_for;

  /** Clean a list of [lat,lng] points: numbers only, at most p_max points. */
  FUNCTION clean_line(p_arr JSON_ARRAY_T, p_max PLS_INTEGER) RETURN CLOB IS
    l_out JSON_ARRAY_T := JSON_ARRAY_T();
    l_pt  JSON_ARRAY_T;
    l_new JSON_ARRAY_T;
  BEGIN
    IF p_arr IS NULL THEN RETURN NULL; END IF;
    FOR i IN 0 .. LEAST(p_arr.get_size, p_max) - 1 LOOP
      l_pt := TREAT(p_arr.get(i) AS JSON_ARRAY_T);
      l_new := JSON_ARRAY_T();
      l_new.append(ROUND(l_pt.get_number(0), 5));
      l_new.append(ROUND(l_pt.get_number(1), 5));
      l_out.append(l_new);
    END LOOP;
    RETURN l_out.to_clob;
  EXCEPTION WHEN OTHERS THEN
    fail(400, 'Route points must be [lat, lng] numbers.');
  END clean_line;

  PROCEDURE signin(p_body BLOB) IS
    l_in    JSON_OBJECT_T;
    l_id    VARCHAR2(20);
    l_pin   VARCHAR2(20);
    l_unit  lr_units%ROWTYPE;
    l_fails PLS_INTEGER;
    l_token VARCHAR2(64);
    l_out   JSON_OBJECT_T := JSON_OBJECT_T();
  BEGIN
    l_in := body_json(p_body);
    l_id := UPPER(TRIM(SUBSTR(l_in.get_string('id'), 1, 20)));
    l_pin := SUBSTR(l_in.get_string('pin'), 1, 20);
    SELECT COUNT(*) INTO l_fails FROM lr_signin_fail
     WHERE unit_id = l_id AND at > SYSTIMESTAMP - INTERVAL '1' MINUTE;
    IF l_fails >= 5 THEN fail(429, 'Too many wrong PINs. Try again in a minute.'); END IF;
    BEGIN
      SELECT * INTO l_unit FROM lr_units WHERE id = l_id;
    EXCEPTION WHEN NO_DATA_FOUND THEN l_unit.id := NULL;
    END;
    IF l_unit.id IS NULL OR l_pin IS NULL
       OR l_unit.pin_hash != DBMS_CRYPTO.HASH(UTL_RAW.CAST_TO_RAW(l_id || '|' || l_pin || '|liferoute'), DBMS_CRYPTO.HASH_SH256) THEN
      INSERT INTO lr_signin_fail (unit_id) VALUES (l_id);
      COMMIT;
      fail(401, 'Vehicle ID or PIN not recognised.');
    END IF;
    l_token := LOWER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(24)));
    DELETE FROM lr_tokens WHERE expires < SYSTIMESTAMP;
    DELETE FROM lr_signin_fail WHERE at < SYSTIMESTAMP - INTERVAL '1' HOUR;
    INSERT INTO lr_tokens (token, unit_id, expires) VALUES (l_token, l_id, SYSTIMESTAMP + INTERVAL '8' HOUR);
    COMMIT;
    l_out.put('token', l_token);
    l_out.put('id', l_unit.id);
    l_out.put('kind', l_unit.kind);
    l_out.put('service', l_unit.service);
    l_out.put('hours', 8);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END signin;

  /** Each signed-in session is its own live vehicle (several crews may demo the same unit). */
  FUNCTION live_key(p_token VARCHAR2) RETURN VARCHAR2 IS
  BEGIN
    RETURN unit_for(p_token) || '#' || SUBSTR(p_token, 1, 8);
  END live_key;

  PROCEDURE position(p_body BLOB) IS
    l_in    JSON_OBJECT_T;
    l_id    VARCHAR2(30);
    l_p     JSON_ARRAY_T;
    l_lat   NUMBER;
    l_lng   NUMBER;
    l_ahead CLOB;
    l_line  CLOB;
    l_head  NUMBER;
    l_dest  VARCHAR2(100);
    l_eta   NUMBER;
    l_pace  NUMBER;
    l_jams  VARCHAR2(4000);
    l_ja    JSON_ARRAY_T;
    l_jo    JSON_ARRAY_T := JSON_ARRAY_T();
    l_pair  JSON_ARRAY_T;
  BEGIN
    l_in := body_json(p_body);
    l_id := live_key(l_in.get_string('token'));
    l_p := l_in.get_array('p');
    IF l_p IS NULL THEN fail(400, 'Position missing.'); END IF;
    l_lat := l_p.get_number(0);
    l_lng := l_p.get_number(1);
    IF l_lat IS NULL OR l_lng IS NULL OR ABS(l_lat) > 90 OR ABS(l_lng) > 180 THEN fail(400, 'Invalid position.'); END IF;
    l_ahead := clean_line(l_in.get_array('ahead'), 400);
    IF l_in.has('line') THEN l_line := clean_line(l_in.get_array('line'), 4000); END IF;
    l_head := l_in.get_number('heading');
    l_dest := SUBSTR(l_in.get_string('dest'), 1, 100);
    l_eta := l_in.get_number('eta');
    l_pace := LEAST(60, GREATEST(0, NVL(l_in.get_number('pace'), 0)));
    l_ja := l_in.get_array('jams');
    IF l_ja IS NOT NULL THEN
      BEGIN
        FOR i IN 0 .. LEAST(l_ja.get_size, 150) - 1 LOOP
          l_pair := JSON_ARRAY_T();
          l_pair.append(TRUNC(TREAT(l_ja.get(i) AS JSON_ARRAY_T).get_number(0)));
          l_pair.append(LEAST(3, GREATEST(0, TRUNC(TREAT(l_ja.get(i) AS JSON_ARRAY_T).get_number(1)))));
          l_jo.append(l_pair);
        END LOOP;
        l_jams := SUBSTR(l_jo.to_string, 1, 4000);
      EXCEPTION WHEN OTHERS THEN l_jams := NULL;
      END;
    END IF;
    UPDATE lr_live SET lat = l_lat, lng = l_lng, heading = l_head, ahead = l_ahead,
           dest = l_dest, eta = l_eta, pace = l_pace, jams = l_jams, updated = SYSTIMESTAMP
     WHERE unit_id = l_id;
    IF SQL%ROWCOUNT = 0 THEN
      INSERT INTO lr_live (unit_id, lat, lng, heading, ahead, line, dest, eta, pace, jams)
      VALUES (l_id, l_lat, l_lng, l_head, l_ahead, l_line, l_dest, l_eta, l_pace, l_jams);
    ELSIF l_line IS NOT NULL THEN
      UPDATE lr_live SET line = l_line WHERE unit_id = l_id;
    END IF;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END position;

  PROCEDURE stop(p_body BLOB) IS
    l_id VARCHAR2(30);
  BEGIN
    l_id := live_key(body_json(p_body).get_string('token'));
    DELETE FROM lr_live WHERE unit_id = l_id;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END stop;

  PROCEDURE obstruction(p_body BLOB) IS
    l_in  JSON_OBJECT_T;
    l_id  VARCHAR2(20);
    l_oid VARCHAR2(40);
    l_typ VARCHAR2(20);
    l_lab VARCHAR2(120);
    l_lat NUMBER;
    l_lng NUMBER;
    l_src VARCHAR2(60);
  BEGIN
    l_in := body_json(p_body);
    l_id := unit_for(l_in.get_string('token'));
    l_oid := SUBSTR(l_in.get_string('id'), 1, 40);
    l_typ := SUBSTR(l_in.get_string('type'), 1, 20);
    l_lab := SUBSTR(l_in.get_string('label'), 1, 120);
    l_lat := l_in.get_number('lat');
    l_lng := l_in.get_number('lng');
    l_src := SUBSTR(NVL(l_in.get_string('source'), 'Crew ' || l_id), 1, 60);
    IF l_oid IS NULL OR l_lat IS NULL OR l_lng IS NULL THEN fail(400, 'Obstruction id and position are required.'); END IF;
    MERGE INTO lr_obs o USING (SELECT l_oid id FROM dual) s ON (o.id = s.id)
    WHEN NOT MATCHED THEN INSERT (id, type, label, lat, lng, source)
      VALUES (l_oid, l_typ, l_lab, l_lat, l_lng, l_src);
    DELETE FROM lr_obs WHERE created < SYSTIMESTAMP - INTERVAL '3' HOUR;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END obstruction;

  PROCEDURE live(p_token VARCHAR2) IS
    l_crew BOOLEAN := FALSE;
    l_me   VARCHAR2(20);
    l_out  JSON_OBJECT_T := JSON_OBJECT_T();
    l_list JSON_ARRAY_T := JSON_ARRAY_T();
    l_obs  JSON_ARRAY_T := JSON_ARRAY_T();
    l_v    JSON_OBJECT_T;
    l_p    JSON_ARRAY_T;
  BEGIN
    IF p_token IS NOT NULL THEN
      BEGIN
        SELECT unit_id INTO l_me FROM lr_tokens WHERE token = p_token AND expires > SYSTIMESTAMP;
        l_crew := TRUE;
      EXCEPTION WHEN NO_DATA_FOUND THEN NULL;
      END;
    END IF;
    FOR r IN (SELECT v.*, u.kind, u.service,
                     ROUND((CAST(SYSTIMESTAMP AS DATE) - CAST(v.updated AS DATE)) * 86400) age
                FROM lr_live v JOIN lr_units u ON u.id = REGEXP_SUBSTR(v.unit_id, '^[^#]+')
               WHERE v.updated > SYSTIMESTAMP - INTERVAL '20' SECOND) LOOP
      l_v := JSON_OBJECT_T();
      l_p := JSON_ARRAY_T();
      l_p.append(r.lat); l_p.append(r.lng);
      l_v.put('kind', r.kind);
      l_v.put('p', l_p);
      l_v.put('heading', r.heading);
      l_v.put('pace', r.pace);
      IF r.jams IS NOT NULL THEN l_v.put('jams', JSON_ARRAY_T.parse(r.jams)); END IF;
      l_v.put('age', r.age);
      IF r.ahead IS NOT NULL THEN l_v.put('ahead', JSON_ARRAY_T.parse(r.ahead)); END IF;
      IF l_crew THEN
        l_v.put('id', r.unit_id);
        l_v.put('unit', REGEXP_SUBSTR(r.unit_id, '^[^#]+'));
        l_v.put('service', r.service);
        l_v.put('dest', r.dest);
        l_v.put('eta', r.eta);
        IF r.line IS NOT NULL THEN l_v.put('line', JSON_ARRAY_T.parse(r.line)); END IF;
      ELSE
        -- drivers get a stable but anonymous ID
        l_v.put('id', 'EV-' || SUBSTR(LOWER(RAWTOHEX(DBMS_CRYPTO.HASH(UTL_RAW.CAST_TO_RAW(r.unit_id || TO_CHAR(SYSDATE, 'YYYYMMDD')), DBMS_CRYPTO.HASH_SH256))), 1, 6));
      END IF;
      l_list.append(l_v);
    END LOOP;
    FOR o IN (SELECT * FROM lr_obs WHERE created > SYSTIMESTAMP - INTERVAL '3' HOUR) LOOP
      l_v := JSON_OBJECT_T();
      l_v.put('id', o.id); l_v.put('type', o.type); l_v.put('label', o.label);
      l_v.put('lat', o.lat); l_v.put('lng', o.lng); l_v.put('source', o.source);
      IF o.depth_cm IS NOT NULL THEN l_v.put('depth', o.depth_cm); END IF;   -- water depth (cm), from a water sensor
      l_obs.append(l_v);
    END LOOP;
    l_out.put('ts', TO_CHAR(SYS_EXTRACT_UTC(SYSTIMESTAMP), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
    l_out.put('crew', l_crew);
    l_out.put('vehicles', l_list);
    l_out.put('obstructions', l_obs);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN send_error;
  END live;

END liferoute_live;
/

BEGIN
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'signin');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'signin', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_live.signin(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'position');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'position', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_live.position(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'stop');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'stop', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_live.stop(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'obstruction');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'obstruction', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_live.obstruction(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'live');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'live', p_method => 'GET',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_live.live(:token); END;');
  COMMIT;
END;
/
