const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

describe('config', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  test('Configuration & Initialization > should initialize with brand-centric format', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      // The one environment input a browser context has (#817), the fact every
      // OMEGA build bakes: a config assembled by hand states it too.
      environment: 'testing',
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
      sentry: { enabled: false },
    });

    assert.strictEqual(omega.config.brand?.id, 'test-brand');
    assert.strictEqual(omega.config.brand?.name, 'Test Brand');
    assert.strictEqual(omega.config.firebase?.app?.enabled, false);
    assert.strictEqual(omega.config.firebase?.app?.config?.apiKey, 'test-key');
  });

  test('Configuration & Initialization > should merge validRedirectHosts into config', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      ...TEST_CONFIG,
      validRedirectHosts: ['app.example.com', 'admin.example.com'],
    });

    const hosts = omega.config.validRedirectHosts;
    assert.ok(Array.isArray(hosts));
    assert.ok(hosts.includes('app.example.com'));
    assert.ok(hosts.includes('admin.example.com'));
  });

  test('Configuration & Initialization > should deep-merge defaults for missing keys', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize(TEST_CONFIG);

    assert.strictEqual(typeof omega.config.buildTime, 'number');
    assert.strictEqual(omega.config.auth?.enabled, true);
  });

  test('Configuration & Initialization > #817: the environment has NO default here, it is the artifact\'s own baked fact', async () => {
    await beforeEachHook();
    const omega = getOmega();

    // The config carries exactly what was baked, never a seeded 'production'.
    await omega.initialize({ ...TEST_CONFIG, environment: 'development' });
    assert.strictEqual(omega.config.environment, 'development');
    assert.strictEqual(omega.getEnvironment(), 'development');

    // A config that carries none is a broken build, and the read says so by
    // name instead of quietly answering production and talking to LIVE Firebase.
    // The service worker is off for this one boot: its registration reads the
    // same surface now, so a broken artifact fails THAT by name too, and this
    // case is about the read, not about the registration.
    const { environment, ...withoutEnvironment } = TEST_CONFIG;
    await omega.initialize({ ...withoutEnvironment, serviceWorker: { enabled: false } });
    assert.strictEqual(omega.config.environment, undefined, 'nothing seeded a default');
    assert.throws(() => omega.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => omega.isDevelopment(), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('Configuration & Initialization > #377: a nulled settings blob is omitted from the Chatsy options', async () => {
    await beforeEachHook();
    // The web build's public config filter inlines `settings: null` for brands
    // that set no widget settings, and that null survives the merge. Forwarding
    // it into the chatsy package crashed its constructor (reading 'button' of
    // null), so the widget silently never booted.
    const omega = getOmega();
    assert.deepStrictEqual(omega._chatsyOptions({ settings: null }), {});
    assert.deepStrictEqual(omega._chatsyOptions({ settings: { button: { icon: 'default' } } }), { settings: { button: { icon: 'default' } } });
  });

  test('Configuration & Initialization > should skip Firebase when the nested config has only empty values (framework merge artifact)', async () => {
    await beforeEachHook();
    const omega = getOmega();

    // UJM's Jekyll config chain always merges the base template's empty-string
    // Firebase keys into Firebase-less sites - a blob like this must NOT count
    // as a Firebase config (initializing on it crashes with auth/invalid-api-key)
    await omega.initialize({
      environment: 'testing',
      brand: { id: 'test-brand', name: 'Test Brand' },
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
      sentry: { enabled: false },
    });

    assert.strictEqual(omega._resolveFirebaseConfig(), null);
  });

  test('Configuration & Initialization > should skip Firebase when cloud.config has an empty apiKey', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      environment: 'testing',
      brand: { id: 'test-brand', name: 'Test Brand' },
      cloud: { provider: 'firebase', config: { apiKey: '', projectId: '' } },
      sentry: { enabled: false },
    });

    assert.strictEqual(omega._resolveFirebaseConfig(), null);
  });

  test('Configuration & Initialization > should resolve Firebase configs that carry a real apiKey', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      environment: 'testing',
      brand: { id: 'test-brand', name: 'Test Brand' },
      firebase: {
        app: {
          enabled: false,
          config: {
            apiKey: 'test-key',
            authDomain: 'test.firebaseapp.com',
            projectId: 'test-project',
          },
        },
      },
      sentry: { enabled: false },
    });

    const resolved = omega._resolveFirebaseConfig();
    assert.ok(resolved);
    assert.strictEqual(resolved.apiKey, 'test-key');
  });

  // #894: every surface hands the client the SAME resolved subset now
  // (OMEGA_BUILD_JSON.config, straight off omega.json5's canonical shape), so
  // the mapping that used to live in web's engine.js, web's foot.html and the
  // extension's bundle task lives in ONE place: here.
  test('Configuration & Initialization > #894: the omega.json5 `client` blob IS this contract\'s top level', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      environment: 'testing',
      brand: { id: 'test-brand' },
      client: {
        auth: { config: { policy: 'authenticated', allowSubdomainAuth: false } },
        exitPopup: { enabled: false },
        env: { flavor: 'canary' },
      },
      cloud: { provider: 'firebase', config: { apiKey: '' } },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });

    assert.strictEqual(omega.config.auth.config.policy, 'authenticated');
    assert.strictEqual(omega.config.auth.config.allowSubdomainAuth, false);
    // The defaults still fill the rest of a blob key the brand only half-authored
    assert.strictEqual(omega.config.auth.config.redirects.unauthenticated, '/signup');
    assert.strictEqual(omega.config.exitPopup.enabled, false);
    assert.deepStrictEqual(omega.config.env, { flavor: 'canary' });
    // …and the blob itself is not a second home for the same keys
    assert.strictEqual(omega.config.client, undefined);
  });

  // Read through _processConfiguration, not initialize(): a resolved `enabled`
  // boots the real Sentry SDK, and what is under test is the MAPPING.
  test('Configuration & Initialization > #894: monitoring.providers.sentry.dsn is the ONE sentry switch', async () => {
    await beforeEachHook();
    const config = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://key@sentry.io/1', replaysSessionSampleRate: 0.5 } } },
    });

    assert.strictEqual(config.sentry.enabled, true);
    assert.strictEqual(config.sentry.config.dsn, 'https://key@sentry.io/1');
    assert.strictEqual(config.sentry.config.replaysSessionSampleRate, 0.5);
  });

  test('Configuration & Initialization > #894: no canonical dsn means reporting OFF, and a legacy client.sentry blob still wins that', async () => {
    await beforeEachHook();
    const off = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    assert.strictEqual(off.sentry.enabled, false);

    // #485 part 3: a brand still parked at the legacy home keeps reporting
    // until the one-time migration moves it.
    const legacy = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: true, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    assert.strictEqual(legacy.sentry.enabled, true);
    assert.strictEqual(legacy.sentry.config.dsn, 'https://legacy@sentry.io/2');
  });

  test('Configuration & Initialization > #894: a canonical dsn OUTRANKS a legacy client.sentry blob', async () => {
    await beforeEachHook();
    const config = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: false, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://canonical@sentry.io/1' } } },
    });

    assert.strictEqual(config.sentry.enabled, true);
    assert.strictEqual(config.sentry.config.dsn, 'https://canonical@sentry.io/1');
  });

  // #896: a surface that CANNOT be sniffed bakes its own `runtime` fact, and
  // the client takes it. A packaged Electron renderer is a browser with no
  // Electron globals of its own, so the sniff below it answers 'web' and every
  // runtime-gated read (device.isExtension, analytics' supported runtimes, the
  // html data-runtime stamp) was told the wrong surface.
  test('Configuration & Initialization > #896: a baked config.runtime wins over the sniff', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({ ...TEST_CONFIG, runtime: 'electron' });

    assert.strictEqual(omega.utilities.getRuntime(), 'electron');
  });

  test('Configuration & Initialization > #896: with no baked runtime, the sniff still answers (web in a plain browser)', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({ ...TEST_CONFIG });

    assert.strictEqual(omega.utilities.getRuntime(), 'web');
  });
});
