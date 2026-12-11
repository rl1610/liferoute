-- =====================================================================
-- LifeRoute — flood incidents for the Fire and Rescue Service
--
-- Every flooded road (a water sensor, the team's Firebase sensor, or a demo
-- flood) becomes an incident for the fire crews. The job LR_INCIDENTS keeps
-- the incidents in step with the flooding obstructions every 5 s: it opens
-- one when a road floods, updates the depth, and closes it when the water
-- has gone. The first fire crew to respond is assigned; the others see who.
--
--   GET  /ords/admin/liferoute/incidents?token=   (signed-in crews)
--        -> {"incidents":[{id,obs,kind,title,place,lat,lng,depth,opened,age,status,unit,mine}]}
--   POST /ords/admin/liferoute/incident/respond   {"token","id"}   (fire crews)
--   POST /ords/admin/liferoute/incident/release   {"token","id"}
--   POST /ords/admin/liferoute/incident/solve     {"token","id"}   (the fire crew cleared it: road open,
--                                                                  drivers who were warned are told)
--
-- Each statement ends with a line containing only "/".
-- =====================================================================

CREATE TABLE IF NOT EXISTS lr_incidents (
  id         VARCHAR2(40) PRIMARY KEY,
  kind       VARCHAR2(20) NOT NULL,
  obs_id     VARCHAR2(40) NOT NULL,
  place      VARCHAR2(120),
  source     VARCHAR2(80),
  lat        NUMBER(9,6),
  lng        NUMBER(9,6),
  depth_cm   NUMBER(6,1),
  opened     TIMESTAMP DEFAULT SYSTIMESTAMP,
  closed     TIMESTAMP,
  unit_id    VARCHAR2(20),
  assigned   TIMESTAMP
)
/

CREATE INDEX IF NOT EXISTS lr_incidents_obs ON lr_incidents (obs_id, closed)
/

DECLARE n PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'LR_INCIDENTS' AND column_name = 'SOLVED_BY';
  IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE lr_incidents ADD (solved_by VARCHAR2(20))'; END IF;
END;
/

CREATE OR REPLACE PACKAGE liferoute_incidents AUTHID DEFINER AS
  PROCEDURE list(p_token VARCHAR2);
  PROCEDURE respond(p_body BLOB);
  PROCEDURE release(p_body BLOB);
  PROCEDURE solve(p_body BLOB);
  -- run every 5 s: incidents follow the flooded roads
  PROCEDURE sync;
END liferoute_incidents;
/

