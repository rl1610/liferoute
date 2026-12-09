const voice = document.getElementById('voice');
chrome.storage.local.get('lrVoice', (r) => { if (r.lrVoice === false) voice.checked = false; });
voice.addEventListener('change', () => chrome.storage.local.set({ lrVoice: voice.checked }));

function send(alert) {
  chrome.storage.local.set({ lrAlert: { ...alert, voice: voice.checked, ts: Date.now() } });
}

document.getElementById('demo-warn').addEventListener('click', () =>
  send({ count: 2, from: 'south', critical: false }));
document.getElementById('demo-critical').addEventListener('click', () =>
  send({ count: 1, from: 'north', critical: true }));

document.getElementById('test-voice').addEventListener('click', () =>
  chrome.tts.speak('LifeRoute voice alerts are on.', { lang: 'en-GB' }));
