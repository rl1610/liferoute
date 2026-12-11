-- =====================================================================
-- LifeRoute — road-camera analysis with Oracle AI
--
-- Runs inside the Oracle Autonomous Database (same database and OCI
-- credential as SpyTrash, separate package, tables and URL).
--
--   POST https://<db-host>/ords/admin/liferoute/analyse?when=Tue%2008:00
--        body: raw camera image (JPEG/PNG/WebP, max 3 MB)
--        when: day and time the camera image stands for (Mauritius time)
--        ->   {"congestion":"free|moderate|heavy|severe", "vehicles":12,
--              "blocked":false, "obstruction":"none|accident|...",
--              "summary":"...", "forecast":"free|moderate|heavy|severe",
--              "forecast_probability":0-100, "forecast_reason":"...",
--              "model":"...", "cached":false}
--
-- The AI also forecasts the next 30 minutes (from the scene and the time of
-- day), so the congestion prediction comes from the AI, not a fixed formula.
--
-- OCI Generative AI (Meta Llama 4 Scout, vision) looks at the image like a
-- traffic operator. Results are cached by image hash (the same image is never
-- sent twice) and calls are rate-limited to protect the OCI budget.
--
-- Each statement ends with a line containing only "/".
-- =====================================================================

CREATE TABLE IF NOT EXISTS lr_ai_cache (
  img_hash  RAW(32) PRIMARY KEY,
  result    CLOB CHECK (result IS JSON),
  created   TIMESTAMP DEFAULT SYSTIMESTAMP
)
/

CREATE TABLE IF NOT EXISTS lr_ai_log (
  called    TIMESTAMP DEFAULT SYSTIMESTAMP,
  img_hash  RAW(32)
)
/

CREATE INDEX IF NOT EXISTS lr_ai_log_called ON lr_ai_log (called)
/

CREATE OR REPLACE PACKAGE liferoute_api AUTHID DEFINER AS
  c_ai_region CONSTANT VARCHAR2(30)  := 'uk-london-1';
  c_ai_model  CONSTANT VARCHAR2(100) := 'meta.llama-4-scout-17b-16e-instruct';
  c_ai_cred   CONSTANT VARCHAR2(30)  := 'SPYTRASH_OCI';

  -- ORDS entry point: POST /liferoute/analyse
  PROCEDURE analyse(p_content_type VARCHAR2, p_body BLOB, p_when VARCHAR2 DEFAULT NULL);
END liferoute_api;
/

