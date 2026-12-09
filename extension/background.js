/*
 * LifeRoute extension service worker.
 * Speaks alerts with chrome.tts, which works even when the Google Maps tab
 * has not been clicked (web speech in a page needs a user click first).
 */
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'speak' && msg.text) {
    chrome.tts.stop();
    chrome.tts.speak(msg.text, { lang: 'en-GB', rate: 1.0, enqueue: false });
  }
});
