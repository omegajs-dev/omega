importScripts('/build.js');

// Fixture consumer: stands in for a REAL built extension's background. Line 1 above
// is a real service worker's first line, the ONE build.js the build writes, loaded
// before anything reads OMEGA_BUILD_JSON; build/bundle/build-json-bake.test.js pins it
// against the live writer. Boot tests read the probe hooks below.

globalThis.__bxmFixtureBooted = true;
globalThis.__bxmFixtureBootedAt = Date.now();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'fixture:hello') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }
  return false;
});

console.log('[extension-fixture] background ready');