CREATE OR REPLACE PACKAGE BODY liferoute_incidents AS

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

  /** The signed-in unit for a crew token, or 401. */
  FUNCTION unit_for(p_token VARCHAR2) RETURN VARCHAR2 IS
    l_id VARCHAR2(20);
  BEGIN
    SELECT unit_id INTO l_id FROM lr_tokens WHERE token = p_token AND expires > SYSTIMESTAMP;
    RETURN l_id;
  EXCEPTION WHEN NO_DATA_FOUND THEN
    fail(401, 'Sign in as a crew to see incidents.');
  END unit_for;

  PROCEDURE sync IS
    l_place VARCHAR2(120);
  BEGIN
    -- a road has flooded: open an incident (one per flooded road)
    FOR o IN (SELECT o.id, o.lat, o.lng, o.depth_cm, o.source, ws.name sensor_name
                FROM lr_obs o LEFT JOIN lr_sensors ws ON o.id = 'FLOOD-' || ws.id
               WHERE o.type = 'flooding' AND o.created > SYSTIMESTAMP - INTERVAL '3' HOUR
                 AND NOT EXISTS (SELECT 1 FROM lr_incidents i WHERE i.obs_id = o.id AND i.closed IS NULL)) LOOP
      l_place := NVL(o.sensor_name, CASE WHEN o.source LIKE 'Demo%' THEN 'Demo flooded road' ELSE 'Flooded road' END);   -- the crew screen adds the street name
      INSERT INTO lr_incidents (id, kind, obs_id, place, source, lat, lng, depth_cm)
      VALUES ('INC-' || TO_CHAR(SYSTIMESTAMP, 'DDHH24MISS') || '-' || SUBSTR(o.id, -6), 'flood', o.id, l_place, o.source, o.lat, o.lng, o.depth_cm);
    END LOOP;
    -- the water level changes
    UPDATE lr_incidents i
       SET depth_cm = (SELECT o.depth_cm FROM lr_obs o WHERE o.id = i.obs_id)
     WHERE i.closed IS NULL AND EXISTS (SELECT 1 FROM lr_obs o WHERE o.id = i.obs_id AND DECODE(o.depth_cm, i.depth_cm, 0, 1) = 1);
    -- the water has gone: close it
    UPDATE lr_incidents i SET closed = SYSTIMESTAMP
     WHERE i.closed IS NULL
       AND NOT EXISTS (SELECT 1 FROM lr_obs o WHERE o.id = i.obs_id AND o.type = 'flooding' AND o.created > SYSTIMESTAMP - INTERVAL '3' HOUR);
    DELETE FROM lr_incidents WHERE closed < SYSTIMESTAMP - INTERVAL '1' DAY;
    COMMIT;
  END sync;

  PROCEDURE list(p_token VARCHAR2) IS
    l_unit VARCHAR2(20);
    l_out  JSON_OBJECT_T := JSON_OBJECT_T();
    l_arr  JSON_ARRAY_T := JSON_ARRAY_T();
    l_i    JSON_OBJECT_T;
  BEGIN
    l_unit := unit_for(p_token);
    FOR r IN (SELECT i.*, ROUND((CAST(SYSTIMESTAMP AS DATE) - CAST(i.opened AS DATE)) * 86400) age
                FROM lr_incidents i
               WHERE i.closed IS NULL OR i.closed > SYSTIMESTAMP - INTERVAL '10' MINUTE
               ORDER BY i.opened DESC) LOOP
      l_i := JSON_OBJECT_T();
      l_i.put('id', r.id); l_i.put('kind', r.kind);
      l_i.put('obs', r.obs_id);   -- the flooded road (obstruction) on the map
      l_i.put('title', CASE WHEN r.solved_by IS NOT NULL THEN 'Flood solved' WHEN r.closed IS NOT NULL THEN 'Flood cleared' ELSE 'Flooded road' END);
      IF r.solved_by IS NOT NULL THEN l_i.put('solved_by', r.solved_by); END IF;
      l_i.put('place', r.place); l_i.put('source', r.source);
      l_i.put('lat', r.lat); l_i.put('lng', r.lng); l_i.put('depth', r.depth_cm);
      l_i.put('opened', TO_CHAR(SYS_EXTRACT_UTC(CAST(r.opened AS TIMESTAMP WITH TIME ZONE)), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
      l_i.put('age', r.age);
      l_i.put('status', CASE WHEN r.closed IS NOT NULL THEN 'closed' WHEN r.unit_id IS NOT NULL THEN 'assigned' ELSE 'open' END);
      IF r.unit_id IS NOT NULL THEN l_i.put('unit', r.unit_id); END IF;
      l_i.put('mine', r.unit_id = l_unit);
      l_arr.append(l_i);
    END LOOP;
    l_out.put('incidents', l_arr);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN send_error;
  END list;

  /** A fire crew takes the incident; the first one wins. */
  PROCEDURE respond(p_body BLOB) IS
    l_in   JSON_OBJECT_T;
    l_unit VARCHAR2(20);
    l_tok  VARCHAR2(64);
    l_id   VARCHAR2(40);
    l_kind VARCHAR2(20);
    l_who  VARCHAR2(20);
  BEGIN
    BEGIN l_in := JSON_OBJECT_T.parse(p_body); EXCEPTION WHEN OTHERS THEN fail(400, 'The request is not valid JSON.'); END;
    l_tok := SUBSTR(l_in.get_string('token'), 1, 64);
    l_id := SUBSTR(l_in.get_string('id'), 1, 40);
    l_unit := unit_for(l_tok);
    SELECT kind INTO l_kind FROM lr_units WHERE id = l_unit;
    IF l_kind <> 'fire' THEN fail(403, 'Flood incidents are handled by the Fire and Rescue Service.'); END IF;
    UPDATE lr_incidents SET unit_id = l_unit, assigned = SYSTIMESTAMP
     WHERE id = l_id AND closed IS NULL AND (unit_id IS NULL OR unit_id = l_unit);
    IF SQL%ROWCOUNT = 0 THEN
      BEGIN
        SELECT unit_id INTO l_who FROM lr_incidents WHERE id = l_id AND closed IS NULL;
      EXCEPTION WHEN NO_DATA_FOUND THEN fail(404, 'This incident is closed.');
      END;
      fail(409, l_who || ' is already responding.');
    END IF;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END respond;

  PROCEDURE release(p_body BLOB) IS
    l_in   JSON_OBJECT_T;
    l_unit VARCHAR2(20);
    l_tok  VARCHAR2(64);
    l_id   VARCHAR2(40);
  BEGIN
    BEGIN l_in := JSON_OBJECT_T.parse(p_body); EXCEPTION WHEN OTHERS THEN fail(400, 'The request is not valid JSON.'); END;
    l_tok := SUBSTR(l_in.get_string('token'), 1, 64);
    l_id := SUBSTR(l_in.get_string('id'), 1, 40);
    l_unit := unit_for(l_tok);
    UPDATE lr_incidents SET unit_id = NULL, assigned = NULL WHERE id = l_id AND unit_id = l_unit;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END release;

  /** The fire crew has cleared the flood: close it, reopen the road (the phones then tell the drivers). */
  PROCEDURE solve(p_body BLOB) IS
    l_in   JSON_OBJECT_T;
    l_unit VARCHAR2(20);
    l_tok  VARCHAR2(64);
    l_id   VARCHAR2(40);
    l_kind VARCHAR2(20);
    l_obs  VARCHAR2(40);
    l_who  VARCHAR2(20);
  BEGIN
    BEGIN l_in := JSON_OBJECT_T.parse(p_body); EXCEPTION WHEN OTHERS THEN fail(400, 'The request is not valid JSON.'); END;
    l_tok := SUBSTR(l_in.get_string('token'), 1, 64);
    l_id := SUBSTR(l_in.get_string('id'), 1, 40);
    l_unit := unit_for(l_tok);
    SELECT kind INTO l_kind FROM lr_units WHERE id = l_unit;
    IF l_kind <> 'fire' THEN fail(403, 'Flood incidents are handled by the Fire and Rescue Service.'); END IF;
    BEGIN
      SELECT obs_id, unit_id INTO l_obs, l_who FROM lr_incidents WHERE id = l_id AND closed IS NULL;
    EXCEPTION WHEN NO_DATA_FOUND THEN fail(404, 'This incident is already closed.');
    END;
    IF l_who IS NOT NULL AND l_who <> l_unit THEN fail(409, l_who || ' is responding: only that crew can mark it solved.'); END IF;
    UPDATE lr_incidents SET closed = SYSTIMESTAMP, solved_by = l_unit, unit_id = l_unit WHERE id = l_id;
    DELETE FROM lr_obs WHERE id = l_obs;
    -- a sensor's flood: do not flood the road again straight away (unless the water rises further)
    UPDATE lr_sensors SET flooded = 0, hold_until = SYSTIMESTAMP + INTERVAL '10' MINUTE, hold_level = level_cm
     WHERE 'FLOOD-' || id = l_obs;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END solve;

END liferoute_incidents;
/

BEGIN
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'incident/solve');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'incident/solve', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_incidents.solve(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'incidents');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'incidents', p_method => 'GET',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_incidents.list(:token); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'incident/respond');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'incident/respond', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_incidents.respond(:body); END;');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'incident/release');
  ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'incident/release', p_method => 'POST',
    p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_incidents.release(:body); END;');
  COMMIT;
END;
/

BEGIN
  BEGIN DBMS_SCHEDULER.drop_job('LR_INCIDENTS_SYNC', force => TRUE); EXCEPTION WHEN OTHERS THEN NULL; END;
  DBMS_SCHEDULER.create_job(
    job_name        => 'LR_INCIDENTS_SYNC',
    job_type        => 'PLSQL_BLOCK',
    job_action      => 'BEGIN liferoute_incidents.sync; END;',
    repeat_interval => 'FREQ=SECONDLY;INTERVAL=5',
    enabled         => FALSE,
    comments        => 'LifeRoute: flood incidents for the fire crews follow the flooded roads');
  DBMS_SCHEDULER.set_attribute('LR_INCIDENTS_SYNC', 'logging_level', DBMS_SCHEDULER.logging_off);
  DBMS_SCHEDULER.enable('LR_INCIDENTS_SYNC');
END;
/
