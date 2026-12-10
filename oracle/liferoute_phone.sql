-- =====================================================================
-- LifeRoute — free alerts on Android phones (web push, no app)
--
-- A driver opens the LifeRoute phone page once, allows notifications and
-- saves their usual trips. Every 10 seconds the dispatcher below checks the
-- live emergency vehicles against each driver's trip (the same "will they
-- meet?" prediction as the Google Maps extension) and, when one will reach
-- them, sends a push through the browser's free push service. The push has
-- no content (nothing to encrypt): the phone asks /phone/inbox for the text.
-- Chrome shows it even when closed, with the sound the driver picked for
-- LifeRoute — our recorded voice message.
--
-- VAPID: push services require a signed sender token. The private key stays
-- on the developer's computer; short-lived tokens are signed there in advance
-- and stored in lr_vapid (each valid for < 24 h, one used at a time).
--
--   POST /ords/admin/liferoute/phone/subscribe   {endpoint}                 -> {id, secret}
--   POST /ords/admin/liferoute/phone/trip        {id, secret, name, days, depart, duration, line}
--   POST /ords/admin/liferoute/phone/trips       {id, secret}               -> {trips:[...]}
--   POST /ords/admin/liferoute/phone/untrip      {id, secret, trip}
--   POST /ords/admin/liferoute/phone/pos         {id, secret, p:[lat,lng]}  (page open: live position)
--   POST /ords/admin/liferoute/phone/inbox       {endpoint} | {id, secret}  -> latest alert
--   POST /ords/admin/liferoute/phone/test        {id, secret}               (send a test alert)
--   POST /ords/admin/liferoute/phone/unsubscribe {id, secret}
--
-- Each statement ends with a line containing only "/".
-- =====================================================================

CREATE TABLE IF NOT EXISTS lr_push_sub (
  id          VARCHAR2(32) PRIMARY KEY,
  secret_hash RAW(32) NOT NULL,
  endpoint    VARCHAR2(2000) NOT NULL,
  ep_hash     RAW(32) NOT NULL UNIQUE,
  created     TIMESTAMP DEFAULT SYSTIMESTAMP,
  last_lat    NUMBER(9,6),
  last_lng    NUMBER(9,6),
  pos_at      TIMESTAMP,
  last_push   TIMESTAMP
)
/

