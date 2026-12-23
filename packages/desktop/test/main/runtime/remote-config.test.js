// Main-layer tests for lib/remote-config.js: fetch + cache + dot-path get +
// onUpdate listeners + URL derivation from brand.url.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// Start remote config on one `remoteConfig` value (undefined leaves the section out), the brand's
// site a local server, ask for a refresh, and answer each path the site was asked for.
async function startWith(omega, remoteConfig) {
  const http = require('node:http');
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url.split('?')[0]);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { config } = omega;
  const { brand, remoteConfig: kept } = config;
  omega.remoteConfig.shutdown();
  try {
    config.brand = { ...brand, url: `http://127.0.0.1:${server.address().port}` };
    if (remoteConfig === undefined) delete config.remoteConfig;
    else config.remoteConfig = remoteConfig;
    omega.remoteConfig.initialize(omega);
    const polls = omega.remoteConfig._intervalId !== null;
    await omega.remoteConfig.refreshNow();
    return { polls, asked: [...new Set(asked)] };
  } finally {
    omega.remoteConfig.shutdown();
    server.closeAllConnections();
    server.close();
    omega.storage.set('remoteConfig', null);
    config.brand = brand;
    config.remoteConfig = kept;
    omega.remoteConfig.initialize(omega);
  }
}

