// Verifies every lib was initialized during the main-process boot sequence.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// Every library src/main.js assigns, by its property name
const LIBS = [
  'storage', 'theme', 'fontawesome', 'sentry', 'protocol', 'deepLink', 'authFlow', 'appState',
  'ipc', 'autoUpdater', 'tray', 'menu', 'contextMenu', 'startup', 'auth', 'windows', 'context',
  'usage', 'remoteConfig', 'remoteScripts', 'analytics', 'restartManager',
];

describe('boot sequence (main)', () => {
  inApp('main', ({ test, omega }) => {
    test('config was loaded', () => ({
      hasConfig: Boolean(omega.config),
      brandId: omega.config.brand.id,
    }), ({ hasConfig, brandId }) => {
      assert.ok(hasConfig);
      assert.ok(brandId);
    });

    // The 22 libraries, each a plain property of the one instance and each
    // brought up by initialize(). `auth` is the main-side auth (lib/auth.js);
    // the instance holds no `omega` property.
    test('every library is on the instance and initialized', () => ({
      missing: LIBS.filter((name) => !omega[name]),
      uninitialized: LIBS.filter((name) => omega[name] && omega[name]._initialized !== true),
      count: LIBS.length,
      nested: typeof omega.omega,
    }), ({ missing, uninitialized, count, nested }) => {
      assert.deepStrictEqual(missing, []);
      assert.deepStrictEqual(uninitialized, [], `not initialized by the boot: ${uninitialized.join(', ')}`);
      assert.strictEqual(count, 22);
      assert.strictEqual(nested, 'undefined');
    });

    // The one instance a consumer's main.js requires IS the one the harness booted
    test('the module exports ONE instance, and .Omega is its constructor', () => {
      const main = require('../../../dist/main.js');
      return {
        sameInstance: main === omega,
        constructorType: typeof main.Omega,
        isInstance: main instanceof main.Omega,
        constructorIsOmega: main.constructor === main.Omega,
      };
    }, ({ sameInstance, constructorType, isInstance, constructorIsOmega }) => {
      assert.strictEqual(sameInstance, true);
      assert.strictEqual(constructorType, 'function');
      assert.ok(isInstance);
      assert.strictEqual(constructorIsOmega, true);
    });

    test('ready settled with the instance', async () => (await omega.ready) === omega,
      (settledWithInstance) => assert.strictEqual(settledWithInstance, true));

    test('getEnvironment returns testing under the test harness', () => {
      // The harness spawn names OMEGA_ENVIRONMENT=testing, the one input.
      return omega.getEnvironment();
    }, (value) => assert.strictEqual(value, 'testing'));
  });
});
