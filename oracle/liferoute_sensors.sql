-- =====================================================================
-- LifeRoute — Wi-Fi water sensors on flood-prone roads
--
-- Each sensor (e.g. an ESP32 with a waterproof ultrasonic sensor above the
-- road, see hardware/water-sensor/) sends its water level over Wi-Fi:
--
--   POST /ords/admin/liferoute/sensor/reading  {"id","key","level_cm","battery"}
--   POST /ords/admin/liferoute/sensor/simulate {"token","id","level_cm"}   (signed-in crew: demo)
--   GET  /ords/admin/liferoute/sensors         -> {"sensors":[{id,name,lat,lng,level,battery,age,
--                                                   state,rise,flood_in,simulated}]}
--
-- From 15 cm of water (too deep for cars) the road becomes a "flooding"
-- obstruction in lr_obs with its depth: emergency vehicles are re-routed when
-- the water is deeper than they can drive through (ambulance / police 25 cm,
-- fire engine 45 cm) and drivers nearby are warned. It clears below 12 cm
-- (hysteresis, so a wave does not make it flicker). The trend over the last
-- 3 minutes predicts when the road will flood.
--
-- Firebase: the team's sensor writes to a Firebase Realtime Database
-- (/waterlevel: level_percent, too_high, status, updated). Every 5 s the job
-- LR_SENSOR_FIREBASE reads it (public read, no key needed) and, on each new
-- reading, updates the LifeRoute sensor it is mapped to (app_config):
--   FIREBASE_WATER_URL      the /waterlevel.json address
--   FIREBASE_SENSOR_ID      the LifeRoute sensor (WS-01)
--   FIREBASE_CM_PER_PERCENT water depth per 1 % of the sensor's range (0.5: 100 % = 50 cm)
-- When the device flags too_high, the road counts as at least 30 cm deep
-- (too deep for ambulances and police cars).
--
-- Sensor keys are stored only as salted SHA-256 hashes.
-- Each statement ends with a line containing only "/".
-- =====================================================================

CREATE TABLE IF NOT EXISTS lr_sensors (
  id         VARCHAR2(20) PRIMARY KEY,
  name       VARCHAR2(80) NOT NULL,
  lat        NUMBER(9,6) NOT NULL,
  lng        NUMBER(9,6) NOT NULL,
  key_hash   RAW(32) NOT NULL,
  level_cm   NUMBER(6,1),
  battery    NUMBER(3),
  last_at    TIMESTAMP,
  flooded    NUMBER(1) DEFAULT 0,
  simulated  NUMBER(1) DEFAULT 0
)
/

CREATE TABLE IF NOT EXISTS lr_sensor_log (
  sensor_id  VARCHAR2(20) NOT NULL,
  at         TIMESTAMP DEFAULT SYSTIMESTAMP,
  level_cm   NUMBER(6,1)
)
/

CREATE INDEX IF NOT EXISTS lr_sensor_log_i ON lr_sensor_log (sensor_id, at)
/

-- water depth on flooding obstructions (per-vehicle limits); where a sensor's data comes from
DECLARE n PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_SENSORS' AND column_name = 'SOURCE';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_sensors ADD (source VARCHAR2(20), status VARCHAR2(20))'; END IF;
  -- a fire crew marked the flood as solved: no new flood from this sensor for a while, unless the water rises further
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_SENSORS' AND column_name = 'HOLD_UNTIL';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_sensors ADD (hold_until TIMESTAMP, hold_level NUMBER(6,1))'; END IF;
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_OBS' AND column_name = 'DEPTH_CM';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_obs ADD (depth_cm NUMBER(6,1))'; END IF;
END;
/

MERGE INTO app_config a
USING (SELECT 'FIREBASE_WATER_URL' k, 'https://ev-routing-optimization-default-rtdb.europe-west1.firebasedatabase.app/waterlevel.json' v FROM dual UNION ALL
       SELECT 'FIREBASE_SENSOR_ID', 'WS-01' FROM dual UNION ALL
       SELECT 'FIREBASE_CM_PER_PERCENT', '0.5' FROM dual) s
ON (a.key = s.k)
WHEN NOT MATCHED THEN INSERT (key, value) VALUES (s.k, s.v)
/

COMMIT
/

CREATE OR REPLACE PACKAGE liferoute_sensors AUTHID DEFINER AS
  PROCEDURE reading(p_body BLOB);
  PROCEDURE simulate(p_body BLOB);
  PROCEDURE list;
  -- run every 5 s: new readings from the team's Firebase sensor
  PROCEDURE poll_firebase;
