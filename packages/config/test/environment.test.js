// Unit tests for src/environment.js, the ONE environment module
// ([#817](https://github.com/Omega-JS-Stack/omega/issues/817)).
//
// The contract under test is the whole point of the issue: ONE input
// (`OMEGA_ENVIRONMENT` on Node, the baked `config.environment` in a browser
// context), no per-surface default, no sniffing, and a missing or unknown
// input is a loud error that NAMES the variable. The three is*() checks derive
// from getEnvironment(), so they can never disagree with it, and exactly one is
// true in every lane.

const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');

const {
  ENV_ENVIRONMENTS,
  ENVIRONMENT_VAR,
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  setEnvironment,
  buildLaneEnvironment,
} = require('../src/environment.js');

// Run a thunk with OMEGA_ENVIRONMENT set to exactly `value` (absent when
// undefined), restoring the real one afterwards. It is the ONLY input on Node,
// so this is the whole raw-signal surface.
function withVar(value, fn) {
  const saved = process.env[ENVIRONMENT_VAR];
  try {
    if (value === undefined) delete process.env[ENVIRONMENT_VAR];
    else process.env[ENVIRONMENT_VAR] = value;
    return fn();
  } finally {
    if (saved === undefined) delete process.env[ENVIRONMENT_VAR];
    else process.env[ENVIRONMENT_VAR] = saved;
  }
}

describe('environment', () => {
  test('the vocabulary is the three names, and the variable is named once', () => {
    expect(ENV_ENVIRONMENTS).toStrictEqual(['development', 'testing', 'production']);
    expect(ENVIRONMENT_VAR).toBe('OMEGA_ENVIRONMENT');
  });

  test('getEnvironment(): each of the three names, and exactly one is*() true in each', () => {
    for (const name of ENV_ENVIRONMENTS) {
      withVar(name, () => {
        expect(getEnvironment()).toBe(name);
        expect(isDevelopment(), `isDevelopment for ${name}`).toBe(name === 'development');
        expect(isTesting(), `isTesting for ${name}`).toBe(name === 'testing');
        expect(isProduction(), `isProduction for ${name}`).toBe(name === 'production');

        const trueCount = [isDevelopment(), isTesting(), isProduction()].filter(Boolean).length;
        expect(trueCount, `exactly one is*() true for ${name}`).toBe(1);
      });
    }
  });

  test('isProduction() is a real positive check, never !isDevelopment()', () => {
    withVar('testing', () => {
      expect(isDevelopment()).toBe(false);
      expect(isProduction()).toBe(false);
      expect(isTesting()).toBe(true);
    });
  });

  test('a missing input is a loud error naming OMEGA_ENVIRONMENT', () => {
    withVar(undefined, () => {
      expect(() => getEnvironment()).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => isDevelopment()).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => isProduction()).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => isTesting()).toThrow(/OMEGA_ENVIRONMENT/);
    });
  });

  test('an unknown name is a loud error naming OMEGA_ENVIRONMENT and the value', () => {
    withVar('staging', () => {
      assert.throws(() => getEnvironment(), (error) => {
        expect(error.message).toMatch(/OMEGA_ENVIRONMENT/);
        expect(error.message).toMatch(/staging/);
        return true;
      });
    });
    withVar('', () => expect(() => getEnvironment()).toThrow(/OMEGA_ENVIRONMENT/));
  });

  test('a browser context reads the baked config.environment, and the variable wins when both exist', () => {
    const baked = { config: { environment: 'production' } };

    withVar(undefined, () => {
      expect(getEnvironment.call(baked)).toBe('production');
      expect(isProduction.call(baked)).toBe(true);
    });

    // Node's own input is the answer wherever it exists: a lane that named one
    // is never overruled by an artifact's record of what it was BUILT as.
    withVar('testing', () => {
      expect(getEnvironment.call(baked)).toBe('testing');
    });

    // A context carrying an unknown word is the same loud error.
    withVar(undefined, () => {
      expect(() => getEnvironment.call({ config: { environment: 'staging' } })).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => getEnvironment.call({ config: {} })).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => getEnvironment.call({})).toThrow(/OMEGA_ENVIRONMENT/);
    });
  });

  test('setEnvironment(): the one writer, it validates, sets the variable and returns it', () => {
    withVar(undefined, () => {
      expect(setEnvironment('development')).toBe('development');
      expect(process.env[ENVIRONMENT_VAR]).toBe('development');
      expect(getEnvironment()).toBe('development');

      expect(setEnvironment('production')).toBe('production');
      expect(getEnvironment()).toBe('production');

      // A fourth word never reaches the variable.
      expect(() => setEnvironment('staging')).toThrow(/OMEGA_ENVIRONMENT/);
      expect(() => setEnvironment(undefined)).toThrow(/OMEGA_ENVIRONMENT/);
      expect(process.env[ENVIRONMENT_VAR], 'the refused value never landed').toBe('production');
    });
  });

  // The rule the desktop and extension BUILD lanes name at load, which each of
  // them carried as its own copy of the same expression.
  test('buildLaneEnvironment(): build mode wins, else the inherited word, else development', () => {
    withVar(undefined, () => {
      // 1. The build-mode flag is the lane saying it produces a PRODUCTION
      // artifact, and it beats anything inherited: a production build spawned
      // from a test run still bakes production.
      expect(buildLaneEnvironment(true)).toBe('production');
    });

    withVar('testing', () => {
      expect(buildLaneEnvironment(true), 'the flag wins over an inherited word').toBe('production');

      // 2. Otherwise a lane that already named one keeps it (the test runners
      // spawn their children with `testing`).
      expect(buildLaneEnvironment(false)).toBe('testing');
    });

    // 3. And a bare dev boot is development, never a guessed production.
    withVar(undefined, () => {
      expect(buildLaneEnvironment(false)).toBe('development');
    });
  });

  test('no mixin: every framework calls the functions directly, so nothing attaches them to a class', () => {
    expect(require('../src/environment.js').attachTo).toBe(undefined);
    expect(require('../src/index.js').attachEnvironment).toBe(undefined);
  });
});
