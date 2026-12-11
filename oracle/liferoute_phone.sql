-- =====================================================================
-- LifeRoute — free alerts on Android phones (web push, no app)
--
-- A driver opens the LifeRoute phone page once, allows notifications and
-- saves their usual trips. Every 10 seconds the dispatcher below checks the
-- live emergency vehicles against each driver's trip (the same "will they
-- meet?" prediction as the Google Maps extension) and, when one will reach
-- them, sends a push through the browser's free push service. The push has
-- no content (nothing to encrypt): the phone asks /phone/inbox for the text.
-- Chrome shows it even when closed (ringing + vibrating); while the phone's
-- voice mode is on, the page speaks it, also with the screen locked.
--
-- Demo for the jury (one phone): /phone/demo sends a demo emergency vehicle
-- (ambulance, fire engine or police car, at random) along a
-- real road route to the phone; the 2 s job "drive" moves it and publishes
-- it in lr_live like a real crew, so it also shows on the website and in the
-- Google Maps extension.
--
-- VAPID: push services require a signed sender token. The private key stays
-- on the developer's computer; short-lived tokens are signed there in advance
-- and stored in lr_vapid (each valid for < 24 h, one used at a time).
--
--   POST /ords/admin/liferoute/phone/subscribe   {endpoint}                 -> {id, secret}
--   POST /ords/admin/liferoute/phone/trip        {id, secret, name, days, depart, duration, line}
--   POST /ords/admin/liferoute/phone/trips       {id, secret}               -> {trips:[...]}
--   POST /ords/admin/liferoute/phone/untrip      {id, secret, trip}
--   POST /ords/admin/liferoute/phone/pos         {id, secret, p:[lat,lng], age}  (voice alerts on: last GPS fix, age = s since the fix)
--   POST /ords/admin/liferoute/phone/now         {id, secret, line, duration}    (the trip being driven now)
--   POST /ords/admin/liferoute/phone/endnow      {id, secret}
--   POST /ords/admin/liferoute/phone/inbox       {endpoint} | {id, secret}  -> latest alert
--   POST /ords/admin/liferoute/phone/test        {id, secret}               (send a test alert)
--   POST /ords/admin/liferoute/phone/unsubscribe {id, secret}
--   POST /ords/admin/liferoute/phone/demo        {id, secret, line, here, seconds} -> {eta, speed, distance}
--   POST /ords/admin/liferoute/phone/undemo      {id, secret}
--   POST /ords/admin/liferoute/phone/flood       {id, secret, at:[lat,lng]}   (demo: a flooded road on the driver's way)
--   POST /ords/admin/liferoute/phone/unflood     {id, secret}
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

-- Demo for the jury: one demo ambulance per phone, driven by the server along a
-- real road route to the phone's location (and a little beyond).
CREATE TABLE IF NOT EXISTS lr_demo (
  sub_id    VARCHAR2(32) PRIMARY KEY REFERENCES lr_push_sub(id) ON DELETE CASCADE,
  unit_id   VARCHAR2(30) NOT NULL,
  line      CLOB CHECK (line IS JSON),
  len_m     NUMBER NOT NULL,
  here_lat  NUMBER(9,6) NOT NULL,
  here_lng  NUMBER(9,6) NOT NULL,
  here_m    NUMBER NOT NULL,          -- distance along the route where the phone is
  speed     NUMBER(6,2) NOT NULL,     -- m/s
  started   TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

-- the demo units: nobody can sign in with them (random PIN hash)
MERGE INTO lr_units u
USING (SELECT 'AMB-DEMO' id, 'ambulance' kind, 'SAMU ambulance (demo)' service FROM dual UNION ALL
       SELECT 'FIRE-DEMO', 'fire', 'Fire and Rescue Service (demo)' FROM dual UNION ALL
       SELECT 'POL-DEMO', 'police', 'Police (demo)' FROM dual) s
ON (u.id = s.id)
WHEN NOT MATCHED THEN INSERT (id, kind, service, pin_hash) VALUES (s.id, s.kind, s.service, DBMS_CRYPTO.RANDOMBYTES(32))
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
  PROCEDURE now_start(p_body BLOB);
  PROCEDURE now_end(p_body BLOB);
  PROCEDURE inbox(p_body BLOB);
  PROCEDURE test(p_body BLOB);
  PROCEDURE unsubscribe(p_body BLOB);
  PROCEDURE demo_start(p_body BLOB);
  PROCEDURE demo_stop(p_body BLOB);
  PROCEDURE flood_start(p_body BLOB);
  PROCEDURE flood_stop(p_body BLOB);
  -- run every 10 s by the scheduler
  PROCEDURE dispatch;
  -- run every 2 s: moves the demo ambulances
  PROCEDURE drive;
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
    SELECT COUNT(*) INTO l_n FROM lr_push_trip WHERE sub_id = l_sub AND name <> '__now__';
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
    FOR r IN (SELECT * FROM lr_push_trip WHERE sub_id = l_sub AND name <> '__now__' ORDER BY depart_min) LOOP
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
    l_age NUMBER;
  BEGIN
    l_sub := auth(l_in);
    l_p := l_in.get_array('p');
    IF l_p IS NULL THEN fail(400, 'Position missing.'); END IF;
    l_lat := l_p.get_number(0); l_lng := l_p.get_number(1);
    IF l_lat NOT BETWEEN -21 AND -19.5 OR l_lng NOT BETWEEN 57 AND 58 THEN fail(400, 'Position outside Mauritius.'); END IF;
    -- Chrome gives no GPS to a page in the background: the phone keeps sending its last fix and how old it is
    l_age := GREATEST(0, LEAST(NVL(l_in.get_number('age'), 0), 7200));
    UPDATE lr_push_sub SET last_lat = l_lat, last_lng = l_lng, pos_at = SYSTIMESTAMP - NUMTODSINTERVAL(l_age, 'SECOND') WHERE id = l_sub;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END pos;

  /**
   * The trip the driver starts now (voice alerts + Google Maps navigation):
   * {id, secret, line:[[lat,lng]...], duration}. While Chrome has no GPS in the
   * background, the dispatcher moves the driver along it at its usual speed.
   */
  PROCEDURE now_start(p_body BLOB) IS
    l_in   JSON_OBJECT_T := body_json(p_body);
    l_sub  VARCHAR2(32);
    l_arr  JSON_ARRAY_T;
    l_line JSON_ARRAY_T := JSON_ARRAY_T();
    l_pair JSON_ARRAY_T;
    l_clob CLOB;
    l_ln   line_t; l_c num_t;
    l_dur  NUMBER; l_len NUMBER; l_min NUMBER;
    now_l  DATE := CAST(SYS_EXTRACT_UTC(SYSTIMESTAMP) AS DATE) + 4 / 24;   -- Mauritius time
  BEGIN
    l_sub := auth(l_in);
    l_arr := l_in.get_array('line');
    IF l_arr IS NULL OR l_arr.get_size < 2 OR l_arr.get_size > 400 THEN fail(400, 'Invalid route.'); END IF;
    l_dur := l_in.get_number('duration');
    IF l_dur IS NULL OR l_dur < 30 OR l_dur > 6 * 3600 THEN fail(400, 'Invalid trip duration.'); END IF;
    FOR i IN 0 .. l_arr.get_size - 1 LOOP
      l_pair := JSON_ARRAY_T();
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(0), 5));
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(1), 5));
      l_line.append(l_pair);
    END LOOP;
    l_clob := l_line.to_clob;
    l_ln := load_line(l_clob); l_c := cumulative(l_ln);
    l_len := ROUND(l_c(l_c.COUNT));
    l_min := TRUNC((now_l - TRUNC(now_l)) * 1440);
    DELETE FROM lr_push_trip WHERE sub_id = l_sub AND name = '__now__';
    INSERT INTO lr_push_trip (id, sub_id, name, days, depart_min, duration_s, len_m, line)
    VALUES (LOWER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(8))), l_sub, '__now__', '1111111', l_min, ROUND(l_dur), l_len, l_clob);
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END now_start;

  PROCEDURE now_end(p_body BLOB) IS
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(body_json(p_body));
    DELETE FROM lr_push_trip WHERE sub_id = l_sub AND name = '__now__';
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END now_end;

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
      l_out.put('at', TO_CHAR(r.created, 'YYYYMMDDHH24MISSFF3'));
      -- the same anonymous ID the live map uses, so the phone shows the vehicle this alert is about
      IF r.vehicle <> 'test' THEN
        l_out.put('ev', 'EV-' || SUBSTR(LOWER(RAWTOHEX(DBMS_CRYPTO.HASH(UTL_RAW.CAST_TO_RAW(r.vehicle || TO_CHAR(SYSDATE, 'YYYYMMDD')), DBMS_CRYPTO.HASH_SH256))), 1, 6));
      END IF;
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

  -- ---------------------------------------------------------------- demo ambulance
  /**
   * {id, secret, line:[[lat,lng]...], here:[lat,lng], seconds}
   * line: road route from the ambulance's start, through the phone, a little beyond.
   * seconds: how long it takes to reach the phone.
   */
  PROCEDURE demo_start(p_body BLOB) IS
    l_in   JSON_OBJECT_T := body_json(p_body);
    l_sub  VARCHAR2(32);
    l_arr  JSON_ARRAY_T;
    l_line JSON_ARRAY_T := JSON_ARRAY_T();
    l_pair JSON_ARRAY_T;
    l_here JSON_ARRAY_T;
    l_clob CLOB;
    l_ln   line_t; l_c num_t;
    l_hp   pt_t; d BINARY_DOUBLE; di PLS_INTEGER;
    l_hm   NUMBER; l_secs NUMBER; l_speed NUMBER;
    l_len  NUMBER; l_lat NUMBER; l_lng NUMBER;
    l_pick PLS_INTEGER; l_kind VARCHAR2(20);
    l_unit VARCHAR2(30);
    l_n    PLS_INTEGER;
    l_out  JSON_OBJECT_T := JSON_OBJECT_T();
  BEGIN
    l_sub := auth(l_in);
    SELECT COUNT(*) INTO l_n FROM lr_demo WHERE sub_id <> l_sub;
    IF l_n >= 5 THEN fail(429, 'Too many demos are running. Try again in a few minutes.'); END IF;
    l_arr := l_in.get_array('line');
    IF l_arr IS NULL OR l_arr.get_size < 2 OR l_arr.get_size > 1000 THEN fail(400, 'Invalid route.'); END IF;
    FOR i IN 0 .. l_arr.get_size - 1 LOOP
      l_pair := JSON_ARRAY_T();
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(0), 5));
      l_pair.append(ROUND(TREAT(l_arr.get(i) AS JSON_ARRAY_T).get_number(1), 5));
      l_line.append(l_pair);
    END LOOP;
    l_clob := l_line.to_clob;
    l_ln := load_line(l_clob); l_c := cumulative(l_ln);
    l_here := l_in.get_array('here');
    IF l_here IS NULL THEN fail(400, 'Position missing.'); END IF;
    l_hp := pt(l_here.get_number(0), l_here.get_number(1));
    IF l_hp.lat NOT BETWEEN -21 AND -19.5 OR l_hp.lng NOT BETWEEN 57 AND 58 THEN fail(400, 'The demo works in Mauritius only.'); END IF;
    nearest(l_hp, l_ln, d, di);
    IF d > 150 THEN fail(400, 'The route does not pass your position.'); END IF;
    l_hm := l_c(di) + dist(l_ln(di), l_hp);
    IF l_hm < 400 THEN fail(400, 'The route is too short.'); END IF;
    l_hp := point_at(l_ln, l_c, l_hm);              -- the phone's position, on the road
    l_secs := NVL(l_in.get_number('seconds'), 180);
    IF l_secs < 60 OR l_secs > 1800 THEN fail(400, 'Choose between 1 and 30 minutes.'); END IF;
    l_speed := ROUND(GREATEST(5, LEAST(35, l_hm / l_secs)), 2);
    -- an emergency vehicle picked at random: ambulance, fire engine or police car
    l_pick := TRUNC(DBMS_RANDOM.VALUE(0, 3));
    l_kind := CASE l_pick WHEN 0 THEN 'ambulance' WHEN 1 THEN 'fire' ELSE 'police' END;
    l_unit := CASE l_pick WHEN 0 THEN 'AMB' WHEN 1 THEN 'FIRE' ELSE 'POL' END || '-DEMO#' || SUBSTR(l_sub, 1, 8);
    DELETE FROM lr_live WHERE unit_id LIKE '%-DEMO#' || SUBSTR(l_sub, 1, 8);
    DELETE FROM lr_push_state WHERE sub_id = l_sub AND vehicle LIKE '%-DEMO#%';
    DELETE FROM lr_push_note WHERE sub_id = l_sub;
    l_len := ROUND(l_c(l_c.COUNT)); l_lat := ROUND(l_hp.lat, 6); l_lng := ROUND(l_hp.lng, 6);
    MERGE INTO lr_demo dm USING (SELECT l_sub sid FROM dual) x ON (dm.sub_id = x.sid)
     WHEN MATCHED THEN UPDATE SET unit_id = l_unit, line = l_clob, len_m = l_len, here_lat = l_lat, here_lng = l_lng,
                                  here_m = ROUND(l_hm), speed = l_speed, started = SYSTIMESTAMP
     WHEN NOT MATCHED THEN INSERT (sub_id, unit_id, line, len_m, here_lat, here_lng, here_m, speed)
                           VALUES (l_sub, l_unit, l_clob, l_len, l_lat, l_lng, ROUND(l_hm), l_speed);
    COMMIT;
    drive;
    l_out.put('ok', TRUE);
    l_out.put('kind', l_kind);
    l_out.put('eta', ROUND(l_hm / l_speed));
    l_out.put('speed', l_speed);
    l_out.put('distance', ROUND(l_hm));
    send(200, l_out.to_clob);
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END demo_start;

  PROCEDURE demo_stop(p_body BLOB) IS
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(body_json(p_body));
    DELETE FROM lr_live WHERE unit_id LIKE '%-DEMO#' || SUBSTR(l_sub, 1, 8);
    DELETE FROM lr_push_state WHERE sub_id = l_sub AND vehicle LIKE '%-DEMO#%';
    DELETE FROM lr_demo WHERE sub_id = l_sub;
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END demo_stop;

  /**
   * Demo: a flooded road (30 cm of water) on the driver's way, at {at:[lat,lng]}.
   * Like a water sensor's flood: crews are re-routed and the dispatcher warns the driver.
   */
  PROCEDURE flood_start(p_body BLOB) IS
    l_in  JSON_OBJECT_T := body_json(p_body);
    l_sub VARCHAR2(32);
    l_at  JSON_ARRAY_T;
    l_lat NUMBER; l_lng NUMBER;
    l_oid VARCHAR2(40);
  BEGIN
    l_sub := auth(l_in);
    l_at := l_in.get_array('at');
    IF l_at IS NULL THEN fail(400, 'Flood position missing.'); END IF;
    l_lat := ROUND(l_at.get_number(0), 6); l_lng := ROUND(l_at.get_number(1), 6);
    IF l_lat NOT BETWEEN -21 AND -19.5 OR l_lng NOT BETWEEN 57 AND 58 THEN fail(400, 'The demo works in Mauritius only.'); END IF;
    l_oid := 'FLOOD-DEMO-' || SUBSTR(l_sub, 1, 8);
    DELETE FROM lr_push_state WHERE sub_id = l_sub AND vehicle = l_oid;    -- warn again for a new demo
    MERGE INTO lr_obs o USING (SELECT l_oid id FROM dual) x ON (o.id = x.id)
     WHEN MATCHED THEN UPDATE SET lat = l_lat, lng = l_lng, depth_cm = 30, created = SYSTIMESTAMP
     WHEN NOT MATCHED THEN INSERT (id, type, label, lat, lng, source, depth_cm)
                           VALUES (l_oid, 'flooding', 'Flooded road · 30 cm of water (demo)', l_lat, l_lng, 'Demo flood', 30);
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END flood_start;

  PROCEDURE flood_stop(p_body BLOB) IS
    l_sub VARCHAR2(32);
  BEGIN
    l_sub := auth(body_json(p_body));
    DELETE FROM lr_obs WHERE id = 'FLOOD-DEMO-' || SUBSTR(l_sub, 1, 8);
    COMMIT;
    send(200, '{"ok":true}');
  EXCEPTION WHEN OTHERS THEN ROLLBACK; send_error;
  END flood_stop;

  /** Moves every demo ambulance to where it is now and publishes it like a real crew would. */
  PROCEDURE drive IS
    l_ln  line_t; l_c num_t;
    m     BINARY_DOUBLE;
    p     pt_t; nx pt_t;
    l_ah  JSON_ARRAY_T; l_pr JSON_ARRAY_T;
    l_rem PLS_INTEGER; l_step PLS_INTEGER; l_first PLS_INTEGER;
    l_hd  NUMBER;
    l_ahc CLOB;
    l_unit VARCHAR2(30); l_line CLOB; l_speed NUMBER; l_lat NUMBER; l_lng NUMBER; l_eta NUMBER;
  BEGIN
    -- demo ambulances whose demo ended; demo floods after 15 minutes
    DELETE FROM lr_live WHERE unit_id LIKE '%-DEMO#%' AND unit_id NOT IN (SELECT unit_id FROM lr_demo);
    DELETE FROM lr_obs WHERE id LIKE 'FLOOD-DEMO-%' AND created < SYSTIMESTAMP - INTERVAL '15' MINUTE;
    FOR dm IN (SELECT d.*, EXTRACT(DAY FROM (SYSTIMESTAMP - d.started)) * 86400 + EXTRACT(HOUR FROM (SYSTIMESTAMP - d.started)) * 3600
                          + EXTRACT(MINUTE FROM (SYSTIMESTAMP - d.started)) * 60 + EXTRACT(SECOND FROM (SYSTIMESTAMP - d.started)) secs
                 FROM lr_demo d) LOOP
      m := dm.secs * dm.speed;
      IF m >= dm.len_m OR dm.secs > 3600 THEN
        l_unit := dm.unit_id; DELETE FROM lr_live WHERE unit_id = l_unit;
        l_unit := dm.sub_id; DELETE FROM lr_demo WHERE sub_id = l_unit;
        COMMIT;
        CONTINUE;
      END IF;
      l_ln := load_line(dm.line); l_c := cumulative(l_ln);
      p := point_at(l_ln, l_c, m);
      -- the road ahead (as a crew's app sends it): from here to the end, at most ~380 points
      l_first := l_c.COUNT;
      FOR i IN 1 .. l_c.COUNT LOOP IF l_c(i) > m THEN l_first := i; EXIT; END IF; END LOOP;
      l_rem := l_c.COUNT - l_first + 1;
      l_step := GREATEST(1, CEIL(l_rem / 380));
      l_ah := JSON_ARRAY_T();
      l_pr := JSON_ARRAY_T(); l_pr.append(ROUND(p.lat, 6)); l_pr.append(ROUND(p.lng, 6)); l_ah.append(l_pr);
      FOR i IN l_first .. l_c.COUNT LOOP
        IF MOD(i - l_first, l_step) = 0 OR i = l_c.COUNT THEN
          l_pr := JSON_ARRAY_T(); l_pr.append(l_ln(i).lat); l_pr.append(l_ln(i).lng); l_ah.append(l_pr);
        END IF;
      END LOOP;
      l_ahc := l_ah.to_clob;
      nx := l_ln(l_first);
      l_hd := ROUND(MOD(ATAN2((nx.lng - p.lng) * COS(p.lat * c_rad), nx.lat - p.lat) / c_rad + 360, 360), 1);
      l_unit := dm.unit_id; l_line := dm.line; l_speed := dm.speed;
      l_lat := ROUND(p.lat, 6); l_lng := ROUND(p.lng, 6); l_eta := ROUND((dm.len_m - m) / dm.speed);
      MERGE INTO lr_live v USING (SELECT l_unit uid_ FROM dual) x ON (v.unit_id = x.uid_)
       WHEN MATCHED THEN UPDATE SET lat = l_lat, lng = l_lng, heading = l_hd, ahead = l_ahc, line = l_line,
                                    dest = 'Demo', eta = l_eta, pace = l_speed, jams = NULL, updated = SYSTIMESTAMP
       WHEN NOT MATCHED THEN INSERT (unit_id, lat, lng, heading, ahead, line, dest, eta, pace, updated)
                             VALUES (l_unit, l_lat, l_lng, l_hd, l_ahc, l_line, 'Demo', l_eta, l_speed, SYSTIMESTAMP);
      COMMIT;
    END LOOP;
  END drive;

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
    fix_age  NUMBER;
    TYPE seen_t IS TABLE OF BOOLEAN INDEX BY VARCHAR2(70);
    seen     seen_t;
  BEGIN
    FOR s IN (SELECT * FROM lr_push_sub) LOOP
      have := FALSE;
      trip.DELETE; tc.DELETE;
      -- 0) demo for the jury: the phone waits where it started the demo (on the demo ambulance's road)
      FOR dm IN (SELECT here_lat, here_lng FROM lr_demo WHERE sub_id = s.id) LOOP
        me := pt(dm.here_lat, dm.here_lng); have := TRUE; pace_me := 0.5;
      END LOOP;
      IF have THEN NULL;
      ELSIF s.pos_at > SYSTIMESTAMP - INTERVAL '45' MINUTE AND s.last_lat IS NOT NULL THEN
        -- 1) the driver's last GPS fix …
        fix_age := EXTRACT(DAY FROM (SYSTIMESTAMP - s.pos_at)) * 86400 + EXTRACT(HOUR FROM (SYSTIMESTAMP - s.pos_at)) * 3600
                 + EXTRACT(MINUTE FROM (SYSTIMESTAMP - s.pos_at)) * 60 + EXTRACT(SECOND FROM (SYSTIMESTAMP - s.pos_at));
        me := pt(s.last_lat, s.last_lng); pace_me := 0.5;
        have := fix_age < 180;
        -- … on the trip they are driving (started now, or a usual trip at this time): while the
        -- phone has no new fix (Chrome in the background), move them along it at its usual speed
        FOR t IN (SELECT * FROM lr_push_trip WHERE sub_id = s.id AND SUBSTR(days, dow, 1) = '1'
                    AND now_min BETWEEN depart_min - 20 AND depart_min + duration_s / 60 + 30
                  ORDER BY CASE WHEN name = '__now__' THEN 0 ELSE 1 END, depart_min) LOOP
          trip := load_line(t.line); tc := cumulative(trip);
          nearest(me, trip, d, di);
          IF d < 300 THEN
            pace_me := tc(tc.COUNT) / t.duration_s; have := TRUE;
            IF fix_age > 15 THEN
              me := point_at(trip, tc, LEAST(tc(tc.COUNT), tc(di) + dist(trip(di), me) + fix_age * pace_me));
            END IF;
          ELSE trip.DELETE; tc.DELETE;
          END IF;
          EXIT;
        END LOOP;
      END IF;
      IF NOT have THEN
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
      -- a flooded road this driver was warned about is open again (solved by a fire crew, or the water went down)
      FOR st IN (SELECT ps.vehicle, ws.name FROM lr_push_state ps LEFT JOIN lr_sensors ws ON ps.vehicle = 'FLOOD-' || ws.id
                  WHERE ps.sub_id = s.id AND ps.vehicle LIKE 'FLOOD-%'
                    AND NOT EXISTS (SELECT 1 FROM lr_obs o WHERE o.id = ps.vehicle)) LOOP
        note(s.id, st.vehicle, 'reopened', 'Road open again' || CASE WHEN st.name IS NOT NULL THEN ' · ' || st.name END,
             'The flooded road' || CASE WHEN st.name IS NOT NULL THEN ' at ' || st.name END || ' has been cleared. You can use it again.',
             NULL, NULL, NULL);
        DELETE FROM lr_push_state WHERE sub_id = s.id AND vehicle = st.vehicle;
        COMMIT;
      END LOOP;
      CONTINUE WHEN NOT have;

      FOR v IN (SELECT l.unit_id, l.lat, l.lng, l.ahead, l.pace, l.jams, u.kind
                  FROM lr_live l JOIN lr_units u ON u.id = REGEXP_SUBSTR(l.unit_id, '^[^#]+')
                 WHERE l.updated > SYSTIMESTAMP - INTERVAL '20' SECOND AND l.ahead IS NOT NULL) LOOP
        seen(s.id || '|' || v.unit_id) := TRUE;
        va := load_line(v.ahead); vc := cumulative(va);
        CONTINUE WHEN va.COUNT < 2;
        meet(me, trip, tc, GREATEST(pace_me, 0.5), va, vc, CASE WHEN v.pace > 1 THEN v.pace ELSE 14 END, v.jams,
             eta, road, whr, heavy, dir);
        BEGIN
          SELECT * INTO prev FROM lr_push_state WHERE sub_id = s.id AND vehicle = v.unit_id;
        EXCEPTION WHEN NO_DATA_FOUND THEN prev.sub_id := NULL;
        END;
        word := CASE v.kind WHEN 'fire' THEN 'fire engine' WHEN 'police' THEN 'police car' ELSE 'ambulance' END;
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

      -- flooded roads nearby (Wi-Fi water sensors): warn the driver once per flood
      FOR f IN (SELECT o.id, o.lat, o.lng, o.depth_cm, ws.name FROM lr_obs o LEFT JOIN lr_sensors ws ON o.id = 'FLOOD-' || ws.id
                 WHERE o.type = 'flooding' AND o.depth_cm >= 15 AND o.created > SYSTIMESTAMP - INTERVAL '10' MINUTE) LOOP
        d := dist(me, pt(f.lat, f.lng));
        CONTINUE WHEN d > 1500;
        BEGIN
          SELECT * INTO prev FROM lr_push_state WHERE sub_id = s.id AND vehicle = f.id;
        EXCEPTION WHEN NO_DATA_FOUND THEN prev.sub_id := NULL;
        END;
        IF prev.sub_id IS NULL THEN
          note(s.id, f.id, 'flood', 'Road flooded ahead · ' || CASE WHEN d < 200 THEN 'here'
                                                                  WHEN d < 1000 THEN TO_CHAR(ROUND(d / 100) * 100, 'FM9990') || ' m away'
                                                                  ELSE TO_CHAR(ROUND(d / 1000, 1), 'FM90.0') || ' km away' END,
               'Water ' || ROUND(f.depth_cm) || ' cm deep' || CASE WHEN f.name IS NOT NULL THEN ' at ' || f.name END
               || '. Do not drive through it: take another route.', NULL, f.lat, f.lng);
          INSERT INTO lr_push_state (sub_id, vehicle, milestone, last_eta, passed) VALUES (s.id, f.id, 0, 0, 1);
        ELSE
          UPDATE lr_push_state SET updated = SYSTIMESTAMP WHERE sub_id = s.id AND vehicle = f.id;
        END IF;
        COMMIT;
      END LOOP;
    END LOOP;
    -- tidy up
    DELETE FROM lr_push_state WHERE updated < SYSTIMESTAMP - INTERVAL '1' HOUR;
    DELETE FROM lr_push_note WHERE created < SYSTIMESTAMP - INTERVAL '1' DAY;
    DELETE FROM lr_push_trip WHERE name = '__now__' AND created < SYSTIMESTAMP - INTERVAL '6' HOUR;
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
            SELECT 'unsubscribe', 'unsubscribe' FROM dual UNION ALL
            SELECT 'demo', 'demo_start' FROM dual UNION ALL
            SELECT 'flood', 'flood_start' FROM dual UNION ALL
            SELECT 'unflood', 'flood_stop' FROM dual UNION ALL
            SELECT 'now', 'now_start' FROM dual UNION ALL
            SELECT 'endnow', 'now_end' FROM dual UNION ALL
            SELECT 'undemo', 'demo_stop' FROM dual) LOOP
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
  BEGIN DBMS_SCHEDULER.drop_job('LR_PHONE_DEMO', force => TRUE); EXCEPTION WHEN OTHERS THEN NULL; END;
  DBMS_SCHEDULER.create_job(
    job_name        => 'LR_PHONE_DEMO',
    job_type        => 'PLSQL_BLOCK',
    job_action      => 'BEGIN liferoute_phone.drive; END;',
    repeat_interval => 'FREQ=SECONDLY;INTERVAL=2',
    enabled         => FALSE,
    comments        => 'LifeRoute: moves the demo ambulances every 2 s');
  DBMS_SCHEDULER.set_attribute('LR_PHONE_DEMO', 'logging_level', DBMS_SCHEDULER.logging_off);
  DBMS_SCHEDULER.enable('LR_PHONE_DEMO');
END;
/
