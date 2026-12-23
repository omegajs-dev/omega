/**
 * Entry tests: the platform wrappers.
 *
 * The load-bearing one: when the config says off, the SDK is never require()d
 * at all. That is the standard @omega.js/desktop set (a brand with no DSN must
 * not pay for a dependency it never uses), and it is checked against the real
 * require cache, not a stub.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv, captureConsole, silenceConsole, stubModule } = require('@omega.js/devkit/test');

const node = require('../src/node.js');
const main = require('../src/main.js');
const renderer = require('../src/renderer.js');
const preload = require('../src/preload.js');

const DSN = 'https://key@o1.ingest.sentry.io/1';

// Every variable the gates read.
const SWITCHES = ['OMEGA_SENTRY_ENABLED', 'OMEGA_SENTRY_FORCE', 'OMEGA_ENVIRONMENT'];

// This process is a development run, so a read that misses the env it was handed shows.
applyEnv({ OMEGA_SENTRY_ENABLED: undefined, OMEGA_SENTRY_FORCE: undefined, OMEGA_ENVIRONMENT: 'development' });

// A packaged production artifact: nothing kills reporting, and its process
// names no environment, so the gates read the environment the BUILD baked
// into the host's config the way a renderer bundle does.
const PACKAGED = {
  config:     { environment: 'production', brand: { id: 'paperloom' }, monitoring: { providers: { sentry: { dsn: DSN } } } },
  getVersion: () => '1.4.2',
};

function sentryModulesLoaded() {
  return Object.keys(require.cache).filter((file) => file.includes(`${require('node:path').sep}@sentry${require('node:path').sep}`));
}

// What <entry> hands the electron SDK for the packaged host. The SDK is the ONE
// thing stubbed here: booting @sentry/electron in a bare Node process (no app,
// no ipc) would take the run down. The gates, the identity read and the tag
// are the real code path.
function packagedInit(t, entry) {
  const stubbed = {};
  const undos = ['@sentry/electron/main', '@sentry/electron/renderer']
    .map((request) => stubModule(require.resolve(request), { init: (options) => { stubbed.init = options; } }));

  try {
    // The disabled-reason log lines these entries print.
    silenceConsole(t);
    entry.initialize(PACKAGED, { env: ownEnv(SWITCHES) });
    return stubbed.init;
  } finally {
    entry.shutdown();
    undos.forEach((undo) => undo());
  }
}

describe('entries', () => {
  test('an off config never loads an SDK: not @sentry/node, not @sentry/electron', (t) => {
    silenceConsole(t);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'nothing is loaded before the first initialize');

    // A production process: only the off config keeps the SDK out.
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'production' });
    assert.strictEqual(node.initialize({ config: { providers: { sentry: { dsn: '' } } }, isProduction: false, env }), null, 'the node entry hands back no SDK');
    main.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' }, { env });
    preload.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } } }, { env });

    assert.strictEqual(main._enabled, false);
    assert.strictEqual(preload._enabled, false);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'and still nothing is loaded after');
  });

  test('a disabled main captures nothing and throws nothing', (t) => {
    silenceConsole(t);
    main.shutdown();
    main.captureException(new Error('never reported'));
    main.captureMessage('never reported');
    main.setUser({ uid: 'abc' });
    preload.shutdown();
    preload.captureException(new Error('never reported'));
  });

  test('the line a disabled main logs opens with its own tag', (t) => {
    const lines = captureConsole(t, ['log', 'info', 'warn', 'error', 'debug']);
    main.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' }, { env: ownEnv(SWITCHES) });

    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /^\[@omega\.js\/monitoring:main\] /);
  });

  test('the node entry runs its host gates: a test run reports nothing', (t) => {
    silenceConsole(t);
    const Sentry = node.initialize({
      config: { providers: { sentry: { dsn: DSN } } },
      isProduction: true,
      env: ownEnv({ OMEGA_ENVIRONMENT: 'testing' }),
    });
    assert.strictEqual(Sentry, null);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'a killed run never loads the SDK either');
  });

  test('an entry answers from the env it is handed, and from the process with none', (t) => {
    silenceConsole(t);
    t.after(() => preload.shutdown());

    preload.initialize(PACKAGED, { env: ownEnv(SWITCHES) });
    assert.strictEqual(preload._enabled, true, 'a packaged run reports');

    preload.initialize(PACKAGED);
    assert.strictEqual(preload._enabled, false, 'this process is a development run');
  });

  test('the package entry resolves to the main-process module outside a renderer', () => {
    assert.strictEqual(require('../src/index.js'), main);
  });

  test('the electron entries tag the release brand.id@version, the one format every target uses', (t) => {
    assert.strictEqual(packagedInit(t, main).release, 'paperloom@1.4.2', 'main tags the app version under the brand id');
    assert.strictEqual(packagedInit(t, renderer).release, 'paperloom@1.4.2', 'the renderer reports the same release as its main process');
  });
});
