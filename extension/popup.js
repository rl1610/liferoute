const voice = document.getElementById('voice');
chrome.storage.local.get('lrVoice', (r) => { if (r.lrVoice === false) voice.checked = false; });
voice.addEventListener('change', () => chrome.storage.local.set({ lrVoice: voice.checked }));

function send(alert) {
  chrome.storage.local.set({ lrAlert: { ...alert, voice: voice.checked, ts: Date.now() } });
}

document.getElementById('demo-warn').addEventListener('click', () =>
  send({ count: 2, band: 'About 1 km', direction: 'behind you', critical: false }));
document.getElementById('demo-critical').addEventListener('click', () =>
  send({ count: 1, band: 'Very close', direction: 'ahead', critical: true }));
