// Build-layer test for utils/mode-helpers.js: the cross-context helpers
// (isDevelopment / isProduction / isTesting / getVersion) in a Node context (no
// `chrome` global). The environment four are the ONE shared module's, re-exported
// beside the extension's own getVersion(), and read ONE input: `OMEGA_ENVIRONMENT`
// in Node, the baked `config.environment` in an extension context. No default.

const path = require('path');
const fs   = require('fs');

const helpers = require(path.join(__dirname, '..', '..', 'dist', 'utils', 'mode-helpers.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, mkTmp } = require('@omega.js/extension/test');

describe('utils/mode-helpers: cross-context isDevelopment/isTesting/getVersion', () => {
  const step = steps();

  test('exports the plain functions { getEnvironment, isDevelopment, isProduction, isTesting, getVersion }, no mixin', step(() => {
    // The mixin is retired: the context classes call these as methods
    assert.strictEqual(helpers.attachTo, undefined);
    assert.strictEqual(typeof helpers.getEnvironment, 'function');
    assert.strictEqual(typeof helpers.isDevelopment, 'function');
    assert.strictEqual(typeof helpers.isProduction, 'function');
    assert.strictEqual(typeof helpers.isTesting, 'function');
    assert.strictEqual(typeof helpers.getVersion, 'function');
  }));

  test('the four calls ARE the shared module\'s, not a copy', step(() => {
    const shared = require('../../dist/vendor/config/environment.js');
    assert.strictEqual(helpers.getEnvironment, shared.getEnvironment);
    assert.strictEqual(helpers.isDevelopment, shared.isDevelopment);
    assert.strictEqual(helpers.isProduction, shared.isProduction);
    assert.strictEqual(helpers.isTesting, shared.isTesting);
  }));

  test('the three checks answer the one input, in Node', step(() => {
    for (const name of ['development', 'testing', 'production']) {
      withEnv({ OMEGA_ENVIRONMENT: name }, () => {
        assert.strictEqual(helpers.getEnvironment(), name);
        assert.strictEqual(helpers.isDevelopment(), name === 'development');
        assert.strictEqual(helpers.isTesting(), name === 'testing');
        assert.strictEqual(helpers.isProduction(), name === 'production');
      });
    }
  }));

  test('an extension context answers the BAKED config.environment', step(() => {
    // No process.env in a packed extension: the build bakes the word it was
    // built as into every bundle, and that is what the context reads.
    withEnv({ OMEGA_ENVIRONMENT: undefined }, () => {
      for (const name of ['development', 'testing', 'production']) {
        const context = { config: { environment: name } };
        assert.strictEqual(helpers.getEnvironment.call(context), name);
        assert.strictEqual(helpers.isTesting.call(context), name === 'testing');
      }
    });
  }));

  test('no input at all is a loud error naming OMEGA_ENVIRONMENT, never a default', step(() => {
    withEnv({ OMEGA_ENVIRONMENT: undefined }, () => {
      assert.throws(() => helpers.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ });
      assert.throws(() => helpers.isDevelopment(), { message: /OMEGA_ENVIRONMENT/ });
    });
    withEnv({ OMEGA_ENVIRONMENT: 'staging' }, () => {
      assert.throws(() => helpers.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ });
    });
  }));

  // The core invariant: is*() DERIVE from getEnvironment(), so they can
  // NEVER disagree with it, and exactly one is always true.
  test('invariant: is*() exactly matches getEnvironment() + mutually exclusive (every scenario)', step(() => {
    for (const name of ['development', 'testing', 'production']) {
      withEnv({ OMEGA_ENVIRONMENT: name }, () => {
        const e = helpers.getEnvironment();
        assert.strictEqual(e, name);
        assert.strictEqual(helpers.isDevelopment(), e === 'development');
        assert.strictEqual(helpers.isTesting(), e === 'testing');
        assert.strictEqual(helpers.isProduction(), e === 'production');
        const trueCount = [helpers.isDevelopment(), helpers.isTesting(), helpers.isProduction()].filter(Boolean).length;
        assert.strictEqual(trueCount, 1);
      });
    }
  }));

  test('getVersion() reads cwd package.json#version in Node context', step(() => {
    const tmp = mkTmp('extension-modehelpers-');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'x', version: '9.9.9' }));
    // Reading the process' one cwd is the behavior under test: borrow it, hand it back.
    const oldCwd = process.cwd();
    try {
      process.chdir(tmp);
      assert.strictEqual(helpers.getVersion(), '9.9.9');
    } finally {
      process.chdir(oldCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
