/*
 * Road-camera vision: real vehicle detection on camera footage.
 *
 * Each camera shows real road footage (photos from Mauritius and elsewhere,
 * or a photo/video uploaded by the user). A pre-trained object detector
 * (TensorFlow.js COCO-SSD, MobileNet v2) runs in the browser and finds the
 * cars, buses, trucks and motorbikes in each frame. From the number of
 * vehicles and how much of the road they cover, LifeRoute estimates the
 * congestion level, which drives routing and re-routing.
 *
 * A second AI, Oracle AI (OCI Generative AI, Meta Llama 4 Scout vision,
 * called through an Oracle Autonomous Database REST endpoint), looks at the
 * same image like a traffic operator: congestion level, whether the road is
 * blocked (accident, flooding, roadworks) and a one-line explanation.
 *
 * In production the detector runs on an edge computer next to each live
 * camera, and only counts and snapshots are sent to the server.
 */
window.LR = window.LR || {};

LR.vision = (() => {
  const VEHICLES = new Set(['car', 'truck', 'bus', 'motorcycle', 'bicycle']);
  const LIB = {
    'portlouis-jam': 'Motorway into Port Louis (jam)',
    'highway-jam': 'Highway (jam)',
    'motorway-jam': 'Motorway (jam)',
    'stjean-road': 'St Jean Road, Quatre Bornes',
    'candos-vacoas': 'Candos–Vacoas road',
    'motorway-light': 'Motorway (light traffic)',
    'motorway-empty': 'Motorway (almost empty)',
  };
  // which footage each camera shows at peak / off-peak times
  const FEEDS = {
    'CAM-01': ['portlouis-jam', 'motorway-light'],
    'CAM-02': ['motorway-jam', 'motorway-empty'],
    'CAM-03': ['highway-jam', 'motorway-light'],
    'CAM-04': ['motorway-jam', 'motorway-light'],
    'CAM-05': ['candos-vacoas', 'stjean-road'],
    'CAM-06': ['stjean-road', 'stjean-road'],
    'CAM-07': ['highway-jam', 'motorway-empty'],
    'CAM-08': ['candos-vacoas', 'motorway-light'],
    'CAM-09': ['portlouis-jam', 'motorway-empty'],
    'CAM-10': ['motorway-light', 'motorway-empty'],
    'CAM-11': ['motorway-jam', 'motorway-light'],
    'CAM-12': ['motorway-light', 'motorway-empty'],
  };

  const ORACLE_URL = 'https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute/analyse';
  const oracleCache = {};    // footage key -> Promise<oracle result | null>
  let oracleState = 'idle';  // idle | working | ok | failed

  let model = null, loading = null;
  const cache = {};          // footage key -> detection result
  const override = {};       // camera id -> footage key | { upload: url, kind: 'image'|'video' }
  const results = {};        // camera id -> { key, count, coverage, score, boxes, w, h, src }
  const listeners = [];
  let status = 'idle';       // idle | loading | ready | failed

  function onUpdate(fn) { listeners.push(fn); }
  const emit = () => listeners.forEach((fn) => fn());

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the AI model'));
      document.head.appendChild(s);
    });
  }

  async function loadModel() {
    if (model) return model;
    if (!loading) {
      status = 'loading'; emit();
      loading = (async () => {
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
        model = await cocoSsd.load({ base: 'mobilenet_v2' });
        status = 'ready'; emit();
        return model;
      })().catch((e) => { status = 'failed'; loading = null; emit(); throw e; });
    }
    return loading;
  }

  function loadImage(src) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('Could not open the footage'));
      img.src = src;
    });
  }

  /** Detect vehicles in one frame (image, video or canvas). */
  async function detect(el, w, h) {
    const m = await loadModel();
    const preds = await m.detect(el, 40, 0.3);
    const boxes = preds.filter((p) => VEHICLES.has(p.class));
    const area = boxes.reduce((s, b) => s + b.bbox[2] * b.bbox[3], 0);
    const coverage = Math.min(1, area / (w * h));
    // congestion score: many vehicles, or vehicles filling the road, mean congestion
    const score = Math.min(1, Math.max(boxes.length / 22, coverage / 0.32));
    return { count: boxes.length, coverage, score, boxes, w, h };
  }

  async function analyseKey(key) {
    if (cache[key]) return cache[key];
    const src = `images/cams/${key}.jpg`;
    const img = await loadImage(src);
    const r = await detect(img, img.naturalWidth, img.naturalHeight);
    return (cache[key] = { ...r, key, src, label: LIB[key] });
  }

  /** Analyse a video: sample a few frames and average them. */
  async function analyseVideo(url) {
    const v = document.createElement('video');
    v.src = url; v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous';
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('Could not open the video')); });
    const n = 5, out = [];
    for (let i = 0; i < n; i++) {
      v.currentTime = (v.duration || 1) * (i + 0.5) / n;
      await new Promise((res) => { v.onseeked = res; });
      out.push(await detect(v, v.videoWidth, v.videoHeight));
    }
    const best = out.reduce((a, b) => (b.count > a.count ? b : a));
    // keep the last frame as the preview
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return {
      ...best,
      count: Math.round(out.reduce((s, r) => s + r.count, 0) / n),
      score: out.reduce((s, r) => s + r.score, 0) / n,
      coverage: out.reduce((s, r) => s + r.coverage, 0) / n,
      src: c.toDataURL('image/jpeg', 0.8),
    };
  }

  /** Shrink an image to a JPEG (max 1024 px) so it is quick to send. */
  async function toJpeg(src) {
    const img = await loadImage(src);
    const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  }

  /** Ask Oracle AI about one footage image (cached per footage). */
  /** Day and time the footage stands for (Mauritius time, half-hour steps): the AI forecast depends on it. */
  function whenNow() {
    const h = LR.ai.hourNow();
    const d = new Date(Date.now() + 4 * 3600e3);
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
    const half = Math.floor(h * 2) / 2;
    return `${day} ${String(Math.floor(half)).padStart(2, '0')}:${half % 1 ? '30' : '00'}`;
  }
  function askOracle(key, src) {
    const when = whenNow();
    const ck = `${key}|${when}`;
    if (!oracleCache[ck]) {
      oracleCache[ck] = (async () => {
        oracleState = 'working'; emit();
        const body = await toJpeg(src);
        const res = await fetch(`${ORACLE_URL}?when=${encodeURIComponent(when)}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || `Traffic AI error ${res.status}`);
        oracleState = 'ok';
        return out;
      })().catch((e) => {
        console.warn('[oracle ai]', e.message);
        oracleState = 'failed';
        delete oracleCache[ck];   // try again next time
        return null;
      });
    }
    return oracleCache[ck];
  }

  /** Add the vision AI's verdict and forecast to a camera result once it arrives. */
  function withOracle(id, key, r) {
    askOracle(key, r.src).then((o) => {
      if (!o || results[id] !== r) return;
      r.oracle = o;
      LR.ai.setVision(id, r);
      if (o.blocked && o.obstruction && o.obstruction !== 'none') flagObstruction(id, o);
      emit();
    });
  }

  /** A blocked road seen by the vision AI becomes an obstruction for routing. */
  function flagObstruction(id, o) {
    const cam = LR.data.cameras.find((c) => c.id === id);
    if (!cam || LR.data.obstructions.some((x) => x.source === `${id} (camera AI)`)) return;
    const types = { accident: 'accident', flooding: 'flooding', roadworks: 'roadworks' };
    LR.bus.shareObstruction({
      id: `OBS-${id}`, type: types[o.obstruction] || 'debris',
      label: `${o.obstruction[0].toUpperCase()}${o.obstruction.slice(1)} seen by camera`,
      lat: cam.lat, lng: cam.lng, source: `${id} (camera AI)`,
    });
  }

  function isPeak(h) { return (h >= 7 && h < 9.5) || (h >= 16 && h < 18.5); }

  /** Footage for a camera right now: the user's choice, or peak/off-peak footage. */
  function footageFor(id) {
    if (override[id]) return override[id];
    const feeds = FEEDS[id] || ['motorway-light', 'motorway-empty'];
    return feeds[isPeak(LR.ai.hourNow()) ? 0 : 1];
  }

  let running = false;
  async function refresh() {
    if (running) { refresh.again = true; return; }
    running = true;
    try {
      await loadModel();
      for (const c of LR.data.cameras) {
        const f = footageFor(c.id);
        const key = typeof f === 'string' ? f : f.upload;
        if (results[c.id] && results[c.id].key === key) {          // already analysed:
          const r0 = results[c.id];                                 // only ask the AI again for a new time of day
          if (r0.when !== whenNow()) { r0.when = whenNow(); withOracle(c.id, key, r0); }
          continue;
        }
        let r;
        if (typeof f === 'string') r = { ...(await analyseKey(f)) };
        else {
          const d = f.kind === 'video' ? await analyseVideo(f.upload) : await detect(await loadImage(f.upload), ...(await dims(f.upload)));
          r = { ...d, key, src: d.src || f.upload, label: f.name || 'Uploaded footage', upload: true };
        }
        r.when = whenNow();
        results[c.id] = r;
        LR.ai.setVision(c.id, r);
        withOracle(c.id, key, r);
        emit();
      }
    } catch (e) { console.warn('[vision]', e); }
    running = false;
    if (refresh.again) { refresh.again = false; refresh(); }
  }

  async function dims(url) { const i = await loadImage(url); return [i.naturalWidth, i.naturalHeight]; }

  /** Use another footage for a camera (library key, or an uploaded file). */
  function setFootage(id, choice) {
    if (!choice || choice === 'auto') delete override[id];
    else override[id] = choice;
    refresh();
  }

  /** What the footage selector should show for a camera. */
  function choice(id) {
    const o = override[id];
    return !o ? 'auto' : typeof o === 'string' ? o : 'upload';
  }

  /** Draw the footage with detection boxes into a canvas. */
  function draw(canvas, r) {
    const img = new Image();
    img.onload = () => {
      const w = canvas.width = 480, h = canvas.height = Math.round((480 * img.naturalHeight) / img.naturalWidth);
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, w, h);
      const k = w / r.w;
      g.lineWidth = 2;
      g.font = '600 11px Inter, sans-serif';
      r.boxes.forEach((b) => {
        const [x, y, bw, bh] = b.bbox.map((v) => v * k);
        g.strokeStyle = '#14B8A6';
        g.strokeRect(x, y, bw, bh);
        const label = `${b.class} ${Math.round(b.score * 100)}%`;
        g.fillStyle = '#14B8A6';
        g.fillRect(x, y - 14, g.measureText(label).width + 8, 14);
        g.fillStyle = '#0F172A';
        g.fillText(label, x + 4, y - 3);
      });
    };
    img.src = r.src;
  }

  return { refresh, setFootage, footageFor, choice, results, draw, onUpdate, LIB, status: () => status, oracleStatus: () => oracleState, isPeak };
})();
