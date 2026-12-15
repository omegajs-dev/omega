const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// The client with no browser at all, for the cases that read the mapping alone:
// booting a resolved Sentry switch would start the SDK, and what is under test is the MAPPING.
async function bareClient() {
  const { Omega } = await import('../../src/index.js');
  return new Omega();
}

describe('config', () => {
  test('Configuration & Initialization > a nulled settings blob is omitted from the Chatsy options', async () => {
    // The web build's public config filter inlines `settings: null` for brands
    // that set no widget settings, and that null survives the merge. Forwarding
    // it into the chatsy package crashed its constructor (reading 'button' of
    // null), so the widget silently never booted.
    const omega = await bareClient();
    assert.deepStrictEqual(omega._chatsyOptions({ settings: null }), {});
    assert.deepStrictEqual(omega._chatsyOptions({ settings: { button: { icon: 'default' } } }), { settings: { button: { icon: 'default' } } });
  });

  test('Configuration & Initialization > monitoring.providers.sentry.dsn is the ONE sentry switch', async () => {
    const config = (await bareClient())._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://key@sentry.io/1', replaysSessionSampleRate: 0.5 } } },
    });

    assert.strictEqual(config.sentry.enabled, true);
    assert.strictEqual(config.sentry.config.dsn, 'https://key@sentry.io/1');
    assert.strictEqual(config.sentry.config.replaysSessionSampleRate, 0.5);
  });

  test('Configuration & Initialization > no canonical dsn means reporting OFF, and a legacy client.sentry blob still wins that', async () => {
    const omega = await bareClient();
    const off = omega._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    assert.strictEqual(off.sentry.enabled, false);

    // A brand still parked at the legacy home keeps reporting until the one-time
    // migration moves it.
    const legacy = omega._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: true, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    assert.strictEqual(legacy.sentry.enabled, true);
    assert.strictEqual(legacy.sentry.config.dsn, 'https://legacy@sentry.io/2');
  });

  test('Configuration & Initialization > a canonical dsn OUTRANKS a legacy client.sentry blob', async () => {
    const config = (await bareClient())._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: false, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://canonical@sentry.io/1' } } },
    });

    assert.strictEqual(config.sentry.enabled, true);
    assert.strictEqual(config.sentry.config.dsn, 'https://canonical@sentry.io/1');
  });

  test('Configuration & Initialization > should initialize with brand-centric format', async () => {
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        brand: {
          id: 'test-brand',
          name: 'Test Brand',
          description: 'Test description',
          contact: { email: 'test@example.com' },
        },
        firebase: {
          app: {
            enabled: false,
            config: {
              apiKey: 'test-key',
              authDomain: 'test.firebaseapp.com',
              projectId: 'test-project',
              appId: '1:test:web:test',
              messagingSenderId: '123456789',
            },
          },
        },
      },
    });

    const config = await call(({ omega }) => ({ brand: omega.config.brand, app: omega.config.firebase.app }));
    assert.strictEqual(config.brand.id, 'test-brand');
    assert.strictEqual(config.brand.name, 'Test Brand');
    assert.strictEqual(config.app.enabled, false);
    assert.strictEqual(config.app.config.apiKey, 'test-key');
  });

  test('Configuration & Initialization > should merge validRedirectHosts into config', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, validRedirectHosts: ['app.example.com', 'admin.example.com'] } });
    assert.deepStrictEqual(await call(({ omega }) => omega.config.validRedirectHosts), ['app.example.com', 'admin.example.com']);
  });

  test('Configuration & Initialization > should deep-merge defaults for missing keys', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const config = await call(({ omega }) => ({ buildTime: omega.config.buildTime, auth: omega.config.auth.enabled }));
    assert.strictEqual(typeof config.buildTime, 'number');
    assert.strictEqual(config.auth, true);
  });

  test('Configuration & Initialization > the environment has NO default here, it is the artifact\'s own baked fact', async () => {
    // The config carries exactly what was baked, never a seeded 'production'.
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, environment: 'development' } });
    assert.deepStrictEqual(await call(({ omega }) => [omega.config.environment, omega.getEnvironment()]), ['development', 'development']);

    // A config that carries none is a broken build, and the read says so by name
    // instead of answering production and talking to LIVE Firebase.
    const { environment, ...withoutEnvironment } = PAGE_CONFIG;
    const seeded = await call(async ({ omega }, config) => {
      await omega.initialize(config);
      return 'environment' in omega.config;
    }, withoutEnvironment);
    assert.strictEqual(seeded, false, 'nothing seeded a default');
    await assert.rejects(call(({ omega }) => omega.getEnvironment()), { message: /OMEGA_ENVIRONMENT/ });
    await assert.rejects(call(({ omega }) => omega.isDevelopment()), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('Configuration & Initialization > should skip Firebase when the nested config has only empty values (framework merge artifact)', async () => {
    // UJM's Jekyll config chain always merges the base template's empty-string
    // Firebase keys into Firebase-less sites - a blob like this must NOT count
    // as a Firebase config (initializing on it crashes with auth/invalid-api-key)
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        firebase: {
          app: {
            enabled: true,
            config: {
              apiKey: '',
              authDomain: '',
              databaseURL: '',
              projectId: '',
              storageBucket: '',
              messagingSenderId: '',
              appId: '',
              measurementId: '',
            },
          },
        },
      },
    });

    assert.strictEqual(await call(({ omega }) => omega._resolveFirebaseConfig()), null);
  });

  test('Configuration & Initialization > should skip Firebase when cloud.config has an empty apiKey', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, cloud: { provider: 'firebase', config: { apiKey: '', projectId: '' } } } });
    assert.strictEqual(await call(({ omega }) => omega._resolveFirebaseConfig()), null);
  });

  test('Configuration & Initialization > should resolve Firebase configs that carry a real apiKey', async () => {
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        firebase: {
          app: { enabled: false, config: { apiKey: 'test-key', authDomain: 'test.firebaseapp.com', projectId: 'test-project' } },
        },
      },
    });

    assert.strictEqual((await call(({ omega }) => omega._resolveFirebaseConfig())).apiKey, 'test-key');
  });

  // Every surface hands the client the SAME resolved subset
  // (OMEGA_BUILD_JSON.config, straight off omega.json5's canonical shape), so
  // the mapping lives in ONE place: here.
  test('Configuration & Initialization > the omega.json5 `client` blob IS this contract\'s top level', async () => {
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        client: {
          auth: { config: { policy: 'authenticated', allowSubdomainAuth: false } },
          exitPopup: { enabled: false },
          env: { flavor: 'canary' },
        },
        cloud: { provider: 'firebase', config: { apiKey: '' } },
        monitoring: { enabled: true, providers: { sentry: {} } },
      },
    });

    const config = await call(({ omega }) => omega.config);
    assert.strictEqual(config.auth.config.policy, 'authenticated');
    assert.strictEqual(config.auth.config.allowSubdomainAuth, false);
    // The defaults still fill the rest of a blob key the brand only half-authored
    assert.strictEqual(config.auth.config.redirects.unauthenticated, '/signup');
    assert.strictEqual(config.exitPopup.enabled, false);
    assert.deepStrictEqual(config.env, { flavor: 'canary' });
    // …and the blob itself is not a second home for the same keys
    assert.strictEqual(config.client, undefined);
  });

  // A surface that CANNOT be sniffed bakes its own `runtime` fact, and the client
  // takes it: a packaged Electron renderer has no Electron globals, so the sniff
  // would answer 'web' to every runtime-gated read.
  test('Configuration & Initialization > a baked config.runtime wins over the sniff', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, runtime: 'electron' } });
    assert.strictEqual(await call(({ omega }) => omega.utilities.getRuntime()), 'electron');
  });

  test('Configuration & Initialization > with no baked runtime, the sniff still answers (web in a plain browser)', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    assert.strictEqual(await call(({ omega }) => omega.utilities.getRuntime()), 'web');
  });
});