END liferoute_sensors;
/

CREATE OR REPLACE PACKAGE BODY liferoute_sensors AS

  c_car     CONSTANT NUMBER := 15;    -- cm: too deep for cars -> flooding obstruction
  c_clear   CONSTANT NUMBER := 12;    -- cm: below this the road is open again
  c_ambul   CONSTANT NUMBER := 25;    -- cm: ambulance / police limit (prediction target)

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
    IF DBMS_LOB.GETLENGTH(p_body) > 4000 THEN fail(413, 'Request too large.'); END IF;
    BEGIN
      RETURN JSON_OBJECT_T.parse(p_body);
    EXCEPTION WHEN OTHERS THEN
      fail(400, 'The request is not valid JSON.');
    END;
  END body_json;

  /** Store a reading and update the road: flooding obstruction on / off. */
  PROCEDURE apply(p_id VARCHAR2, p_level NUMBER, p_battery NUMBER, p_sim NUMBER) IS
    l_s    lr_sensors%ROWTYPE;
    l_fl   NUMBER(1);
    l_oid  VARCHAR2(40) := 'FLOOD-' || p_id;
    l_lab  VARCHAR2(120);
  BEGIN
    SELECT * INTO l_s FROM lr_sensors WHERE id = p_id FOR UPDATE;
    l_fl := CASE WHEN p_level >= c_car THEN 1 WHEN p_level < c_clear THEN 0 ELSE l_s.flooded END;
    -- solved by a fire crew in the last 10 minutes: only a further rise (+5 cm) floods the road again
    IF l_s.hold_until > SYSTIMESTAMP AND p_level < NVL(l_s.hold_level, 0) + 5 THEN l_fl := 0; END IF;
    UPDATE lr_sensors SET level_cm = p_level, battery = NVL(p_battery, battery), last_at = SYSTIMESTAMP,
                          flooded = l_fl, simulated = p_sim
     WHERE id = p_id;
    INSERT INTO lr_sensor_log (sensor_id, level_cm) VALUES (p_id, p_level);
    IF l_fl = 1 THEN
      l_lab := 'Flooded road · ' || ROUND(p_level) || ' cm of water (' || l_s.name || ')';
      MERGE INTO lr_obs o USING (SELECT l_oid id FROM dual) x ON (o.id = x.id)
       WHEN MATCHED THEN UPDATE SET label = l_lab, depth_cm = p_level, created = SYSTIMESTAMP
       WHEN NOT MATCHED THEN INSERT (id, type, label, lat, lng, source, depth_cm)
                             VALUES (l_oid, 'flooding', l_lab, l_s.lat, l_s.lng, 'Water sensor ' || p_id, p_level);
    ELSE
      DELETE FROM lr_obs WHERE id = l_oid;
    END IF;
    DELETE FROM lr_sensor_log WHERE at < SYSTIMESTAMP - INTERVAL '2' DAY;
    COMMIT;
  END apply;

  FUNCTION level_in(p_in JSON_OBJECT_T) RETURN NUMBER IS
    l NUMBER := p_in.get_number('level_cm');
  BEGIN
    IF l IS NULL OR l < -10 OR l > 500 THEN fail(400, 'level_cm must be a number of centimetres.'); END IF;
    RETURN ROUND(GREATEST(0, l), 1);
  END level_in;

  /** From the sensor itself: {"id","key","level_cm","battery"}. */
  PROCEDURE reading(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_id  VARCHAR2(20) := SUBSTR(l_in.get_string('id'), 1, 20);
    l_key VARCHAR2(100) := NVL(SUBSTR(l_in.get_string('key'), 1, 100), '-');
    l_ok  PLS_INTEGER;
    l_n   PLS_INTEGER;
  BEGIN
    SELECT COUNT(*) INTO l_ok FROM lr_sensors
     WHERE id = l_id AND key_hash = STANDARD_HASH(l_id || '|' || l_key || '|lr-sensor', 'SHA256');
    IF l_ok = 0 THEN fail(401, 'Unknown sensor or wrong key.'); END IF;
    SELECT COUNT(*) INTO l_n FROM lr_sensor_log WHERE sensor_id = l_id AND at > SYSTIMESTAMP - INTERVAL '1' MINUTE;
    IF l_n >= 30 THEN fail(429, 'Too many readings: send one every few seconds at most.'); END IF;
    apply(l_id, level_in(l_in), l_in.get_number('battery'), 0);
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END reading;

  /** Demo: a signed-in crew sets a sensor's water level from the map. */
  PROCEDURE simulate(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_ok  PLS_INTEGER;
    l_id  VARCHAR2(20) := SUBSTR(l_in.get_string('id'), 1, 20);
    l_n   PLS_INTEGER;
    l_tok VARCHAR2(64) := SUBSTR(l_in.get_string('token'), 1, 64);
  BEGIN
    SELECT COUNT(*) INTO l_ok FROM lr_tokens WHERE token = l_tok AND expires > SYSTIMESTAMP;
    IF l_ok = 0 THEN fail(401, 'Sign in as a crew to simulate a sensor.'); END IF;
    SELECT COUNT(*) INTO l_n FROM lr_sensors WHERE id = l_id;
    IF l_n = 0 THEN fail(404, 'Unknown sensor.'); END IF;
    apply(l_id, level_in(l_in), NULL, 1);
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END simulate;

  FUNCTION cfg(p_key VARCHAR2) RETURN VARCHAR2 IS
    v app_config.value%TYPE;
  BEGIN
    SELECT value INTO v FROM app_config WHERE key = p_key;
    RETURN v;
  EXCEPTION WHEN NO_DATA_FOUND THEN RETURN NULL;
  END cfg;

  /** Reads /waterlevel from Firebase; a new reading updates the mapped sensor (flooded road on / off). */
  PROCEDURE poll_firebase IS
    l_url   VARCHAR2(400) := cfg('FIREBASE_WATER_URL');
    l_id    VARCHAR2(20) := NVL(cfg('FIREBASE_SENSOR_ID'), 'WS-01');
    l_scale NUMBER := NVL(TO_NUMBER(cfg('FIREBASE_CM_PER_PERCENT'), '9990.999', 'NLS_NUMERIC_CHARACTERS=''.,'''), 0.5);
    l_txt   VARCHAR2(4000);
    l_pct   NUMBER; l_high VARCHAR2(10); l_upd NUMBER; l_status VARCHAR2(20);
    l_cm    NUMBER;
    l_at    TIMESTAMP;
  BEGIN
    IF l_url IS NULL THEN RETURN; END IF;
    UTL_HTTP.SET_TRANSFER_TIMEOUT(4);
    l_txt := UTL_HTTP.REQUEST(l_url);
    IF l_txt IS NULL OR l_txt IS NOT JSON THEN RETURN; END IF;
    l_pct := JSON_VALUE(l_txt, '$.level_percent' RETURNING NUMBER NULL ON ERROR);
    l_high := LOWER(JSON_VALUE(l_txt, '$.too_high' RETURNING VARCHAR2(10) NULL ON ERROR));
    l_upd := JSON_VALUE(l_txt, '$.updated' RETURNING NUMBER NULL ON ERROR);
    l_status := SUBSTR(JSON_VALUE(l_txt, '$.status' RETURNING VARCHAR2(40) NULL ON ERROR), 1, 20);
    IF l_pct IS NULL OR l_upd IS NULL THEN RETURN; END IF;
    -- only a NEW reading changes the road (the demo simulator can be used in between)
    IF TO_CHAR(l_upd) = NVL(cfg('FIREBASE_LAST_UPDATED'), '-') THEN RETURN; END IF;
    MERGE INTO app_config a USING (SELECT 'FIREBASE_LAST_UPDATED' k FROM dual) x ON (a.key = x.k)
     WHEN MATCHED THEN UPDATE SET a.value = TO_CHAR(l_upd)
     WHEN NOT MATCHED THEN INSERT (key, value) VALUES ('FIREBASE_LAST_UPDATED', TO_CHAR(l_upd));
    l_cm := ROUND(GREATEST(0, l_pct) * l_scale, 1);
    IF l_high = 'true' THEN l_cm := GREATEST(l_cm, 30); END IF;   -- the device says too high: too deep for ambulances
    -- the reading's own time (Firebase sends milliseconds since 1970, UTC)
    l_at := TIMESTAMP '1970-01-01 00:00:00' + NUMTODSINTERVAL(l_upd / 1000, 'SECOND');   -- UTC, like the database clock
    IF l_at > SYS_EXTRACT_UTC(SYSTIMESTAMP) - INTERVAL '30' MINUTE THEN
      apply(l_id, l_cm, NULL, 0);                       -- a fresh reading: road open / flooded
    ELSE
      -- an old reading (device switched off): show it, but it does not close or keep closing the road
      UPDATE lr_sensors SET level_cm = l_cm, flooded = 0, simulated = 0 WHERE id = l_id;
      DELETE FROM lr_obs WHERE id = 'FLOOD-' || l_id;
    END IF;
    UPDATE lr_sensors SET last_at = l_at, source = 'Firebase', status = l_status WHERE id = l_id;
    COMMIT;
  EXCEPTION WHEN OTHERS THEN
    ROLLBACK;   -- Firebase unreachable: try again in 5 s
  END poll_firebase;

  PROCEDURE list IS
    l_out  JSON_OBJECT_T := JSON_OBJECT_T();
    l_arr  JSON_ARRAY_T := JSON_ARRAY_T();
    l_s    JSON_OBJECT_T;
    l_rise NUMBER;
    l_last NUMBER;   -- change since the previous reading
    l_age  NUMBER;
  BEGIN
    FOR r IN (SELECT * FROM lr_sensors ORDER BY id) LOOP
      -- trend over the last 3 minutes, cm per minute (negative when the water goes down)
      SELECT CASE WHEN COUNT(*) >= 3 THEN REGR_SLOPE(level_cm, (CAST(at AS DATE) - DATE '2026-01-01') * 1440) END
        INTO l_rise
        FROM lr_sensor_log WHERE sensor_id = r.id AND at > SYSTIMESTAMP - INTERVAL '3' MINUTE;
      -- latest reading minus the one before it: no flood prediction while the water goes down
      BEGIN
        SELECT r.level_cm - level_cm INTO l_last
          FROM lr_sensor_log WHERE sensor_id = r.id ORDER BY at DESC OFFSET 1 ROWS FETCH NEXT 1 ROWS ONLY;
      EXCEPTION WHEN NO_DATA_FOUND THEN l_last := NULL;
      END;
      l_age := CASE WHEN r.last_at IS NOT NULL THEN ROUND((CAST(SYSTIMESTAMP AS DATE) - CAST(r.last_at AS DATE)) * 86400) END;
      l_s := JSON_OBJECT_T();
      l_s.put('id', r.id); l_s.put('name', r.name); l_s.put('lat', r.lat); l_s.put('lng', r.lng);
      l_s.put('level', r.level_cm); l_s.put('battery', r.battery); l_s.put('age', l_age);
      l_s.put('simulated', r.simulated = 1);
      IF r.source IS NOT NULL THEN l_s.put('source', r.source); END IF;
      IF r.status IS NOT NULL THEN l_s.put('device_status', r.status); END IF;
      l_s.put('state', CASE WHEN l_age IS NULL OR l_age > 300 THEN 'offline'
                            WHEN r.flooded = 1 THEN 'flooded'
                            WHEN r.level_cm >= 8 THEN 'rising' ELSE 'dry' END);
      IF l_rise IS NOT NULL THEN l_s.put('rise', ROUND(l_rise, 2)); END IF;
      -- prediction: minutes until too deep for an ambulance, if the water keeps rising
      IF l_rise > 0.05 AND NVL(l_last, 0) >= 0 AND r.level_cm < c_ambul THEN l_s.put('flood_in', CEIL((c_ambul - r.level_cm) / l_rise)); END IF;
      l_arr.append(l_s);
    END LOOP;
    l_out.put('sensors', l_arr);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN send_error;
  END list;

END liferoute_sensors;
/

BEGIN
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'sensor/reading');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'sensor/reading', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_sensors.reading(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'sensor/simulate');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'sensor/simulate', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_sensors.simulate(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'sensors');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'sensors', p_method => 'GET',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_sensors.list; END;');
  COMMIT;
END;
/

BEGIN
  BEGIN DBMS_SCHEDULER.drop_job('LR_SENSOR_FIREBASE', force => TRUE); EXCEPTION WHEN OTHERS THEN NULL; END;
  DBMS_SCHEDULER.create_job(
    job_name        => 'LR_SENSOR_FIREBASE',
    job_type        => 'PLSQL_BLOCK',
    job_action      => 'BEGIN liferoute_sensors.poll_firebase; END;',
    repeat_interval => 'FREQ=SECONDLY;INTERVAL=5',
    enabled         => FALSE,
    comments        => 'LifeRoute: new readings from the team''s Firebase water sensor every 5 s');
  DBMS_SCHEDULER.set_attribute('LR_SENSOR_FIREBASE', 'logging_level', DBMS_SCHEDULER.logging_off);
  DBMS_SCHEDULER.enable('LR_SENSOR_FIREBASE');
END;
/