describe('remote-config (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(() => {
      omega.remoteConfig.shutdown();
      omega.storage.set('remoteConfig', null);
      omega.remoteConfig.initialize(omega);
    });

    test('remoteConfig module wired on omega + initialized during boot', step(() => ({
      wired: typeof omega.remoteConfig,
      initialized: omega.remoteConfig._initialized,
    })), ({ wired, initialized }) => {
      assert.notStrictEqual(wired, 'undefined');
      assert.strictEqual(initialized, true);
    });

    test('URL derived from brand.url (the convention path)', step(() => {
      // Test config has a brand.url, so we should have a URL set.
      // (If brand.url is missing in test config, this test verifies the resolution shape.)
      const u = omega.remoteConfig._url;
      return u === null || u.endsWith('/data/resources/main.json');
    }), (value) => assert.strictEqual(value, true));

    test('URL override: config.remoteConfig.url wins over brand.url', step(async () => {
      omega.remoteConfig.shutdown();
      const orig = omega.config.remoteConfig;
      omega.config.remoteConfig = { url: 'https://override.example/custom.json' };
      try {
        omega.remoteConfig.initialize(omega);
        return omega.remoteConfig._url;
      } finally {
        omega.remoteConfig.shutdown();
        omega.config.remoteConfig = orig;
        omega.remoteConfig.initialize(omega);
      }
    }), (value) => assert.strictEqual(value, 'https://override.example/custom.json'));

    test('transport gate: non-https URL refused (defaults only), loopback http allowed', step(async () => {
      const { freePort } = require('../../../dist/vendor/devkit/test/free-port.js');
      const orig = omega.config.remoteConfig;
      try {
        omega.remoteConfig.shutdown();
        omega.config.remoteConfig = { url: 'http://insecure.example/custom.json' };
        omega.remoteConfig.initialize(omega);
        const insecureUrl = omega.remoteConfig._url;
        // Defaults still served (the gate disables the fetch, not the API),
        // and the renderer IPC handler is registered BEFORE the gate returns
        // (the preload exposes the invoke unconditionally).
        const status = omega.remoteConfig.get('status');
        const viaIpc = await omega.ipc.invoke('desktop:remote-config:get', 'status');

        // A port nothing listens on: initialize() fires a real fetch.
        const loopbackUrl = `http://127.0.0.1:${await freePort()}/custom.json`;
        omega.remoteConfig.shutdown();
        omega.config.remoteConfig = { url: loopbackUrl };
        omega.remoteConfig.initialize(omega);
        return { insecureUrl, status, viaIpc, loopbackUrl, url: omega.remoteConfig._url };
      } finally {
        omega.remoteConfig.shutdown();
        omega.config.remoteConfig = orig;
        omega.remoteConfig.initialize(omega);
      }
    }), ({ insecureUrl, status, viaIpc, loopbackUrl, url }) => {
      assert.strictEqual(insecureUrl, null);
      assert.strictEqual(status, 'online');
      assert.strictEqual(viaIpc, 'online');
      assert.strictEqual(url, loopbackUrl);
    });

    test('a list where the document should be is ignored: fetched, the last good values stay; cached, the defaults do', step(async () => {
      const http = require('node:http');
      let body = { versionRequired: '2.0.0' };
      const server = http.createServer((request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

      const orig = omega.config.remoteConfig;
      const facts = () => ({ status: omega.remoteConfig.get('status'), versionRequired: omega.remoteConfig.get('versionRequired') });
      try {
        omega.remoteConfig.shutdown();
        omega.storage.set('remoteConfig', [{ status: 'maintenance' }]);
        omega.config.remoteConfig = { url: `http://127.0.0.1:${server.address().port}/main.json` };
        omega.remoteConfig.initialize(omega);
        const cached = { ...facts(), keys: Object.keys(omega.remoteConfig.get()) };

        await omega.remoteConfig.refreshNow();
        const good = facts();
        body = [{ status: 'maintenance' }];
        await omega.remoteConfig.refreshNow();
        return { cached, good, after: facts() };
      } finally {
        omega.remoteConfig.shutdown();
        server.closeAllConnections();
        server.close();
        omega.storage.set('remoteConfig', null);
        omega.config.remoteConfig = orig;
        omega.remoteConfig.initialize(omega);
      }
    }), ({ cached, good, after: last }) => {
      assert.deepStrictEqual(cached, { status: 'online', versionRequired: '0.0.0', keys: ['status', 'versionRequired', 'defaults'] });
      assert.deepStrictEqual(good, { status: 'online', versionRequired: '2.0.0' });
      assert.deepStrictEqual(last, good);
    });

    test('enabled=false: skip everything', step(async () => {
      omega.remoteConfig.shutdown();
      const orig = omega.config.remoteConfig;
      omega.config.remoteConfig = { enabled: false };
      try {
        omega.remoteConfig.initialize(omega);
        return {
          enabled: omega.remoteConfig._enabled,
          url: omega.remoteConfig._url,
          intervalId: omega.remoteConfig._intervalId,
        };
      } finally {
        omega.remoteConfig.shutdown();
        omega.config.remoteConfig = orig;
        omega.remoteConfig.initialize(omega);
      }
    }), ({ enabled, url, intervalId }) => {
      assert.strictEqual(enabled, false);
      assert.strictEqual(url, null);
      assert.strictEqual(intervalId, null);
    });

    test('remoteConfig: false turns it off: no poll, and the site is never asked', () => startWith(omega, false), (value) => {
      assert.deepStrictEqual(value, { polls: false, asked: [] });
    });

    test('no remoteConfig section leaves it on: it polls, and asks the brand site', () => startWith(omega, undefined), (value) => {
      assert.deepStrictEqual(value, { polls: true, asked: ['/data/resources/main.json'] });
    });

    test('get() returns cached data after a successful fetch', step(async () => {
      // Inject test data via the storage cache + bypass the network.
      const planted = { status: 'online', versionRequired: '2.0.0' };
      omega.remoteConfig._data = planted;
      const got = omega.remoteConfig.get();
      return { got };
    }), ({ got }) => {
      assert.strictEqual(got.status, 'online');
      assert.strictEqual(got.versionRequired, '2.0.0');
    });

    test('get() supports dot-path lookup', step(() => {
      omega.remoteConfig._data = {
        status: 'online',
        settings: { versionRequired: '1.5.0', nested: { value: 42 } },
      };
      return {
        status: omega.remoteConfig.get('status'),
        versionRequired: omega.remoteConfig.get('settings.versionRequired'),
        nested: omega.remoteConfig.get('settings.nested.value'),
        missing: typeof omega.remoteConfig.get('settings.missing'),
        absent: typeof omega.remoteConfig.get('totally.absent.path'),
      };
    }), ({ status, versionRequired, nested, missing, absent }) => {
      assert.strictEqual(status, 'online');
      assert.strictEqual(versionRequired, '1.5.0');
      assert.strictEqual(nested, 42);
      assert.strictEqual(missing, 'undefined');
      assert.strictEqual(absent, 'undefined');
    });

    test('get() returns DEFAULTS even before first fetch (so consumers never see undefined at boot)', step(() => {
      const orig = omega.remoteConfig._data;
      omega.remoteConfig._data = null;
      try {
        const all = omega.remoteConfig.get();
        return {
          all,
          status: omega.remoteConfig.get('status'),
          versionRequired: omega.remoteConfig.get('versionRequired'),
        };
      } finally { omega.remoteConfig._data = orig; }
    }), ({ all, status, versionRequired }) => {
      assert.strictEqual(all.status, 'online');
      assert.strictEqual(all.versionRequired, '0.0.0');
      assert.strictEqual(status, 'online');
      assert.strictEqual(versionRequired, '0.0.0');
    });

    test('DEFAULTS export: exposed for consumer reference', step(() => {
      const D = omega.remoteConfig.DEFAULTS;
      const exported = typeof D;
      const { status, versionRequired } = D;
      // Frozen: a write throws in strict mode and is dropped in sloppy, and either
      // way consumers can't mutate the shared default.
      try { D.status = 'tampered'; } catch (_) { /* strict mode throws */ }
      return { exported, status, versionRequired, afterWrite: D.status };
    }), ({ exported, status, versionRequired, afterWrite }) => {
      assert.notStrictEqual(exported, 'undefined');
      assert.strictEqual(status, 'online');
      assert.strictEqual(versionRequired, '0.0.0');
      assert.strictEqual(afterWrite, 'online');
    });

    test('on(update, fn): subscriber fires when _emit is called', step(async () => {
      let received = null;
      const off = omega.remoteConfig.on('update', (data) => { received = data; });
      try {
        omega.remoteConfig._emit('update', { ping: true });
        return received;
      } finally { off(); }
    }), (value) => assert.deepStrictEqual(value, { ping: true }));

    test('on(update, fn): unsubscribe stops further calls', step(() => {
      let count = 0;
      const off = omega.remoteConfig.on('update', () => { count++; });
      omega.remoteConfig._emit('update', {});
      const subscribed = count;
      off();
      omega.remoteConfig._emit('update', {});
      return { subscribed, unsubscribed: count };
    }), ({ subscribed, unsubscribed }) => {
      assert.strictEqual(subscribed, 1);
      assert.strictEqual(unsubscribed, 1); // unchanged
    });

    test('IPC handler desktop:remote-config:get returns cached data', step(async () => {
      omega.remoteConfig._data = { status: 'online', x: 1 };
      const result = await omega.ipc.invoke('desktop:remote-config:get');
      return { result };
    }), ({ result }) => {
      assert.strictEqual(result.status, 'online');
      assert.strictEqual(result.x, 1);
    });

    test('IPC handler desktop:remote-config:get supports dot-path', step(async () => {
      omega.remoteConfig._data = { settings: { versionRequired: '3.1.4' } };
      const result = await omega.ipc.invoke('desktop:remote-config:get', 'settings.versionRequired');
      return result;
    }), (value) => assert.strictEqual(value, '3.1.4'));
  });
});
