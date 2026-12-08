/**
 * Entry tests — the platform wrappers (#380).
 *
 * The load-bearing one: when the config says off, the SDK is never require()d
 * at all. That is the standard @omega.js/desktop set (a brand with no DSN must
 * not pay for a dependency it never uses), and it is checked against the real
 * require cache, not a stub.
 */
const assert = require('node:assert/strict');
const { describe, test, withEnv, silenceConsole } = require('@omega.js/devkit/test');

const node = require('../src/node.js');
const main = require('../src/main.js');
const renderer = require('../src/renderer.js');
const preload = require('../src/preload.js');

function sentryModulesLoaded() {
  return Object.keys(require.cache).filter((file) => file.includes(`${require('node:path').sep}@sentry${require('node:path').sep}`));
}

// The electron SDK is the ONE thing stubbed here: booting @sentry/electron in a
// bare Node process (no app, no ipc) would take the run down. Everything the
// test asserts — the gates, the identity read, the tag — is the real code path.
function withStubbedElectronSDK(t, entry, run) {
  const stubbed = [];

  for (const request of ['@sentry/electron/main', '@sentry/electron/renderer']) {
    const file = require.resolve(request);
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { init: (options) => { stubbed.init = options; } } };
    stubbed.push(file);
  }

  // A packaged production artifact: nothing kills reporting, and the process
  // names no environment, so the gates read the environment the BUILD baked
  // into the host's config the way a renderer bundle does.
  return withEnv({ OMEGA_SENTRY_ENABLED: undefined, OMEGA_ENVIRONMENT: undefined }, () => {
    try {
      // The disabled-reason log lines these entries print.
      silenceConsole(t);
      run();
      return stubbed.init;
    } finally {
      entry.shutdown();
      for (const file of stubbed) delete require.cache[file];
    }
  });
}

describe('entries', () => {
  test('an off config never loads an SDK: not @sentry/node, not @sentry/electron', (t) => {
    silenceConsole(t);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'nothing is loaded before the first initialize');

    // A production process: only the off config keeps the SDK out.
    withEnv({ OMEGA_ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(node.initialize({ config: { providers: { sentry: { dsn: '' } } }, isProduction: false }), null, 'the node entry hands back no SDK');
      main.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' });
      preload.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } } });
    });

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

  test('the node entry runs its host gates: a test run reports nothing', (t) => withEnv({ OMEGA_ENVIRONMENT: 'testing' }, () => {
    silenceConsole(t);
    const Sentry = node.initialize({
      config: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1' } } },
      isProduction: true,
    });
    assert.strictEqual(Sentry, null);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'a killed run never loads the SDK either');
  }));

  test('the package entry resolves to the main-process module outside a renderer', () => {
    assert.strictEqual(require('../src/index.js'), main);
  });

  test('the electron entries tag the release brand.id@version, the one format every target uses', (t) => {
    const host = {
      // The environment is the artifact's own baked fact (#817): it is what the
      // gates read on a surface that passes no runtime production signal, and
      // reporting is live here because that fact says production.
      config:     { environment: 'production', brand: { id: 'paperloom' }, monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1' } } } },
      getVersion: () => '1.4.2',
    };

    const mainInit = withStubbedElectronSDK(t, main, () => main.initialize(host));
    assert.strictEqual(mainInit.release, 'paperloom@1.4.2', 'main tags the app version under the brand id');

    const rendererInit = withStubbedElectronSDK(t, renderer, () => renderer.initialize(host));
    assert.strictEqual(rendererInit.release, 'paperloom@1.4.2', 'the renderer reports the same release as its main process');
  });
});
