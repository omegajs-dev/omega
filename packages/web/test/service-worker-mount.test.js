// #360 — the service worker under a URL-path mount (#355). The worker has no
// document to read the `data-omega-path-prefix` stamp from, so @omega.js/client
// hands the value over on the script URL's query string; every site URL the
// worker builds is mounted under it. The unprefixed default must stay exactly
// what it is today.
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { WEB } = require('./lib/web-target.js');

const SW_SOURCE = fs.readFileSync(path.join(WEB, 'sw', 'omega.js'), 'utf8');

// Evaluate the worker the way a browser does — as a script against a worker
// global — since it ships as an esbuild iife bundle. The ONLY edit is the
// trailing exports (esbuild's job), swapped for the completion value so the
// harness gets the class back, plus, for the cache-warming pin, the
// `CACHE_WARMING_ENABLED` constant flipped on: the flag ships OFF (page speed
// wins) and the machinery behind it still has to be right when it flips.
function loadWorker(scriptUrl, { cacheWarming = false } = {}) {
  const importedScripts = [];
  const notifications = [];
  const opened = [];
  const cached = [];
  const listeners = {};
  let backgroundMessage = null;

  const sw = {
    location: new URL(scriptUrl),
    addEventListener: (type, handler) => { listeners[type] = handler; },
    skipWaiting: () => {},
    clients: {
      claim: async () => {},
      openWindow: async (url) => { opened.push(url); },
    },
    registration: {
      showNotification: (title, options) => { notifications.push({ title, options }); },
    },
  };

  const context = {
    self: sw,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    URLSearchParams,
    caches: {
      keys: async () => [],
      delete: async () => true,
      open: async () => ({ addAll: async (urls) => { cached.push(...urls); } }),
    },
    // esbuild define + the compat CDN libraries, both stubbed
    __OMEGA_FIREBASE_VERSION__: '12.14.0',
    __OMEGA_BUILD_STAMP__: '1700000000000',
    firebase: {
      initializeApp: () => {},
      messaging: () => ({ onBackgroundMessage: (handler) => { backgroundMessage = handler; } }),
    },
    importScripts: (...urls) => {
      importedScripts.push(...urls);
      // What the emitted /build.js does: assign the ONE snapshot every OMEGA
      // browser surface loads (#743), wrapper and all.
      if (urls.some((url) => url.includes('/build.js?cb='))) {
        sw.OMEGA_BUILD_JSON = {
          config: {
            brand: { id: 'test' },
            environment: 'test',
            buildTime: 1,
            cloud: { config: { projectId: 'test' } },
          },
          package: { name: 'test', version: '1.0.0' },
          mode: { environment: 'test', build: true, publish: false },
        };
      }
    },
  };

  let source = SW_SOURCE.replace(/export default omega;\s*export \{ Omega \};\s*$/, 'Omega;');
  if (cacheWarming) {
    source = source.replace('const CACHE_WARMING_ENABLED = false;', 'const CACHE_WARMING_ENABLED = true;');
  }
  const Omega = vm.runInNewContext(source, context, { filename: 'sw/omega.js' });
  const omega = new Omega();

  omega.initializeFirebase();

  return {
    importedScripts,
    notifications,
    opened,
    cached,
    updateCache: (pages) => omega.updateCache(pages),
    pushBackgroundMessage: (payload) => backgroundMessage(payload),
    notificationClick: (clickAction) => listeners.notificationclick({
      notification: { data: { FCM_MSG: { data: clickAction ? { click_action: clickAction } : {}, notification: {} } }, close: () => {} },
      waitUntil: () => {},
    }),
  };
}

describe('service-worker-mount', () => {
  test('service worker at the domain root: today’s URLs, unchanged', () => {
    const worker = loadWorker('https://example.com/service-worker.js');

    assert.strictEqual(worker.importedScripts[0], '/build.js?cb=1700000000000', 'the config transport is fetched root-relative');

    worker.pushBackgroundMessage({ notification: { title: 'Hello' } });
    assert.strictEqual(worker.notifications[0].options.icon, '/assets/images/favicon/favicon-192x192.png');

    worker.notificationClick();
    assert.deepStrictEqual(worker.opened, ['/']);
  });

  test('service worker under a mount: every site URL it builds carries the prefix', () => {
    const worker = loadWorker('https://example.com/workkit/service-worker.js?omega-path-prefix=%2Fworkkit');

    assert.strictEqual(worker.importedScripts[0], '/workkit/build.js?cb=1700000000000', 'the config transport lives under the mount');

    worker.pushBackgroundMessage({ notification: { title: 'Hello' } });
    assert.strictEqual(worker.notifications[0].options.icon, '/workkit/assets/images/favicon/favicon-192x192.png');

    worker.notificationClick();
    assert.deepStrictEqual(worker.opened, ['/workkit/'], 'the default click target is the mounted home page');
  });

  test('service worker under a mount: cache warming mounts the caller’s pages too', async () => {
    const worker = loadWorker('https://example.com/workkit/service-worker.js?omega-path-prefix=%2Fworkkit', { cacheWarming: true });

    // The shape the update-cache message carries: site-relative pages, the same
    // shape the defaults are written in.
    await worker.updateCache(['/pricing', '/blog/']);

    assert.deepStrictEqual(worker.cached, ['/workkit/', '/workkit/pricing', '/workkit/blog/'], 'defaults AND caller pages live under the mount');
  });

  test('service worker under a mount: URLs the payload supplies pass through', () => {
    const worker = loadWorker('https://example.com/workkit/service-worker.js?omega-path-prefix=%2Fworkkit');

    worker.pushBackgroundMessage({ notification: { title: 'Hello', icon: 'https://cdn.example.com/icon.png' } });
    assert.strictEqual(worker.notifications[0].options.icon, 'https://cdn.example.com/icon.png');

    worker.notificationClick('https://example.com/workkit/pricing');
    assert.deepStrictEqual(worker.opened, ['https://example.com/workkit/pricing']);
  });
});
