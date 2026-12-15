const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, clientPage, writeTree, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

// A worker script that does nothing, which a page registers for real.
const WORKER = { body: 'self.addEventListener("fetch", () => {});' };

// The config with the service worker at its defaults.
const { serviceWorker, ...WITH_WORKER } = PAGE_CONFIG;

// Every registration of the page's origin, as the browser holds it.
const registrationsOf = (call) => call(async () => (await navigator.serviceWorker.getRegistrations()).map((registration) => ({
  url: (registration.installing || registration.waiting || registration.active).scriptURL,
  scope: registration.scope,
  updateViaCache: registration.updateViaCache,
})));

// Leave a worker of another project on the page's origin.
const registerOther = (call) => call(async () => { await navigator.serviceWorker.register('/other/worker.js'); });
const OTHER = { url: 'https://brand.test/other/worker.js', scope: 'https://brand.test/other/', updateViaCache: 'imports' };

describe('service-worker', () => {
  // Desktop windows load file:// and extension pages load chrome-extension://: both ship the
  // API but cannot host a worker, and each call into it there fails out loud.
  for (const [branch, config] of [['registration', WITH_WORKER], ['the disabled-branch sweep', PAGE_CONFIG]]) {
    test(`Service Worker origin gate > should skip ${branch} entirely on a file:// origin`, async () => {
      const folder = writeTree({ 'index.html': '<!doctype html><title>Brand</title>' }, 'client-file-origin-');
      const { call, page } = await clientPage({ url: pathToFileURL(path.join(folder, 'index.html')).href });
      const printed = [];
      page.on('console', (message) => printed.push(message.text()));

      const seen = await call(async ({ omega }, given) => {
        await omega.initialize(given);
        return { protocol: location.protocol, supported: omega.serviceWorker.isSupported(), state: omega.serviceWorker.getState() };
      }, config);

      assert.deepStrictEqual(seen, { protocol: 'file:', supported: true, state: 'none' });
      assert.deepStrictEqual(printed.filter((line) => /service.?worker/i.test(line)), [], 'nothing asked the browser for a worker');
      await assert.rejects(call(({ omega }) => omega.serviceWorker.register()), 'where asking is refused');
    });
  }

  test('Service Worker origin gate > should register on an http(s) origin when enabled, and sweep nothing', async (t) => {
    const { call } = await clientPage({ routes: { '/service-worker.js': WORKER, '/other/worker.js': WORKER } });
    await registerOther(call);

    await call(async ({ omega }, config) => { await omega.initialize(config); }, WITH_WORKER);

    await t.waitFor(async () => assert.deepStrictEqual(await registrationsOf(call), [
      OTHER,
      { url: 'https://brand.test/service-worker.js', scope: 'https://brand.test/', updateViaCache: 'none' },
    ]), { timeout: SPAWN_TIMEOUT });
  });

  test('Service Worker origin gate > should sweep the origin on an http(s) origin when disabled', async (t) => {
    const { call } = await clientPage({ routes: { '/other/worker.js': WORKER } });
    await registerOther(call);
    assert.deepStrictEqual(await registrationsOf(call), [OTHER]);

    await call(async ({ omega }, config) => { await omega.initialize(config); }, PAGE_CONFIG);

    await t.waitFor(async () => assert.deepStrictEqual(await registrationsOf(call), []), { timeout: SPAWN_TIMEOUT });
  });

  // a site served under a URL path hosts its worker script at
  // /<prefix>/service-worker.js, which can only claim /<prefix>/. The page reads
  // the stamp the build wrote on <html> and hands the value to the worker on the
  // script URL's query string (a worker has no document to read it from).
  for (const [named, script, config] of [
    ['the default script', '/service-worker.js', WITH_WORKER],
    ['an explicitly configured script path', '/sw.js', { ...WITH_WORKER, serviceWorker: { enabled: true, config: { path: '/sw.js' } } }],
  ]) {
    test(`Service Worker under a URL-path mount > should register ${named} mounted, at the mounted scope, carrying the prefix`, async (t) => {
      const { call } = await clientPage({
        url: 'https://brand.test/workkit/pricing',
        html: '<html data-omega-path-prefix="/workkit">',
        routes: { [`/workkit${script}`]: WORKER },
        config,
      });

      await t.waitFor(async () => assert.deepStrictEqual(await registrationsOf(call), [{
        url: `https://brand.test/workkit${script}?omega-path-prefix=%2Fworkkit`,
        scope: 'https://brand.test/workkit/',
        updateViaCache: 'none',
      }]), { timeout: SPAWN_TIMEOUT });
    });
  }

  // the worker payload's `environment` is read through the ONE
  // environment surface, the same module every OMEGA target answers from, never
  // off `config.environment` by hand: an artifact that baked no environment fails
  // the registration by name instead of handing the worker `undefined`.
  test('Service Worker environment fact > should fail registration by name when the artifact baked no environment', async () => {
    // Registered by hand, the config resolved and not booted, so the rejection
    // under test is this call's and not the boot's.
    const { environment, ...withoutEnvironment } = PAGE_CONFIG;
    const { call, requests } = await clientPage();

    await assert.rejects(call(async ({ omega }, config) => {
      omega.config = omega._processConfiguration(config);
      await omega.serviceWorker.register({});
    }, withoutEnvironment), { message: /OMEGA_ENVIRONMENT/ });
    assert.deepStrictEqual(await registrationsOf(call), [], 'nothing was registered on a broken artifact');
    assert.deepStrictEqual(requests(), []);
  });
});
