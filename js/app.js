/* Screens, sign-in and QR scanning. */
window.LR = window.LR || {};

LR.app = (() => {
  const screens = { start: 's-start', login: 's-login', emergency: 's-emergency' };

  function go(name) {
    Object.entries(screens).forEach(([k, id]) => { document.getElementById(id).hidden = k !== name; });
    document.querySelector('meta[name="theme-color"]').content = name === 'start' ? '#F8FAFC' : '#0F172A';
    if (name === 'emergency') {
      const s = LR.auth.session();
      if (!s) return go('login');
      LR.emergency.open(s);
    }
    if (name === 'login') renderDemoQr();
    history.replaceState(null, '', name === 'start' ? location.pathname : `${location.search}#${name}`);
    LR.ui.paint();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (b) { LR.ui.unlockAudio(); go(b.dataset.go); }
  });

  // ---------- sign-in ----------
  let viaQr = false;
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('login-error');
    err.hidden = true;
    try {
      await LR.auth.signIn(document.getElementById('vehicle-id').value, document.getElementById('pin').value, viaQr);
      document.getElementById('pin').value = '';
      go('emergency');
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });

  // ---------- demo QR codes ----------
  let qrDone = false;
  async function renderDemoQr() {
    if (qrDone || !window.qrcode) return;
    qrDone = true;
    const grid = document.getElementById('demo-qr');
    for (const v of LR.data.fleet) {
      const q = qrcode(0, 'M');
      q.addData(await LR.auth.qrPayload(v.id));
      q.make();
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'demo__item';
      b.title = `Use ${v.id}`;
      b.innerHTML = `<img src="${q.createDataURL(5, 2)}" alt="QR code for ${v.id}"><span class="mono">${v.id}</span>`;
      b.onclick = () => { document.getElementById('vehicle-id').value = v.id; viaQr = false; document.getElementById('pin').focus(); };
      grid.appendChild(b);
    }
  }

  // ---------- QR scanner ----------
  let stream = null, scanning = false;
  const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;

  document.getElementById('scan-btn').addEventListener('click', async () => {
    const box = document.getElementById('scanner');
    const video = document.getElementById('scan-video');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch {
      showError('Camera not available. Type the vehicle ID instead.');
      return;
    }
    video.srcObject = stream;
    await video.play();
    box.hidden = false;
    scanning = true;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const loop = async () => {
      if (!scanning) return;
      let text = null;
      try {
        if (detector) {
          const codes = await detector.detect(video);
          text = codes[0]?.rawValue || null;
        } else if (window.jsQR && video.videoWidth) {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          text = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || null;
        }
      } catch { /* keep scanning */ }
      if (text) {
        stopScan();
        try {
          const id = await LR.auth.verifyQr(text);
          document.getElementById('vehicle-id').value = id;
          viaQr = true;
          LR.ui.toast(`Vehicle ${id} verified`);
          document.getElementById('pin').focus();
        } catch (ex) { showError(ex.message); }
        return;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  function stopScan() {
    scanning = false;
    document.getElementById('scanner').hidden = true;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  document.getElementById('scan-cancel').addEventListener('click', stopScan);

  function showError(msg) {
    const err = document.getElementById('login-error');
    err.textContent = msg;
    err.hidden = false;
  }

  // the simulated emergency units run from the start (the demo crew drives AMB-0147)
  LR.bus.startSimulation('AMB-0147');

  // start where the link points (#emergency, #login)
  const first = location.hash.slice(1);
  // phones: browser extensions do not run there, so the phone alerts come first
  if (/Android|iPhone|iPad/i.test(navigator.userAgent)) {
    const ph = document.getElementById('civ-phone'), ext = document.getElementById('civ-ext');
    if (ph && ext) {
      ext.before(ph);
      document.getElementById('civ-phone-title').textContent = 'Civilian drivers · alerts on this phone';
      ext.querySelector('.title-md').textContent = 'On a computer · Google Maps extension';
    }
  }
  go(screens[first] ? first : 'start');

  return { go };
})();
