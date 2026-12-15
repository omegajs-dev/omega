// Unit tests for src/environment.js, the ONE environment module.
//
// The contract under test: ONE input (`OMEGA_ENVIRONMENT` on Node, the baked
// `config.environment` in a browser context), no per-surface default, no
// sniffing, and a missing or unknown input is a loud error that NAMES the
// variable. The three is*() checks derive from getEnvironment(), so they can
// never disagree with it, and exactly one is true in every lane.

const { describe, test, applyEnv, ownEnv, bundledModule } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  ENV_ENVIRONMENTS,
  ENVIRONMENT_VAR,
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  setEnvironment,
  buildLaneEnvironment,
} = require('../../src/environment.js');

// This process is a test run, so a read that misses the env it was handed shows.
applyEnv({ [ENVIRONMENT_VAR]: 'testing' });

// The options of a call on an env where OMEGA_ENVIRONMENT is exactly `value`
// (absent when undefined). It is the ONLY input on Node, so this is the whole
// raw-signal surface.
const named = (value) => ({ env: ownEnv({ [ENVIRONMENT_VAR]: value }) });

describe('environment', () => {
  test('the vocabulary is the three names, and the variable is named once', () => {
    assert.deepStrictEqual(ENV_ENVIRONMENTS, ['development', 'testing', 'production']);
    assert.strictEqual(ENVIRONMENT_VAR, 'OMEGA_ENVIRONMENT');
  });

  test('getEnvironment(): each of the three names, and exactly one is*() true in each', () => {
    for (const name of ENV_ENVIRONMENTS) {
      const options = named(name);
      assert.strictEqual(getEnvironment(options), name);
      assert.strictEqual(isDevelopment(options), name === 'development', `isDevelopment for ${name}`);
      assert.strictEqual(isTesting(options), name === 'testing', `isTesting for ${name}`);
      assert.strictEqual(isProduction(options), name === 'production', `isProduction for ${name}`);

      const trueCount = [isDevelopment(options), isTesting(options), isProduction(options)].filter(Boolean).length;
      assert.strictEqual(trueCount, 1, `exactly one is*() true for ${name}`);
    }
  });

  test('with no env, the process names the environment', () => {
    assert.strictEqual(getEnvironment(), 'testing');
  });

  test('isProduction() is a real positive check, never !isDevelopment()', () => {
    const options = named('testing');
    assert.strictEqual(isDevelopment(options), false);
    assert.strictEqual(isProduction(options), false);
    assert.strictEqual(isTesting(options), true);
  });

  test('a missing input is a loud error naming OMEGA_ENVIRONMENT', () => {
    const options = named(undefined);
    assert.throws(() => getEnvironment(options), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => isDevelopment(options), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => isProduction(options), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => isTesting(options), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('an unknown name is a loud error naming OMEGA_ENVIRONMENT and the value', () => {
    assert.throws(() => getEnvironment(named('staging')), (error) => {
      assert.match(error.message, /OMEGA_ENVIRONMENT/);
      assert.match(error.message, /staging/);
      return true;
    });
    assert.throws(() => getEnvironment(named('')), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('a browser context reads the baked config.environment, and the variable wins when both exist', () => {
    const baked = { config: { environment: 'production' } };

    assert.strictEqual(getEnvironment.call(baked, named(undefined)), 'production');
    assert.strictEqual(isProduction.call(baked, named(undefined)), true);

    // Node's own input is the answer wherever it exists: a lane that named one
    // is never overruled by an artifact's record of what it was BUILT as.
    assert.strictEqual(getEnvironment.call(baked, named('testing')), 'testing');

    // A context carrying an unknown word is the same loud error.
    assert.throws(() => getEnvironment.call({ config: { environment: 'staging' } }, named(undefined)), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => getEnvironment.call({ config: {} }, named(undefined)), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => getEnvironment.call({}, named(undefined)), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('in a browser bundle, where there is no process, the baked config.environment answers', async (t) => {
    const environment = await bundledModule(t, require.resolve('../../src/environment.js'), path.join(__dirname, '..', '..', '..', 'web'));

    assert.strictEqual(environment.getEnvironment.call({ config: { environment: 'production' } }), 'production');
  });

  test('setEnvironment(): the one writer, it validates, sets the variable and returns it', () => {
    const options = named(undefined);

    assert.strictEqual(setEnvironment('development', options), 'development');
    assert.strictEqual(options.env[ENVIRONMENT_VAR], 'development');
    assert.strictEqual(getEnvironment(options), 'development');

    assert.strictEqual(setEnvironment('production', options), 'production');
    assert.strictEqual(getEnvironment(options), 'production');

    // A fourth word never reaches the variable.
    assert.throws(() => setEnvironment('staging', options), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => setEnvironment(undefined, options), { message: /OMEGA_ENVIRONMENT/ });
    assert.strictEqual(options.env[ENVIRONMENT_VAR], 'production', 'the refused value never landed');

    assert.strictEqual(process.env[ENVIRONMENT_VAR], 'testing', 'the process keeps its own');
  });

  // The rule the desktop and extension BUILD lanes name at load, which each of
  // them carried as its own copy of the same expression.
  test('buildLaneEnvironment(): build mode wins, else the inherited word, else development', () => {
    // 1. The build-mode flag is the lane saying it produces a PRODUCTION
    // artifact, and it beats anything inherited: a production build spawned
    // from a test run still bakes production.
    assert.strictEqual(buildLaneEnvironment(true, named(undefined)), 'production');
    assert.strictEqual(buildLaneEnvironment(true, named('testing')), 'production', 'the flag wins over an inherited word');

    // 2. Otherwise a lane that already named one keeps it (the test runners
    // spawn their children with `testing`).
    assert.strictEqual(buildLaneEnvironment(false, named('testing')), 'testing');

    // 3. And a bare dev boot is development, never a guessed production.
    assert.strictEqual(buildLaneEnvironment(false, named(undefined)), 'development');
  });

  test('no mixin: every framework calls the functions directly, so nothing attaches them to a class', () => {
    assert.strictEqual(require('../../src/environment.js').attachTo, undefined);
    assert.strictEqual(require('../../src/index.js').attachEnvironment, undefined);
  });

  // Last in the file: it changes the process's own value, and no case after it reads that name.
  test('setEnvironment() with no env writes the process\'s own variable', () => {
    assert.strictEqual(setEnvironment('development'), 'development');
    assert.strictEqual(process.env[ENVIRONMENT_VAR], 'development');
  });
});
