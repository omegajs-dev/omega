/**
 * env tests: the switches, and which one wins (#380). The production gate is
 * the ONE environment (#817), never a build-mode flag of its own.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { withEnv } = require('@omega.js/devkit/test/with-env');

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

describe('env', () => {
  test('OMEGA_SENTRY_ENABLED=false kills reporting outright', () => {
    const gates = withEnv({ ...CLEARED, OMEGA_SENTRY_ENABLED: 'false', OMEGA_ENVIRONMENT: 'production' }, () => readGates());
    expect(gates.killed).toBe(true);
    expect(gates.killedReason).toBe('OMEGA_SENTRY_ENABLED=false');
  });

  test('a test run never reports: the one environment naming testing kills it', () => {
    const gates = withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => readGates());
    expect(gates.killed).toBe(true);
    expect(gates.killedReason).toBe('test run (OMEGA_ENVIRONMENT=testing)');
  });

  test('the retired runner flag kills nothing: a production run with it still reports', () => {
    const gates = withEnv({ ...CLEARED, OMEGA_TEST_RUNNER: '1', OMEGA_ENVIRONMENT: 'production' }, () => readGates());
    expect(gates.killed).toBe(false);
    expect(gates.killedReason).toBe(null);
  });

  test('no switch but the environment = nothing killed, and not production', () => {
    const gates = withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => readGates());
    expect(gates.killed).toBe(false);
    expect(gates.killedReason).toBe(null);
    expect(gates.isProduction).toBe(false);
    expect(gates.allowInDev).toBe(false);
  });

  // #817: the ONE environment is the production signal for a host that passes
  // none, and OMEGA_BUILD_MODE is no longer a signal of its own: a build-mode run
  // of a development artifact used to report as production.
  test('the one environment is the production signal for a host with no runtime one', () => {
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => readGates()).isProduction).toBe(true);
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => readGates()).isProduction).toBe(false);
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => readGates()).isProduction).toBe(false);
  });

  test('OMEGA_BUILD_MODE decides nothing on its own any more', () => {
    expect(withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'true', OMEGA_ENVIRONMENT: 'development' }, () => readGates()).isProduction).toBe(false);
    expect(withEnv({ ...CLEARED, OMEGA_BUILD_MODE: 'false', OMEGA_ENVIRONMENT: 'production' }, () => readGates()).isProduction).toBe(true);
  });

  test('a browser-ish host answers from its baked config.environment', () => {
    // A desktop renderer bundle reads no env, so the gates read the same baked
    // fact every other surface answers from, off the host they were asked for.
    const gates = withEnv(CLEARED, () => readGates({ config: { environment: 'production' } }));
    expect(gates.isProduction).toBe(true);
  });

  test('a context that names no environment at all throws by name', () => {
    withEnv(CLEARED, () => expect(() => readGates()).toThrow(/OMEGA_ENVIRONMENT/));
  });

  test("a host's own production signal wins over the environment default", () => {
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => readGates({ isProduction: true })).isProduction).toBe(true);
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => readGates({ isProduction: false })).isProduction).toBe(false);
  });

  test('dev reporting opens from either side: the env override or the host option', () => {
    expect(withEnv({ ...CLEARED, OMEGA_SENTRY_FORCE: 'true', OMEGA_ENVIRONMENT: 'development' }, () => readGates()).allowInDev).toBe(true);
    expect(withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => readGates({ allowInDev: true })).allowInDev).toBe(true);
    expect(withEnv({ ...CLEARED, OMEGA_SENTRY_FORCE: 'yes', OMEGA_ENVIRONMENT: 'development' }, () => readGates()).allowInDev, 'only the literal true opens it').toBe(false);
  });

  test('a Node host turned down as not a production run is told how to force it', () => {
    const gates = withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => readGates());
    const { reason } = resolveConfig({ providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1' } } }, gates);
    expect(reason).toBe('not a production run (set OMEGA_SENTRY_FORCE=true to override)');
  });
});