CREATE TABLE IF NOT EXISTS lr_push_trip (
  id          VARCHAR2(32) PRIMARY KEY,
  sub_id      VARCHAR2(32) NOT NULL REFERENCES lr_push_sub(id) ON DELETE CASCADE,
  name        VARCHAR2(80),
  days        VARCHAR2(7) NOT NULL,          -- Mon..Sun, '1' = on that day
  depart_min  NUMBER(4) NOT NULL,            -- minutes after midnight, Mauritius time
  duration_s  NUMBER NOT NULL,
  len_m       NUMBER NOT NULL,
  line        CLOB CHECK (line IS JSON),
  created     TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

CREATE TABLE IF NOT EXISTS lr_push_note (
  sub_id   VARCHAR2(32) NOT NULL,
  vehicle  VARCHAR2(30),
  kind     VARCHAR2(20),
  title    VARCHAR2(200),
  body     VARCHAR2(600),
  eta      NUMBER,
  lat      NUMBER(9,6),
  lng      NUMBER(9,6),
  created  TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

CREATE INDEX IF NOT EXISTS lr_push_note_sub ON lr_push_note (sub_id, created)
/

CREATE TABLE IF NOT EXISTS lr_push_state (
  sub_id     VARCHAR2(32) NOT NULL,
  vehicle    VARCHAR2(30) NOT NULL,
  milestone  NUMBER,
  last_eta   NUMBER,
  passed     NUMBER(1) DEFAULT 0,
  updated    TIMESTAMP DEFAULT SYSTIMESTAMP,
  PRIMARY KEY (sub_id, vehicle)
)
/

CREATE TABLE IF NOT EXISTS lr_vapid (
  aud  VARCHAR2(100) NOT NULL,
  exp  TIMESTAMP NOT NULL,
  jwt  VARCHAR2(1000) NOT NULL,
  PRIMARY KEY (aud, exp)
)
/

MERGE INTO app_config a
USING (SELECT 'VAPID_PUBLIC' k, 'BE0UAgQpyF6617Zn1umi-pqL90nJ8xIm-Vd9oe7ATKEiz8oMd--UpmKQQAEhaqat_COWbpJMmDYAIXtIXUtM76k' v FROM dual) s
ON (a.key = s.k)
WHEN MATCHED THEN UPDATE SET a.value = s.v
WHEN NOT MATCHED THEN INSERT (key, value) VALUES (s.k, s.v)
/

COMMIT
/

CREATE OR REPLACE PACKAGE liferoute_phone AUTHID DEFINER AS
  PROCEDURE subscribe(p_body BLOB);
  PROCEDURE trip_add(p_body BLOB);
  PROCEDURE trips(p_body BLOB);
  PROCEDURE trip_delete(p_body BLOB);
  PROCEDURE pos(p_body BLOB);
  PROCEDURE inbox(p_body BLOB);
  PROCEDURE test(p_body BLOB);
  PROCEDURE unsubscribe(p_body BLOB);
  -- run every 10 s by the scheduler
  PROCEDURE dispatch;
END liferoute_phone;
/

CREATE OR REPLACE PACKAGE BODY liferoute_phone AS

  TYPE pt_t   IS RECORD (lat BINARY_DOUBLE, lng BINARY_DOUBLE);
  TYPE line_t IS TABLE OF pt_t INDEX BY PLS_INTEGER;
  TYPE num_t  IS TABLE OF BINARY_DOUBLE INDEX BY PLS_INTEGER;

  c_rad      CONSTANT BINARY_DOUBLE := 3.14159265358979d / 180;
  c_on_road  CONSTANT BINARY_DOUBLE := 80;     -- m: the driver is on the vehicle's road
  c_overlap  CONSTANT BINARY_DOUBLE := 60;     -- m: a vehicle point lies on the driver's route
  c_meet_s   CONSTANT BINARY_DOUBLE := 25;     -- s: arriving within 25 s of each other = meeting
  c_max_trips CONSTANT PLS_INTEGER := 10;

  -- ---------------------------------------------------------------- http helpers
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
    IF DBMS_LOB.GETLENGTH(p_body) > 200000 THEN fail(413, 'Request too large.'); END IF;
    BEGIN
      RETURN JSON_OBJECT_T.parse(p_body);
    EXCEPTION WHEN OTHERS THEN
      fail(400, 'The request is not valid JSON.');
    END;
  END body_json;


  /** The subscriber for {id, secret}, or 401. */
  FUNCTION auth(p_in JSON_OBJECT_T) RETURN VARCHAR2 IS
    l_id  VARCHAR2(32) := SUBSTR(p_in.get_string('id'), 1, 32);
    l_sec VARCHAR2(100) := NVL(SUBSTR(p_in.get_string('secret'), 1, 100), '-');
    l_ok  PLS_INTEGER;
  BEGIN
    SELECT COUNT(*) INTO l_ok FROM lr_push_sub
     WHERE id = l_id AND secret_hash = STANDARD_HASH(l_sec, 'SHA256');
    IF l_ok = 0 THEN fail(401, 'This phone is not registered for alerts. Turn alerts on again.'); END IF;
    RETURN l_id;
  END auth;

  -- ---------------------------------------------------------------- geometry
  FUNCTION dist(a pt_t, b pt_t) RETURN BINARY_DOUBLE IS
    dlat BINARY_DOUBLE := (b.lat - a.lat) * c_rad;
    dlng BINARY_DOUBLE := (b.lng - a.lng) * c_rad;
    s    BINARY_DOUBLE;
  BEGIN
    s := POWER(SIN(dlat / 2), 2) + COS(a.lat * c_rad) * COS(b.lat * c_rad) * POWER(SIN(dlng / 2), 2);
    RETURN 2 * 6371000 * ASIN(SQRT(LEAST(1d, s)));
  END dist;

  FUNCTION pt(lat BINARY_DOUBLE, lng BINARY_DOUBLE) RETURN pt_t IS
    r pt_t;
  BEGIN
    r.lat := lat; r.lng := lng; RETURN r;
  END pt;

  /** Distance from p to segment a-b (local flat projection, fine at city scale). */
  FUNCTION seg_dist(p pt_t, a pt_t, b pt_t) RETURN BINARY_DOUBLE IS
    k  BINARY_DOUBLE := COS(p.lat * c_rad);
    ax BINARY_DOUBLE := a.lng * k; ay BINARY_DOUBLE := a.lat;
    bx BINARY_DOUBLE := b.lng * k; by_ BINARY_DOUBLE := b.lat;
    px BINARY_DOUBLE := p.lng * k; py BINARY_DOUBLE := p.lat;
    dx BINARY_DOUBLE := bx - ax;   dy BINARY_DOUBLE := by_ - ay;
    t  BINARY_DOUBLE := 0;
  BEGIN
    IF dx <> 0 OR dy <> 0 THEN
      t := GREATEST(0d, LEAST(1d, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    END IF;
    RETURN dist(p, pt(ay + t * dy, (ax + t * dx) / k));
  END seg_dist;

  /** Nearest segment of a line to p: distance and segment index. */
  PROCEDURE nearest(p pt_t, l line_t, o_d OUT BINARY_DOUBLE, o_i OUT PLS_INTEGER) IS
    d BINARY_DOUBLE;
  BEGIN
    o_d := 1e12; o_i := 1;
    FOR i IN 1 .. l.COUNT - 1 LOOP
      d := seg_dist(p, l(i), l(i + 1));
      IF d < o_d THEN o_d := d; o_i := i; END IF;
    END LOOP;
  END nearest;

  FUNCTION load_line(p_json CLOB) RETURN line_t IS
    l line_t;
    i PLS_INTEGER := 0;
  BEGIN
    IF p_json IS NULL THEN RETURN l; END IF;
    FOR r IN (SELECT lat, lng FROM JSON_TABLE(p_json, '$[*]' COLUMNS (lat NUMBER PATH '$[0]', lng NUMBER PATH '$[1]'))) LOOP
      i := i + 1; l(i) := pt(r.lat, r.lng);
    END LOOP;
    RETURN l;
  END load_line;

  FUNCTION cumulative(l line_t) RETURN num_t IS
    c num_t;
  BEGIN
    IF l.COUNT = 0 THEN RETURN c; END IF;
    c(1) := 0;
    FOR i IN 2 .. l.COUNT LOOP c(i) := c(i - 1) + dist(l(i - 1), l(i)); END LOOP;
    RETURN c;
  END cumulative;

  FUNCTION point_at(l line_t, c num_t, m BINARY_DOUBLE) RETURN pt_t IS
    t BINARY_DOUBLE;
  BEGIN
    IF m <= 0 THEN RETURN l(1); END IF;
    FOR i IN 2 .. l.COUNT LOOP
      IF c(i) >= m THEN
        t := CASE WHEN c(i) > c(i - 1) THEN (m - c(i - 1)) / (c(i) - c(i - 1)) ELSE 0 END;
        RETURN pt(l(i - 1).lat + (l(i).lat - l(i - 1).lat) * t, l(i - 1).lng + (l(i).lng - l(i - 1).lng) * t);
      END IF;
    END LOOP;
    RETURN l(l.COUNT);
  END point_at;

  -- ---------------------------------------------------------------- push
  /** Send an empty push to the subscriber's browser (it then fetches /phone/inbox). */
  PROCEDURE push(p_sub VARCHAR2) IS
    l_ep   VARCHAR2(2000);
    l_aud  VARCHAR2(100);
    l_jwt  VARCHAR2(1000);
    l_pub  VARCHAR2(200);
    req    UTL_HTTP.req;
    res    UTL_HTTP.resp;
  BEGIN
    SELECT endpoint INTO l_ep FROM lr_push_sub WHERE id = p_sub;
    l_aud := REGEXP_SUBSTR(l_ep, '^https://[^/]+');
    BEGIN
      SELECT jwt INTO l_jwt FROM lr_vapid
       WHERE aud = l_aud AND exp > SYS_EXTRACT_UTC(SYSTIMESTAMP) + INTERVAL '1' HOUR
         AND exp < SYS_EXTRACT_UTC(SYSTIMESTAMP) + INTERVAL '23' HOUR      -- exp is stored in UTC
       ORDER BY exp FETCH FIRST 1 ROW ONLY;
    EXCEPTION WHEN NO_DATA_FOUND THEN
      RETURN;   -- no sender token for this push service (renew the tokens)
    END;
    SELECT value INTO l_pub FROM app_config WHERE key = 'VAPID_PUBLIC';
    req := UTL_HTTP.begin_request(l_ep, 'POST', 'HTTP/1.1');
    UTL_HTTP.set_header(req, 'TTL', '300');
    UTL_HTTP.set_header(req, 'Urgency', 'high');
    UTL_HTTP.set_header(req, 'Topic', 'liferoute');
    UTL_HTTP.set_header(req, 'Authorization', 'vapid t=' || l_jwt || ', k=' || l_pub);
    UTL_HTTP.set_header(req, 'Content-Length', '0');
    res := UTL_HTTP.get_response(req);
    IF res.status_code IN (404, 410) THEN
      DELETE FROM lr_push_sub WHERE id = p_sub;   -- the phone unsubscribed or the browser data was cleared
    ELSE
      UPDATE lr_push_sub SET last_push = SYSTIMESTAMP WHERE id = p_sub;
    END IF;
    UTL_HTTP.end_response(res);
  EXCEPTION WHEN OTHERS THEN
    BEGIN UTL_HTTP.end_response(res); EXCEPTION WHEN OTHERS THEN NULL; END;
  END push;

  PROCEDURE note(p_sub VARCHAR2, p_vehicle VARCHAR2, p_kind VARCHAR2, p_title VARCHAR2, p_body VARCHAR2,
                 p_eta NUMBER, p_lat NUMBER, p_lng NUMBER) IS
  BEGIN
    INSERT INTO lr_push_note (sub_id, vehicle, kind, title, body, eta, lat, lng)
    VALUES (p_sub, p_vehicle, p_kind, SUBSTR(p_title, 1, 200), SUBSTR(p_body, 1, 600), p_eta, p_lat, p_lng);
    COMMIT;
    push(p_sub);
    COMMIT;
  END note;

  -- ---------------------------------------------------------------- REST
  PROCEDURE subscribe(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_ep  VARCHAR2(2000) := SUBSTR(l_in.get_string('endpoint'), 1, 2000);
    l_id  VARCHAR2(32);
    l_sec VARCHAR2(64) := LOWER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(24)));
    l_out JSON_OBJECT_T := JSON_OBJECT_T();
    l_n   PLS_INTEGER;
  BEGIN
    IF l_ep IS NULL OR NOT REGEXP_LIKE(l_ep, '^https://[a-z0-9.-]+/') THEN fail(400, 'Invalid push address.'); END IF;
    SELECT COUNT(*) INTO l_n FROM lr_push_sub WHERE created > SYSTIMESTAMP - INTERVAL '1' MINUTE;
    IF l_n > 30 THEN fail(429, 'Too many sign-ups. Try again in a minute.'); END IF;
    BEGIN
      SELECT id INTO l_id FROM lr_push_sub WHERE ep_hash = STANDARD_HASH(l_ep, 'SHA256');
      UPDATE lr_push_sub SET secret_hash = STANDARD_HASH(l_sec, 'SHA256') WHERE id = l_id;     -- same phone: new secret, keep its trips
    EXCEPTION WHEN NO_DATA_FOUND THEN
      l_id := LOWER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(12)));
      INSERT INTO lr_push_sub (id, secret_hash, endpoint, ep_hash) VALUES (l_id, STANDARD_HASH(l_sec, 'SHA256'), l_ep, STANDARD_HASH(l_ep, 'SHA256'));
    END;
    COMMIT;
    l_out.put('id', l_id);
    l_out.put('secret', l_sec);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END subscribe;

  PROCEDURE trip_add(p_body BLOB) IS
    l_in   JSON_OBJECT_T := body_json(p_body);
    l_sub  VARCHAR2(32);
    l_days VARCHAR2(7);
    l_dep  VARCHAR2(5);
    l_min  NUMBER;
    l_dur  NUMBER;
    l_arr  JSON_ARRAY_T;
    l_line JSON_ARRAY_T := JSON_ARRAY_T();
    l_pair JSON_ARRAY_T;
    l_ln   line_t;
    l_c    num_t;
    l_n    PLS_INTEGER;
    l_id   VARCHAR2(32) := LOWER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(8)));
    l_clob CLOB;
    l_len  NUMBER;
    l_name VARCHAR2(80);
  BEGIN
    l_sub := auth(l_in);
    SELECT COUNT(*) INTO l_n FROM lr_push_trip WHERE sub_id = l_sub;
    IF l_n >= c_max_trips THEN fail(400, 'You can save up to 10 trips.'); END IF;
    l_days := l_in.get_string('days');
    IF l_days IS NULL OR NOT REGEXP_LIKE(l_days, '^[01]{7}$') OR l_days = '0000000' THEN fail(400, 'Choose the days you make this trip.'); END IF;
    l_dep := l_in.get_string('depart');
    IF l_dep IS NULL OR NOT REGEXP_LIKE(l_dep, '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN fail(400, 'Choose the time you usually leave.'); END IF;
    l_min := TO_NUMBER(SUBSTR(l_dep, 1, 2)) * 60 + TO_NUMBER(SUBSTR(l_dep, 4, 2));
    l_dur := l_in.get_number('duration');
    IF l_dur IS NULL OR l_dur < 60 OR l_dur > 4 * 3600 THEN fail(400, 'Invalid trip duration.'); END IF;
    l_arr := l_in.get_array('line');
    IF l_arr IS NULL OR l_arr.get_size < 2 OR l_arr.get_size > 400 THEN fail(400, 'Invalid route.'); END IF;
    FOR i IN 0 .. l_arr.get_size - 1 LOOP
      l_pair := JSON_ARRAY_T();
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(0), 5));
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(1), 5));
      l_line.append(l_pair);
    END LOOP;
    l_clob := l_line.to_clob;
    l_ln := load_line(l_clob);
    l_c := cumulative(l_ln);
    l_len := ROUND(l_c(l_c.COUNT));
    l_name := SUBSTR(NVL(l_in.get_string('name'), 'My trip'), 1, 80);
    INSERT INTO lr_push_trip (id, sub_id, name, days, depart_min, duration_s, len_m, line)
    VALUES (l_id, l_sub, l_name, l_days, l_min, ROUND(l_dur), l_len, l_clob);
    COMMIT;
    send(200, '{"ok":true,"trip":"' || l_id || '"}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END trip_add;

  PROCEDURE trips(p_body BLOB) IS
    l_sub VARCHAR2(32);
    l_out JSON_OBJECT_T := JSON_OBJECT_T();
    l_arr JSON_ARRAY_T := JSON_ARRAY_T();
    l_t   JSON_OBJECT_T;
  BEGIN
    l_sub := auth(body_json(p_body));
    FOR r IN (SELECT * FROM lr_push_trip WHERE sub_id = l_sub ORDER BY depart_min) LOOP
      l_t := JSON_OBJECT_T();
      l_t.put('id', r.id); l_t.put('name', r.name); l_t.put('days', r.days);
      l_t.put('depart', LPAD(TRUNC(r.depart_min / 60), 2, '0') || ':' || LPAD(MOD(r.depart_min, 60), 2, '0'));
      l_t.put('duration', r.duration_s); l_t.put('length', r.len_m);
      l_t.put('line', JSON_ARRAY_T.parse(r.line));
      l_arr.append(l_t);
    END LOOP;
    l_out.put('trips', l_arr);
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN send_error;
  END trips;

  PROCEDURE trip_delete(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(l_in);
    DELETE FROM lr_push_trip WHERE id = SUBSTR(l_in.get_string('trip'), 1, 32) AND sub_id = l_sub;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END trip_delete;

  PROCEDURE pos(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_sub VARCHAR2(32);
    l_p   JSON_ARRAY_T;
    l_lat NUMBER; l_lng NUMBER;
  BEGIN
    l_sub := auth(l_in);
    l_p := l_in.get_array('p');
    IF l_p IS NULL THEN fail(400, 'Position missing.'); END IF;
    l_lat := l_p.get_number(0); l_lng := l_p.get_number(1);
    IF l_lat NOT BETWEEN -21 AND -19.5 OR l_lng NOT BETWEEN 57 AND 58 THEN fail(400, 'Position outside Mauritius.'); END IF;
    UPDATE lr_push_sub SET last_lat = l_lat, last_lng = l_lng, pos_at = SYSTIMESTAMP WHERE id = l_sub;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END pos;

  /** Latest alert for this phone (asked by the service worker when a push arrives, and by the page). */
  PROCEDURE inbox(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_sub VARCHAR2(32);
    l_ep  VARCHAR2(2000);
    l_out JSON_OBJECT_T := JSON_OBJECT_T();
  BEGIN
    IF l_in.has('endpoint') THEN
      l_ep := SUBSTR(l_in.get_string('endpoint'), 1, 2000);
      BEGIN
        SELECT id INTO l_sub FROM lr_push_sub WHERE ep_hash = STANDARD_HASH(l_ep, 'SHA256');
      EXCEPTION WHEN NO_DATA_FOUND THEN fail(404, 'Unknown phone.');
      END;
    ELSE
      l_sub := auth(l_in);
    END IF;
    FOR r IN (SELECT * FROM lr_push_note WHERE sub_id = l_sub AND created > SYSTIMESTAMP - INTERVAL '45' MINUTE
               ORDER BY created DESC FETCH FIRST 1 ROW ONLY) LOOP
      l_out.put('title', r.title); l_out.put('body', r.body); l_out.put('kind', r.kind);
      l_out.put('vehicle', r.vehicle); l_out.put('eta', r.eta);
      l_out.put('lat', r.lat); l_out.put('lng', r.lng);
      l_out.put('age', ROUND((CAST(SYSTIMESTAMP AS DATE) - CAST(r.created AS DATE)) * 86400));
    END LOOP;
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN send_error;
  END inbox;

  PROCEDURE test(p_body BLOB) IS
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(body_json(p_body));
    note(l_sub, 'test', 'test', 'Test: ambulance coming your way',
         'This is how LifeRoute will warn you. Keep left and give way when an emergency vehicle reaches you.', NULL, NULL, NULL);
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END test;

  PROCEDURE unsubscribe(p_body BLOB) IS
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(body_json(p_body));
    DELETE FROM lr_push_note WHERE sub_id = l_sub;
    DELETE FROM lr_push_state WHERE sub_id = l_sub;
    DELETE FROM lr_push_sub WHERE id = l_sub;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END unsubscribe;

  -- ---------------------------------------------------------------- dispatcher
  FUNCTION mins_text(p_s NUMBER) RETURN VARCHAR2 IS
  BEGIN
    RETURN CASE WHEN p_s < 60 THEN 'less than a minute' ELSE CEIL(p_s / 60) || ' min' END;
  END mins_text;

  /**
   * Will the vehicle meet the driver, and when? Same prediction as the
   * extension: both move (vehicle at its average speed incl. traffic, driver
   * along their trip at the trip's usual speed); where they reach a shared
   * stretch within 25 s of each other, or the order swaps, they meet.
   * Static driver (no trip): it meets them if they are on its road.
   */
  PROCEDURE meet(me pt_t, trip line_t, tc num_t, pace_me BINARY_DOUBLE,
                 va line_t, vc num_t, pace_v BINARY_DOUBLE, jams CLOB,
                 o_eta OUT BINARY_DOUBLE, o_road OUT BINARY_DOUBLE, o_where OUT BINARY_DOUBLE,
                 o_heavy OUT BOOLEAN, o_dir OUT VARCHAR2) IS
    d BINARY_DOUBLE; i0 PLS_INTEGER; s0 BINARY_DOUBLE;
    hd BINARY_DOUBLE; hi PLS_INTEGER;
    sm BINARY_DOUBLE; ta BINARY_DOUBLE; tcv BINARY_DOUBLE; f BINARY_DOUBLE;
    pf BINARY_DOUBLE := NULL; pmi PLS_INTEGER := NULL;
    mi PLS_INTEGER := NULL;
    minlat BINARY_DOUBLE := 999; maxlat BINARY_DOUBLE := -999; minlng BINARY_DOUBLE := 999; maxlng BINARY_DOUBLE := -999;
    lv NUMBER;
  BEGIN
    o_eta := NULL; o_heavy := FALSE; o_dir := NULL;
    nearest(me, va, d, i0);
    IF trip.COUNT < 2 THEN
      IF d < c_on_road THEN
        o_road := vc(i0) + dist(va(i0), me);
        o_eta := o_road / pace_v; o_where := 0; o_dir := 'here'; mi := i0;
      END IF;
    ELSE
      nearest(me, trip, hd, hi);
      s0 := tc(hi) + dist(trip(hi), me);
      FOR k IN 1 .. trip.COUNT LOOP
        minlat := LEAST(minlat, trip(k).lat); maxlat := GREATEST(maxlat, trip(k).lat);
        minlng := LEAST(minlng, trip(k).lng); maxlng := GREATEST(maxlng, trip(k).lng);
      END LOOP;
      FOR k IN 1 .. va.COUNT LOOP
        -- quick skip: outside the trip's box (+ ~150 m)
        IF va(k).lat < minlat - 0.0015 OR va(k).lat > maxlat + 0.0015 OR va(k).lng < minlng - 0.0015 OR va(k).lng > maxlng + 0.0015 THEN
          pf := NULL; CONTINUE;
        END IF;
        nearest(va(k), trip, hd, hi);
        IF hd >= c_overlap THEN pf := NULL; CONTINUE; END IF;
        sm := tc(hi) + dist(trip(hi), va(k)) - s0;
        IF sm < -30 THEN pf := NULL; CONTINUE; END IF;
        ta := vc(k) / pace_v;
        tcv := GREATEST(0, sm) / pace_me;
        f := ta - tcv;
        IF ABS(f) <= c_meet_s OR (pf IS NOT NULL AND SIGN(pf) <> SIGN(f)) THEN
          o_eta := ta; o_road := vc(k); o_where := GREATEST(0, sm); mi := k;
          o_dir := CASE WHEN pmi IS NULL THEN CASE WHEN sm < 150 THEN 'here' ELSE 'same' END
                        WHEN hi >= pmi THEN 'same' ELSE 'opposite' END;
          EXIT;
        END IF;
        pf := f; pmi := hi;
      END LOOP;
    END IF;
    IF mi IS NOT NULL AND jams IS NOT NULL THEN
      SELECT NVL(MAX(l), 0) INTO lv FROM JSON_TABLE(jams, '$[*]' COLUMNS (i NUMBER PATH '$[0]', l NUMBER PATH '$[1]'))
       WHERE ABS(i + 1 - mi) <= 8;
      o_heavy := lv >= 2;
    END IF;
  END meet;

  PROCEDURE dispatch IS
    now_l    DATE := CAST(SYS_EXTRACT_UTC(SYSTIMESTAMP) AS DATE) + 4 / 24;   -- Mauritius time
    dow      PLS_INTEGER := TRUNC(now_l) - TRUNC(now_l, 'IW') + 1;          -- Monday = 1
    now_min  NUMBER := (now_l - TRUNC(now_l)) * 1440;
    trip     line_t; tc num_t;
    va       line_t; vc num_t;
    me       pt_t;
    pace_me  BINARY_DOUBLE;
    eta      BINARY_DOUBLE; road BINARY_DOUBLE; whr BINARY_DOUBLE; heavy BOOLEAN; dir VARCHAR2(10);
    have     BOOLEAN;
    ms       NUMBER;
    prev     lr_push_state%ROWTYPE;
    win      NUMBER;
    title    VARCHAR2(200); body VARCHAR2(600);
    word     VARCHAR2(30);
    d        BINARY_DOUBLE; di PLS_INTEGER;
    TYPE seen_t IS TABLE OF BOOLEAN INDEX BY VARCHAR2(70);
    seen     seen_t;
  BEGIN
    FOR s IN (SELECT * FROM lr_push_sub) LOOP
      have := FALSE;
      trip.DELETE; tc.DELETE;
      -- 1) the driver's live position (page open in the last 3 min) …
      IF s.pos_at > SYSTIMESTAMP - INTERVAL '3' MINUTE THEN
        me := pt(s.last_lat, s.last_lng); have := TRUE; pace_me := 0.5;
        FOR t IN (SELECT * FROM lr_push_trip WHERE sub_id = s.id AND SUBSTR(days, dow, 1) = '1'
                    AND now_min BETWEEN depart_min - 20 AND depart_min + duration_s / 60 + 30) LOOP
          trip := load_line(t.line); tc := cumulative(trip);
          nearest(me, trip, d, di);
          IF d < 300 THEN pace_me := tc(tc.COUNT) / t.duration_s; ELSE trip.DELETE; tc.DELETE; END IF;
          EXIT;
        END LOOP;
      ELSE
        -- 2) … or where their usual trip puts them right now
        FOR t IN (SELECT * FROM lr_push_trip WHERE sub_id = s.id AND SUBSTR(days, dow, 1) = '1'
                    AND now_min BETWEEN depart_min - 10 AND depart_min + duration_s / 60 + 15
                  ORDER BY depart_min) LOOP
          trip := load_line(t.line); tc := cumulative(trip);
          pace_me := tc(tc.COUNT) / t.duration_s;
          me := point_at(trip, tc, GREATEST(0, (now_min - t.depart_min) * 60) * pace_me);
          have := TRUE;
          EXIT;
        END LOOP;
      END IF;
      CONTINUE WHEN NOT have;

      FOR v IN (SELECT l.unit_id, l.lat, l.lng, l.ahead, l.pace, l.jams, u.kind
                  FROM lr_live l JOIN lr_units u ON u.id = REGEXP_SUBSTR(l.unit_id, '^[^#]+')
                 WHERE l.updated > SYSTIMESTAMP - INTERVAL '20' SECOND AND u.kind <> 'police' AND l.ahead IS NOT NULL) LOOP
        seen(s.id || '|' || v.unit_id) := TRUE;
        va := load_line(v.ahead); vc := cumulative(va);
        CONTINUE WHEN va.COUNT < 2;
        meet(me, trip, tc, GREATEST(pace_me, 0.5), va, vc, CASE WHEN v.pace > 1 THEN v.pace ELSE 14 END, v.jams,
             eta, road, whr, heavy, dir);
        BEGIN
          SELECT * INTO prev FROM lr_push_state WHERE sub_id = s.id AND vehicle = v.unit_id;
        EXCEPTION WHEN NO_DATA_FOUND THEN prev.sub_id := NULL;
        END;
        word := CASE v.kind WHEN 'fire' THEN 'fire engine' ELSE 'ambulance' END;
        win := CASE WHEN heavy THEN 40 ELSE 30 END * 60;
        IF eta IS NOT NULL AND eta <= win AND NVL(prev.passed, 0) = 0 THEN
          ms := CASE WHEN eta < 45 OR road < 700 THEN 0
                     WHEN eta <= 60 THEN 1 WHEN eta <= 120 THEN 2 WHEN eta <= 180 THEN 3 WHEN eta <= 300 THEN 5
                     WHEN eta <= 600 THEN 10 WHEN eta <= 900 THEN 15 WHEN eta <= 1200 THEN 20 ELSE 30 END;
          IF prev.sub_id IS NULL OR ms < prev.milestone THEN
            IF ms = 0 THEN
              title := INITCAP(SUBSTR(word, 1, 1)) || SUBSTR(word, 2) || ' very close · give way now';
              body := 'Keep left, slow down and give way now.';
            ELSE
              title := INITCAP(SUBSTR(word, 1, 1)) || SUBSTR(word, 2) ||
                       CASE dir WHEN 'same' THEN ' will catch up with you' WHEN 'opposite' THEN ' will pass you, coming the other way' ELSE ' will reach you' END ||
                       ' · in ' || mins_text(eta);
              body := CASE WHEN whr < 150 THEN 'Where you are. ' ELSE 'About ' || ROUND(whr / 1000, 1) || ' km along your route. ' END ||
                      CASE WHEN heavy THEN 'Traffic is heavy there: start making a clear lane now. Move left and do not block junctions.'
                           ELSE 'Keep left and give way when it reaches you, or take another route.' END;
            END IF;
            note(s.id, v.unit_id, 'alert', title, body, ROUND(eta), v.lat, v.lng);
            MERGE INTO lr_push_state st USING (SELECT s.id sid, v.unit_id vid FROM dual) x
               ON (st.sub_id = x.sid AND st.vehicle = x.vid)
             WHEN MATCHED THEN UPDATE SET milestone = ms, last_eta = eta, updated = SYSTIMESTAMP
             WHEN NOT MATCHED THEN INSERT (sub_id, vehicle, milestone, last_eta) VALUES (x.sid, x.vid, ms, eta);
          ELSE
            UPDATE lr_push_state SET last_eta = eta, updated = SYSTIMESTAMP WHERE sub_id = s.id AND vehicle = v.unit_id;
          END IF;
          COMMIT;
        ELSIF prev.sub_id IS NOT NULL AND NVL(prev.passed, 0) = 0 AND prev.last_eta < 150
              AND prev.updated < SYSTIMESTAMP - INTERVAL '4' SECOND THEN
          -- it was about to reach the driver and no longer meets them: it has gone past
          note(s.id, v.unit_id, 'passed', 'The ' || word || ' has passed', 'Thank you for giving way. You can continue normally.', 0, v.lat, v.lng);
          UPDATE lr_push_state SET passed = 1, updated = SYSTIMESTAMP WHERE sub_id = s.id AND vehicle = v.unit_id;
          COMMIT;
        END IF;
      END LOOP;
    END LOOP;
    -- tidy up
    DELETE FROM lr_push_state WHERE updated < SYSTIMESTAMP - INTERVAL '1' HOUR;
    DELETE FROM lr_push_note WHERE created < SYSTIMESTAMP - INTERVAL '1' DAY;
    DELETE FROM lr_vapid WHERE exp < SYS_EXTRACT_UTC(SYSTIMESTAMP);
    COMMIT;
  END dispatch;

END liferoute_phone;
/

BEGIN
  FOR p IN (SELECT 'subscribe' pat, 'subscribe' proc FROM dual UNION ALL
            SELECT 'trip', 'trip_add' FROM dual UNION ALL
            SELECT 'trips', 'trips' FROM dual UNION ALL
            SELECT 'untrip', 'trip_delete' FROM dual UNION ALL
            SELECT 'pos', 'pos' FROM dual UNION ALL
            SELECT 'inbox', 'inbox' FROM dual UNION ALL
            SELECT 'test', 'test' FROM dual UNION ALL
            SELECT 'unsubscribe', 'unsubscribe' FROM dual) LOOP
    ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'phone/' || p.pat);
    ORDS.DEFINE_HANDLER(p_module_name => 'liferoute.api', p_pattern => 'phone/' || p.pat, p_method => 'POST',
      p_source_type => ORDS.source_type_plsql, p_source => 'BEGIN liferoute_phone.' || p.proc || '(:body); END;');
  END LOOP;
  COMMIT;
END;
/

BEGIN
  BEGIN DBMS_SCHEDULER.drop_job('LR_PHONE_DISPATCH', force => TRUE); EXCEPTION WHEN OTHERS THEN NULL; END;
  DBMS_SCHEDULER.create_job(
    job_name        => 'LR_PHONE_DISPATCH',
    job_type        => 'PLSQL_BLOCK',
    job_action      => 'BEGIN liferoute_phone.dispatch; END;',
    repeat_interval => 'FREQ=SECONDLY;INTERVAL=10',
    enabled         => TRUE,
    comments        => 'LifeRoute: phone alerts (web push) every 10 s');
END;
/
