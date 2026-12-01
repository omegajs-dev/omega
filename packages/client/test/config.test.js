const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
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

    expect(omega.config.brand?.id).toBe('test-brand');
    expect(omega.config.brand?.name).toBe('Test Brand');
    expect(omega.config.firebase?.app?.enabled).toBe(false);
    expect(omega.config.firebase?.app?.config?.apiKey).toBe('test-key');
  });

  test('Configuration & Initialization > should merge validRedirectHosts into config', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({
      ...TEST_CONFIG,
      validRedirectHosts: ['app.example.com', 'admin.example.com'],
    });

    const hosts = omega.config.validRedirectHosts;
    expect(Array.isArray(hosts)).toBeTruthy();
    expect(hosts.includes('app.example.com')).toBeTruthy();
    expect(hosts.includes('admin.example.com')).toBeTruthy();
  });

  test('Configuration & Initialization > should deep-merge defaults for missing keys', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize(TEST_CONFIG);

    expect(typeof omega.config.buildTime).toBe('number');
    expect(omega.config.auth?.enabled).toBe(true);
  });

  test('Configuration & Initialization > #817: the environment has NO default here, it is the artifact\'s own baked fact', async () => {
    await beforeEachHook();
    const omega = getOmega();

    // The config carries exactly what was baked, never a seeded 'production'.
    await omega.initialize({ ...TEST_CONFIG, environment: 'development' });
    expect(omega.config.environment).toBe('development');
    expect(omega.getEnvironment()).toBe('development');

    // A config that carries none is a broken build, and the read says so by
    // name instead of quietly answering production and talking to LIVE Firebase.
    // The service worker is off for this one boot: its registration reads the
    // same surface now, so a broken artifact fails THAT by name too, and this
    // case is about the read, not about the registration.
    const { environment, ...withoutEnvironment } = TEST_CONFIG;
    await omega.initialize({ ...withoutEnvironment, serviceWorker: { enabled: false } });
    expect(omega.config.environment, 'nothing seeded a default').toBe(undefined);
    expect(() => omega.getEnvironment()).toThrow(/OMEGA_ENVIRONMENT/);
    expect(() => omega.isDevelopment()).toThrow(/OMEGA_ENVIRONMENT/);
  });

  test('Configuration & Initialization > #377: a nulled settings blob is omitted from the Chatsy options', async () => {
    await beforeEachHook();
    // The web build's public config filter inlines `settings: null` for brands
    // that set no widget settings, and that null survives the merge. Forwarding
    // it into the chatsy package crashed its constructor (reading 'button' of
    // null), so the widget silently never booted.
    const omega = getOmega();
    expect(omega._chatsyOptions({ settings: null })).toStrictEqual({});
    expect(omega._chatsyOptions({ settings: { button: { icon: 'default' } } })).toStrictEqual({ settings: { button: { icon: 'default' } } });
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

    expect(omega._resolveFirebaseConfig()).toBe(null);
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

    expect(omega._resolveFirebaseConfig()).toBe(null);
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
    expect(resolved).toBeTruthy();
    expect(resolved.apiKey).toBe('test-key');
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

    expect(omega.config.auth.config.policy).toBe('authenticated');
    expect(omega.config.auth.config.allowSubdomainAuth).toBe(false);
    // The defaults still fill the rest of a blob key the brand only half-authored
    expect(omega.config.auth.config.redirects.unauthenticated).toBe('/signup');
    expect(omega.config.exitPopup.enabled).toBe(false);
    expect(omega.config.env).toStrictEqual({ flavor: 'canary' });
    // …and the blob itself is not a second home for the same keys
    expect(omega.config.client).toBe(undefined);
  });

  // Read through _processConfiguration, not initialize(): a resolved `enabled`
  // boots the real Sentry SDK, and what is under test is the MAPPING.
  test('Configuration & Initialization > #894: monitoring.providers.sentry.dsn is the ONE sentry switch', async () => {
    await beforeEachHook();
    const config = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://key@sentry.io/1', replaysSessionSampleRate: 0.5 } } },
    });

    expect(config.sentry.enabled).toBe(true);
    expect(config.sentry.config.dsn).toBe('https://key@sentry.io/1');
    expect(config.sentry.config.replaysSessionSampleRate).toBe(0.5);
  });

  test('Configuration & Initialization > #894: no canonical dsn means reporting OFF, and a legacy client.sentry blob still wins that', async () => {
    await beforeEachHook();
    const off = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    expect(off.sentry.enabled).toBe(false);

    // #485 part 3: a brand still parked at the legacy home keeps reporting
    // until the one-time migration moves it.
    const legacy = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: true, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: {} } },
    });
    expect(legacy.sentry.enabled).toBe(true);
    expect(legacy.sentry.config.dsn).toBe('https://legacy@sentry.io/2');
  });

  test('Configuration & Initialization > #894: a canonical dsn OUTRANKS a legacy client.sentry blob', async () => {
    await beforeEachHook();
    const config = getOmega()._processConfiguration({
      brand: { id: 'test-brand' },
      client: { sentry: { enabled: false, config: { dsn: 'https://legacy@sentry.io/2' } } },
      monitoring: { enabled: true, providers: { sentry: { dsn: 'https://canonical@sentry.io/1' } } },
    });

    expect(config.sentry.enabled).toBe(true);
    expect(config.sentry.config.dsn).toBe('https://canonical@sentry.io/1');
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

    expect(omega.utilities.getRuntime()).toBe('electron');
  });

  test('Configuration & Initialization > #896: with no baked runtime, the sniff still answers (web in a plain browser)', async () => {
    await beforeEachHook();
    const omega = getOmega();
    await omega.initialize({ ...TEST_CONFIG });

    expect(omega.utilities.getRuntime()).toBe('web');
  });
});
