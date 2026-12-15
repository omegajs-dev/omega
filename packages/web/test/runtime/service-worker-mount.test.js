/**
 * The service worker under a URL-path mount. The worker has no document to read
 * the `data-omega-path-prefix` stamp from, so @omega.js/client hands the value
 * over on the script URL's query string; every site URL the worker builds is
 * mounted under it. The unprefixed default must stay exactly what it is today.
 *
 * Each case registers the real bundle in a page of its own and sends it a real push.
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('@omega.js/web/test');
const { workerSource, workerPage } = require('../lib/service-worker.js');

const WARMING_OFF = 'CACHE_WARMING_ENABLED = false';

/** The paths the worker imported from the site, in order. */
const siteImports = (requests) => requests()
  .filter(({ url, path }) => url.startsWith('https://brand.test/') && path.endsWith('.js') && !path.endsWith('service-worker.js'))
  .map(({ path }) => path);

describe('service-worker-mount', () => {
  let source;

  before(async () => { source = await workerSource(); });

  test('service worker at the domain root: every URL root-relative', async (t) => {
    const { requests, push, click } = await workerPage(t, { source });

    assert.deepStrictEqual(siteImports(requests), ['/build.js'], 'the config transport is fetched root-relative');
    const [{ options }] = await push({ data: { title: 'Hello' } });
    assert.strictEqual(options.icon, '/assets/images/favicon/favicon-192x192.png');
    assert.strictEqual(await click(), '/');
  });

  test('service worker under a mount: every site URL it builds carries the prefix', async (t) => {
    const { requests, push, click } = await workerPage(t, { source, mount: '/workkit' });

    assert.deepStrictEqual(siteImports(requests), ['/workkit/build.js'], 'the config transport lives under the mount');
    const [{ options }] = await push({ data: { title: 'Hello' } });
    assert.strictEqual(options.icon, '/workkit/assets/images/favicon/favicon-192x192.png');
    assert.strictEqual(await click(), '/workkit/', 'the default click target is the mounted home page');
  });

  test('service worker under a mount: cache warming mounts the caller’s pages too', async (t) => {
    // The machinery behind the flag must be right when it ships, so the case turns it on.
    assert.ok(source.includes(WARMING_OFF), 'cache warming ships off');
    const cached = { '/workkit/pricing': { body: 'pricing' }, '/workkit/blog/': { body: 'blog' } };
    const { call, inWorker } = await workerPage(t, {
      source: source.replace(WARMING_OFF, 'CACHE_WARMING_ENABLED = true'), mount: '/workkit', routes: cached,
    });

    // The message core/js/core/service-worker.js sends: site-relative pages, the
    // same shape the defaults are written in.
    const answer = await call(async (_, pages) => {
      const { active } = await navigator.serviceWorker.ready;
      const channel = new MessageChannel();
      const answered = new Promise((resolve) => { channel.port1.onmessage = (event) => resolve(event.data); });
      active.postMessage({ command: 'update-cache', payload: { pages } }, [channel.port2]);
      return answered;
    }, ['/pricing', '/blog/']);
    assert.deepStrictEqual(answer, { status: 'success' });

    const held = await inWorker(async () => {
      const cache = await caches.open('test-1');
      return (await cache.keys()).map(({ url }) => new URL(url).pathname);
    });
    assert.deepStrictEqual(held.sort(), ['/workkit/', '/workkit/blog/', '/workkit/pricing'], 'defaults AND caller pages live under the mount');
  });

  test('service worker under a mount: URLs the payload supplies pass through', async (t) => {
    const { push, click } = await workerPage(t, { source, mount: '/workkit' });

    const [{ options }] = await push({ data: { title: 'Hello', icon: 'https://cdn.example.com/icon.png', click_action: 'https://example.com/workkit/pricing' } });
    assert.strictEqual(options.icon, 'https://cdn.example.com/icon.png');
    assert.strictEqual(await click(), 'https://example.com/workkit/pricing');
  });
});
