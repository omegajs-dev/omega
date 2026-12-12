/**
 * The environment surface (#717), answered by the ONE module since
 * [#817](https://github.com/Omega-JS-Stack/omega/issues/817):
 * `getEnvironment()` + `isDevelopment()` / `isProduction()` / `isTesting()`,
 * re-exported from the package and called directly, never mixed into a class.
 *
 * Web is a pure Node target, so its input is the one input: the
 * `OMEGA_ENVIRONMENT` variable its verbs set (`omega build` names production,
 * `omega dev` names development). Nothing here sniffs, and nothing defaults.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/web/test');

const helpers = require('../dist/vendor/config/environment.js');
const web = require('../dist/index.js');

const { WEB } = require('./lib/web-target.js');

const CALLS = ['getEnvironment', 'isDevelopment', 'isProduction', 'isTesting'];

/**
 * Resolve the surface with OMEGA_ENVIRONMENT set to exactly `value` (absent
 * when undefined). Restores the real one afterwards.
 * @param {string|undefined} value - the one input
 * @returns {{ environment: string, development: boolean, production: boolean, testing: boolean }}
 */
function lane(value) {
  return withEnv({ OMEGA_ENVIRONMENT: value }, () => ({
    environment: helpers.getEnvironment(),
    development: helpers.isDevelopment(),
    production: helpers.isProduction(),
    testing: helpers.isTesting(),
  }));
}

describe('environment', () => {
  test('getEnvironment(): the three lanes, and exactly one is*() true in each', () => {
    assert.deepStrictEqual(lane('development'), { environment: 'development', development: true, production: false, testing: false });
    assert.deepStrictEqual(lane('production'), { environment: 'production', development: false, production: true, testing: false });
    assert.deepStrictEqual(lane('testing'), { environment: 'testing', development: false, production: false, testing: true });
  });

  test('an unset or unknown input is a loud error naming the variable, never a default', () => {
    assert.throws(() => lane(undefined), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => lane('staging'), { message: /OMEGA_ENVIRONMENT/ });
  });

  test('the four calls are on the package export', () => {
    for (const name of CALLS) {
      assert.strictEqual(typeof web[name], 'function', `@omega.js/web exports ${name}()`);
    }
  });

  // Nothing carries a second copy of the resolution: four framework mode-helpers
  // files holding the same four functions with four different defaults is how a
  // desktop dev boot baked itself as production. Web keeps no copy at all.
  test('web carries no environment copy of its own', () => {
    assert.strictEqual(fs.existsSync(path.join(WEB, 'dist', 'mode-helpers.js')), false, 'dist/mode-helpers.js is gone');
  });
});