CREATE OR REPLACE PACKAGE BODY liferoute_api AS

  c_max_image   CONSTANT PLS_INTEGER := 3 * 1024 * 1024;
  c_per_minute  CONSTANT PLS_INTEGER := 20;    -- new (uncached) AI calls per minute, all users
  c_per_day     CONSTANT PLS_INTEGER := 400;   -- new AI calls per day, all users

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
      l_out.put('error', 'Database error: ' || l_msg);
      send(500, l_out.to_clob);
    END IF;
  END send_error;

  FUNCTION blob_to_base64(p_blob BLOB) RETURN CLOB IS
    c_chunk CONSTANT PLS_INTEGER := 23808;
    l_out   CLOB;
    l_len   PLS_INTEGER := DBMS_LOB.GETLENGTH(p_blob);
    l_pos   PLS_INTEGER := 1;
    l_amt   PLS_INTEGER;
  BEGIN
    DBMS_LOB.CREATETEMPORARY(l_out, TRUE);
    WHILE l_pos <= l_len LOOP
      l_amt := LEAST(c_chunk, l_len - l_pos + 1);
      DBMS_LOB.APPEND(l_out, TO_CLOB(
        REPLACE(REPLACE(UTL_RAW.CAST_TO_VARCHAR2(
          UTL_ENCODE.BASE64_ENCODE(DBMS_LOB.SUBSTR(p_blob, l_amt, l_pos))),
          CHR(13)), CHR(10))));
      l_pos := l_pos + l_amt;
    END LOOP;
    RETURN l_out;
  END blob_to_base64;

  FUNCTION clob_to_blob(p_clob CLOB) RETURN BLOB IS
    l_blob BLOB;
    l_dest INTEGER := 1;
    l_src  INTEGER := 1;
    l_ctx  INTEGER := DBMS_LOB.DEFAULT_LANG_CTX;
    l_warn INTEGER;
  BEGIN
    DBMS_LOB.CREATETEMPORARY(l_blob, TRUE);
    DBMS_LOB.CONVERTTOBLOB(l_blob, p_clob, DBMS_LOB.LOBMAXSIZE, l_dest, l_src,
                           NLS_CHARSET_ID('AL32UTF8'), l_ctx, l_warn);
    RETURN l_blob;
  END clob_to_blob;

  FUNCTION prompt(p_when VARCHAR2) RETURN VARCHAR2 IS
  BEGIN
    RETURN 'You are a traffic-control operator in Mauritius looking at one road-camera image. '
        || 'Judge the traffic on the road an emergency vehicle would use. '
        || CASE WHEN p_when IS NOT NULL THEN 'The image was taken on ' || p_when || ' (Mauritius time). ' END
        || 'Also forecast this road 30 minutes from now, from what you see (queues, density, trend) and the time of day: '
        || 'in Mauritius traffic peaks on weekdays around 7:00-9:00 and 16:00-18:30, is lighter at night and on Sundays. '
        || 'Reply with ONLY a JSON object, no other text: '
        || '{"congestion": "free" | "moderate" | "heavy" | "severe", '
        || '"vehicles": <number of motor vehicles you can see>, '
        || '"blocked": <true if a lane or the road is blocked, else false>, '
        || '"obstruction": "none" | "accident" | "flooding" | "roadworks" | "debris" | "stopped vehicle" | "other", '
        || '"summary": "<one short sentence for an ambulance crew>", '
        || '"forecast": "free" | "moderate" | "heavy" | "severe" (expected in 30 minutes), '
        || '"forecast_probability": <0-100, chance the road is heavy or severe in 30 minutes>, '
        || '"forecast_reason": "<a few words>"}. '
        || 'Rules: "free" = vehicles move freely with clear gaps; "moderate" = busy but flowing; '
        || '"heavy" = slow, queues forming; "severe" = stopped or nearly stopped, bumper to bumper. '
        || 'If the image does not show a road, use congestion "free", vehicles 0 and say so in the summary.';
  END prompt;

  /** Ask Llama 4 Scout (vision) about the image; returns its text answer. */
  FUNCTION ask_ai(p_mime VARCHAR2, p_img BLOB, p_when VARCHAR2) RETURN VARCHAR2 IS
    l_comp    VARCHAR2(500);
    l_req     JSON_OBJECT_T := JSON_OBJECT_T();
    l_serving JSON_OBJECT_T := JSON_OBJECT_T();
    l_chat    JSON_OBJECT_T := JSON_OBJECT_T();
    l_msgs    JSON_ARRAY_T  := JSON_ARRAY_T();
    l_msg     JSON_OBJECT_T := JSON_OBJECT_T();
    l_content JSON_ARRAY_T  := JSON_ARRAY_T();
    l_text    JSON_OBJECT_T := JSON_OBJECT_T();
    l_image   JSON_OBJECT_T := JSON_OBJECT_T();
    l_url     JSON_OBJECT_T := JSON_OBJECT_T();
    l_resp    DBMS_CLOUD_TYPES.resp;
    l_body    CLOB;
  BEGIN
    BEGIN
      SELECT value INTO l_comp FROM app_config WHERE key = 'OCI_COMPARTMENT';
    EXCEPTION WHEN NO_DATA_FOUND THEN
      fail(503, 'The traffic AI is not configured.');
    END;
    l_serving.put('servingType', 'ON_DEMAND');
    l_serving.put('modelId', c_ai_model);
    l_text.put('type', 'TEXT');
    l_text.put('text', prompt(p_when));
    l_url.put('url', TO_CLOB('data:' || p_mime || ';base64,') || blob_to_base64(p_img));
    l_image.put('type', 'IMAGE');
    l_image.put('imageUrl', l_url);
    l_content.append(l_text);
    l_content.append(l_image);
    l_msg.put('role', 'USER');
    l_msg.put('content', l_content);
    l_msgs.append(l_msg);
    l_chat.put('apiFormat', 'GENERIC');
    l_chat.put('messages', l_msgs);
    l_chat.put('maxTokens', 400);
    l_chat.put('temperature', 0);
    l_req.put('compartmentId', l_comp);
    l_req.put('servingMode', l_serving);
    l_req.put('chatRequest', l_chat);
    BEGIN
      l_resp := DBMS_CLOUD.SEND_REQUEST(
        credential_name => c_ai_cred,
        uri     => 'https://inference.generativeai.' || c_ai_region
                   || '.oci.oraclecloud.com/20231130/actions/chat',
        method  => DBMS_CLOUD.METHOD_POST,
        headers => '{"Content-Type":"application/json"}',   -- capitalised: needed for request signing
        body    => clob_to_blob(l_req.to_clob));
      l_body := DBMS_CLOUD.GET_RESPONSE_TEXT(l_resp);
    EXCEPTION WHEN OTHERS THEN
      fail(502, 'The traffic AI request failed: '
                || SUBSTR(REGEXP_SUBSTR(SQLERRM, '^[^' || CHR(10) || ']*'), 1, 300));
    END;
    RETURN JSON_VALUE(l_body, '$.chatResponse.choices[0].message.content[0].text'
                      RETURNING VARCHAR2(4000) NULL ON ERROR);
  END ask_ai;

  /** Turn the model's answer into clean JSON with safe defaults. */
  FUNCTION tidy(p_answer VARCHAR2) RETURN JSON_OBJECT_T IS
    l_json VARCHAR2(4000) := REGEXP_SUBSTR(p_answer, '\{.*\}', 1, 1, 'n');
    l_out  JSON_OBJECT_T := JSON_OBJECT_T();
    l_c    VARCHAR2(40);
    l_o    VARCHAR2(40);
    l_v    NUMBER;
    l_b    VARCHAR2(10);
    l_s    VARCHAR2(4000);
    l_f    VARCHAR2(40);
    l_fp   NUMBER;
    l_fr   VARCHAR2(4000);
  BEGIN
    IF l_json IS NULL OR l_json IS NOT JSON THEN
      fail(502, 'The traffic AI gave an unreadable answer.');
    END IF;
    l_c := LOWER(JSON_VALUE(l_json, '$.congestion' RETURNING VARCHAR2(40) NULL ON ERROR));
    l_o := LOWER(JSON_VALUE(l_json, '$.obstruction' RETURNING VARCHAR2(40) NULL ON ERROR));
    l_v := JSON_VALUE(l_json, '$.vehicles' RETURNING NUMBER NULL ON ERROR);
    l_b := LOWER(JSON_VALUE(l_json, '$.blocked' RETURNING VARCHAR2(10) NULL ON ERROR));
    l_s := JSON_VALUE(l_json, '$.summary' RETURNING VARCHAR2(4000) NULL ON ERROR);
    l_f := LOWER(JSON_VALUE(l_json, '$.forecast' RETURNING VARCHAR2(40) NULL ON ERROR));
    l_fp := JSON_VALUE(l_json, '$.forecast_probability' RETURNING NUMBER NULL ON ERROR);
    l_fr := JSON_VALUE(l_json, '$.forecast_reason' RETURNING VARCHAR2(4000) NULL ON ERROR);
    IF l_c IS NULL OR l_c NOT IN ('free', 'moderate', 'heavy', 'severe') THEN l_c := 'moderate'; END IF;
    l_out.put('congestion', l_c);
    l_out.put('vehicles', ROUND(NVL(l_v, 0)));
    l_out.put('blocked', CASE WHEN l_b = 'true' THEN TRUE ELSE FALSE END);
    l_out.put('obstruction', NVL(SUBSTR(l_o, 1, 30), 'none'));
    l_out.put('summary', NVL(SUBSTR(l_s, 1, 300), ''));
    IF l_f IN ('free', 'moderate', 'heavy', 'severe') THEN l_out.put('forecast', l_f); END IF;
    IF l_fp BETWEEN 0 AND 100 THEN l_out.put('forecast_probability', ROUND(l_fp)); END IF;
    IF l_fr IS NOT NULL THEN l_out.put('forecast_reason', SUBSTR(l_fr, 1, 120)); END IF;
    l_out.put('model', c_ai_model);
    RETURN l_out;
  END tidy;

  PROCEDURE analyse(p_content_type VARCHAR2, p_body BLOB, p_when VARCHAR2 DEFAULT NULL) IS
    l_when VARCHAR2(40) := SUBSTR(REGEXP_REPLACE(p_when, '[^A-Za-z0-9 :]', ''), 1, 40);
    l_mime VARCHAR2(100) := LOWER(TRIM(REGEXP_SUBSTR(p_content_type, '^[^;]+')));
    l_len  INTEGER := NVL(DBMS_LOB.GETLENGTH(p_body), 0);
    l_hash RAW(32);
    l_res  CLOB;
    l_out  JSON_OBJECT_T;
    l_min  PLS_INTEGER;
    l_day  PLS_INTEGER;
  BEGIN
    IF l_mime IS NULL OR l_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
      fail(415, 'Send a JPEG, PNG or WebP image.');
    END IF;
    IF l_len = 0 THEN fail(400, 'The image is empty.'); END IF;
    IF l_len > c_max_image THEN fail(413, 'The image is too large (max 3 MB).'); END IF;

    l_hash := DBMS_CRYPTO.HASH(p_body, DBMS_CRYPTO.HASH_SH256);
    -- the forecast depends on the time of day: cache per image and time
    IF l_when IS NOT NULL THEN
      l_hash := DBMS_CRYPTO.HASH(UTL_RAW.CONCAT(l_hash, UTL_RAW.CAST_TO_RAW(l_when)), DBMS_CRYPTO.HASH_SH256);
    END IF;

    -- the same image is answered from the cache
    BEGIN
      SELECT result INTO l_res FROM lr_ai_cache WHERE img_hash = l_hash;
      l_out := JSON_OBJECT_T.parse(l_res);
      l_out.put('cached', TRUE);
      send(200, l_out.to_clob);
      RETURN;
    EXCEPTION WHEN NO_DATA_FOUND THEN NULL;
    END;

    -- protect the OCI budget
    SELECT COUNT(CASE WHEN called > SYSTIMESTAMP - INTERVAL '1' MINUTE THEN 1 END),
           COUNT(*)
      INTO l_min, l_day
      FROM lr_ai_log
     WHERE called > SYSTIMESTAMP - INTERVAL '1' DAY;
    IF l_min >= c_per_minute THEN fail(429, 'The traffic AI is busy. Try again in a minute.'); END IF;
    IF l_day >= c_per_day THEN fail(429, 'The daily traffic AI limit for the demo has been reached.'); END IF;
    INSERT INTO lr_ai_log (img_hash) VALUES (l_hash);
    COMMIT;

    l_out := tidy(ask_ai(l_mime, p_body, l_when));
    l_res := l_out.to_clob;
    MERGE INTO lr_ai_cache c USING (SELECT l_hash h FROM dual) s ON (c.img_hash = s.h)
     WHEN NOT MATCHED THEN INSERT (img_hash, result) VALUES (l_hash, l_res);
    DELETE FROM lr_ai_log WHERE called < SYSTIMESTAMP - INTERVAL '2' DAY;
    COMMIT;
    l_out.put('cached', FALSE);
    send(200, l_out.to_clob);
  EXCEPTION
    WHEN OTHERS THEN
      ROLLBACK;
      send_error;
  END analyse;

END liferoute_api;
/

BEGIN
  ORDS.DEFINE_MODULE(
    p_module_name    => 'liferoute.api',
    p_base_path      => '/liferoute/',
    p_items_per_page => 0,
    p_status         => 'PUBLISHED',
    p_comments       => 'LifeRoute road-camera analysis with Oracle AI');
  ORDS.DEFINE_TEMPLATE(p_module_name => 'liferoute.api', p_pattern => 'analyse');
  ORDS.DEFINE_HANDLER(
    p_module_name    => 'liferoute.api',
    p_pattern        => 'analyse',
    p_method         => 'POST',
    p_source_type    => ORDS.source_type_plsql,
    p_source         => 'BEGIN liferoute_api.analyse(:content_type, :body, :when); END;',
    p_items_per_page => 0);
  COMMIT;
END;
/
