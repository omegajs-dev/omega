// Build-layer tests for the desktop's error-reporting WIRING. The policy itself is
// @omega.js/monitoring's, proven by its own suite. Here: the vendored entry resolves
// in a main-process context, the `sentry` surface is the one every lib calls, and a
// brand with no DSN gets a silent no-op instead of a crash.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const MONITORING = path.join(FRAMEWORK_ROOT, 'dist', 'vendor', 'monitoring');

describe('sentry: the @omega.js/monitoring wiring', () => {
  const step = steps();

  test('the package entry resolves to the main-process module outside a renderer', step(() => {
    const sentry = require(path.join(MONITORING, 'index.js'));
    assert.strictEqual(sentry, require(path.join(MONITORING, 'main.js')));
    assert.strictEqual(typeof sentry.initialize, 'function');
    assert.strictEqual(typeof sentry.captureException, 'function');
    assert.strictEqual(typeof sentry.captureMessage, 'function');
    assert.strictEqual(typeof sentry.setUser, 'function');
  }));

  test('a desktop config with no DSN initializes to disabled', step(() => {
    const main = require(path.join(MONITORING, 'main.js'));
    main.shutdown();
    main.initialize({ config: { monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' });
    assert.strictEqual(main._initialized, true);
    assert.strictEqual(main._enabled, false);
  }));

  test('every call on a disabled sentry is a no-op, never a throw', step(() => {
    const main = require(path.join(MONITORING, 'main.js'));
    main.shutdown();
    let threw;
    try {
      main.captureException(new Error('test'));
      main.captureMessage('test');
      // lib/auth.js calls this on every auth change, a documented no-op when off.
      main.setUser({ uid: 'abc', email: 'user@example.com' });
    } catch (e) {
      threw = e;
    }
    assert.strictEqual(threw, undefined);
  }));

  // The renderer's @omega.js/client tags every report `<brand.id>@<version>`
  // and falls back to the build stamp with no version. The bake is the
  // renderer's ONLY channel and it hands the client `buildJson.config`
  // alone, so the app's version rides INSIDE that object.
  test('the bundle bake folds the app version into the config the renderer hands the client', step(() => {
    const { composeBuildConfig, buildFacts } = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));

    const pkg = { version: '3.1.4' };
    const mode = { environment: 'production', build: true, publish: false };
    const packaged = composeBuildConfig({ brand: { id: 'paperloom' } }, buildFacts({ pkg, mode, dev: null }));
    assert.strictEqual(packaged.version, '3.1.4');
    assert.strictEqual(packaged.brand.id, 'paperloom');
    assert.strictEqual(packaged.dev, undefined);

    // A dev build carries the resolved local-stack map beside it.
    const local = composeBuildConfig(
      { brand: { id: 'paperloom' } },
      buildFacts({ pkg, mode: { ...mode, environment: 'development', build: false }, dev: { ports: { auth: 9099 } } }),
    );
    assert.strictEqual(local.version, '3.1.4');
    assert.strictEqual(local.dev.ports.auth, 9099);
  }));

  test('the preload surface is reachable and silent when disabled', step(() => {
    const preload = require('../../../dist/vendor/monitoring/preload.js');
    preload.initialize({ config: { monitoring: { providers: { sentry: { dsn: '' } } } } });
    assert.strictEqual(preload._enabled, false);
    preload.captureException(new Error('test'));
  }));
});
