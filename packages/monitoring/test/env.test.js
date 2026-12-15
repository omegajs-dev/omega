/**
 * env tests: the switches, and which one wins. The production gate is
 * the ONE environment, never a build-mode flag of its own.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv } = require('@omega.js/devkit/test');

const { readGates } = require('../src/env.js');
const { resolveConfig } = require('../src/core.js');

// The monitoring env vars each case clears before setting its own. OMEGA_ENVIRONMENT
// is on the list because the production gate reads the ONE environment, not a
// build-mode flag of its own.
const CLEARED = {
  OMEGA_SENTRY_ENABLED: undefined,
  OMEGA_SENTRY_FORCE: undefined,
  OMEGA_BUILD_MODE: undefined,
  OMEGA_TEST_RUNNER: undefined,
  OMEGA_ENVIRONMENT: undefined,
};

// This process is a development run, so a read that misses the env it was handed shows.
applyEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' });

// The gates of a process holding exactly <vars> of those names.
const gatesOf = (vars, host) => readGates(host, { env: ownEnv({ ...CLEARED, ...vars }) });

describe('env', () => {
  test('OMEGA_SENTRY_ENABLED=false kills reporting outright', () => {
    const gates = gatesOf({ OMEGA_SENTRY_ENABLED: 'false', OMEGA_ENVIRONMENT: 'production' });
    assert.strictEqual(gates.killed, true);
    assert.strictEqual(gates.killedReason, 'OMEGA_SENTRY_ENABLED=false');
  });

  test('a test run never reports: the one environment naming testing kills it', () => {
    const gates = gatesOf({ OMEGA_ENVIRONMENT: 'testing' });
    assert.strictEqual(gates.killed, true);
    assert.strictEqual(gates.killedReason, 'test run (OMEGA_ENVIRONMENT=testing)');
  });

  test('with no env the gates answer from the process', () => {
    const gates = readGates();
    assert.strictEqual(gates.killed, false);
    assert.strictEqual(gates.isProduction, false);
  });

  test('OMEGA_TEST_RUNNER kills nothing: a production run with it still reports', () => {
    const gates = gatesOf({ OMEGA_TEST_RUNNER: '1', OMEGA_ENVIRONMENT: 'production' });
    assert.strictEqual(gates.killed, false);
    assert.strictEqual(gates.killedReason, null);
  });

  test('no switch but the environment = nothing killed, and not production', () => {
    const gates = gatesOf({ OMEGA_ENVIRONMENT: 'development' });
    assert.strictEqual(gates.killed, false);
    assert.strictEqual(gates.killedReason, null);
    assert.strictEqual(gates.isProduction, false);
    assert.strictEqual(gates.allowInDev, false);
  });

  // The ONE environment is the production signal for a host that passes none.
  // OMEGA_BUILD_MODE is no signal of its own: a build-mode run of a development
  // artifact must not report as production.
  test('the one environment is the production signal for a host with no runtime one', () => {
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'production' }).isProduction, true);
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'development' }).isProduction, false);
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'testing' }).isProduction, false);
  });

  test('OMEGA_BUILD_MODE decides nothing on its own', () => {
    assert.strictEqual(gatesOf({ OMEGA_BUILD_MODE: 'true', OMEGA_ENVIRONMENT: 'development' }).isProduction, false);
    assert.strictEqual(gatesOf({ OMEGA_BUILD_MODE: 'false', OMEGA_ENVIRONMENT: 'production' }).isProduction, true);
  });

  test('a browser-ish host answers from its baked config.environment', () => {
    // A desktop renderer bundle reads no env, so the gates read the same baked
    // fact every other surface answers from, off the host they were asked for.
    const gates = gatesOf({}, { config: { environment: 'production' } });
    assert.strictEqual(gates.isProduction, true);
  });

  test('a context that names no environment at all throws by name', () => {
    assert.throws(() => gatesOf({}), { message: /OMEGA_ENVIRONMENT/ });
  });

  test("a host's own production signal wins over the environment default", () => {
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'development' }, { isProduction: true }).isProduction, true);
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'production' }, { isProduction: false }).isProduction, false);
  });

  test('dev reporting opens from either side: the env override or the host option', () => {
    assert.strictEqual(gatesOf({ OMEGA_SENTRY_FORCE: 'true', OMEGA_ENVIRONMENT: 'development' }).allowInDev, true);
    assert.strictEqual(gatesOf({ OMEGA_ENVIRONMENT: 'development' }, { allowInDev: true }).allowInDev, true);
    assert.strictEqual(gatesOf({ OMEGA_SENTRY_FORCE: 'yes', OMEGA_ENVIRONMENT: 'development' }).allowInDev, false, 'only the literal true opens it');
  });

  test('a Node host turned down as not a production run is told how to force it', () => {
    const gates = gatesOf({ OMEGA_ENVIRONMENT: 'development' });
    const { reason } = resolveConfig({ providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1' } } }, gates);
    assert.strictEqual(reason, 'not a production run (set OMEGA_SENTRY_FORCE=true to override)');
  });
});
