// test-stealth predicate tests: the single source of truth for "keep test-run UI
// invisible and non-intrusive", read by window-manager, main.js and the test
// harness. The env contract (OMEGA_ENVIRONMENT, the ONE environment input, plus
// OMEGA_TEST_SHOW) runs directly in plain Node, each case on an env of its own.

const isTestStealth = require('../../../dist/utils/test-stealth.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/desktop/test');

describe('test-stealth predicate', () => {
  test('true in testing mode without OMEGA_TEST_SHOW', () => {
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_TEST_SHOW: undefined });
    assert.strictEqual(isTestStealth(undefined, { env }), true);
  });

  test('OMEGA_TEST_SHOW=1 opts out even in testing mode', () => {
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_TEST_SHOW: '1' });
    assert.strictEqual(isTestStealth(undefined, { env }), false);
  });

  test('false outside testing mode regardless of OMEGA_TEST_SHOW', () => {
    const development = ownEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_TEST_SHOW: undefined });
    assert.strictEqual(isTestStealth(undefined, { env: development }), false);
    const production = ownEnv({ OMEGA_ENVIRONMENT: 'production', OMEGA_TEST_SHOW: '1' });
    assert.strictEqual(isTestStealth(undefined, { env: production }), false);
  });

  test('a provided instance answers from the config IT was baked with', () => {
    // An instance carrying the shared isTesting() answers like the runtime
    // `omega` instances: they all read the ONE input, the env's
    // variable, or the baked `config.environment` when the env has none.
    const { isTesting } = require('../../../dist/utils/mode-helpers.js');
    const env = ownEnv(['OMEGA_ENVIRONMENT', 'OMEGA_TEST_SHOW']);
    const testing = { isTesting, config: { environment: 'testing' } };
    assert.strictEqual(isTestStealth(testing, { env }), true);

    const production = { isTesting, config: { environment: 'production' } };
    assert.strictEqual(isTestStealth(production, { env }), false);
  });
});
