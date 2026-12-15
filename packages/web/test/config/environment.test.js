/**
 * The environment surface, answered by the ONE module:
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
const { describe, test, mkTmp, applyEnv, ownEnv, changedEnvNames } = require('@omega.js/web/test');

const helpers = require('../../dist/vendor/config/environment.js');
const web = require('../../dist/index.js');
const { buildSite } = require('../../dist/build.js');

const { BARE, readBuildJsFile } = require('../lib/build.js');
const { WEB, CLIENT_ENTRY } = require('../lib/web-target.js');

// This process names one no build below is handed, so a read that misses its env shows.
applyEnv({ OMEGA_ENVIRONMENT: 'testing' });

const CALLS = ['getEnvironment', 'isDevelopment', 'isProduction', 'isTesting'];

/**
 * Resolve the surface on an env where OMEGA_ENVIRONMENT is exactly `value`
 * (absent when undefined).
 * @param {string|undefined} value - the one input
 * @returns {{ environment: string, development: boolean, production: boolean, testing: boolean }}
 */
function lane(value) {
  const options = { env: ownEnv({ OMEGA_ENVIRONMENT: value }) };
  return {
    environment: helpers.getEnvironment(options),
    development: helpers.isDevelopment(options),
    production: helpers.isProduction(options),
    testing: helpers.isTesting(options),
  };
}

/**
 * Build the bare site for real and read back what each artifact says of its environment.
 * @param {object} [options] - the `env` option of the build, when it gets one
 * @returns {Promise<{ page: string, meta: string, samples: boolean }>} /build.js (which
 *   every page loads), /build.json, and whether the sample posts shipped
 */
async function artifactsOf(options) {
  const outDir = path.join(mkTmp('omega-environment-'), 'dist');
  await buildSite({
    ...options,
    consumerDir: BARE,
    siteData: JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8')),
    outDir,
    clientEntry: CLIENT_ENTRY,
    skipPurge: true,
  });
  return {
    page: readBuildJsFile(path.join(outDir, 'build.js')).config.environment,
    meta: JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8')).environment,
    samples: fs.existsSync(path.join(outDir, 'blog', 'welcome-to-the-blog.html')),
  };
}

const PRODUCTION = { page: 'production', meta: 'production', samples: false };
const DEVELOPMENT = { page: 'development', meta: 'development', samples: true };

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

  test('builds of one process each carry the environment of their own env, whichever ran first, and leave the process env alone', async () => {
    const before = { ...process.env };
    const build = (environment) => artifactsOf({ env: ownEnv({ OMEGA_ENVIRONMENT: environment }) });

    assert.deepStrictEqual(await build('production'), PRODUCTION);
    assert.deepStrictEqual(await build('development'), DEVELOPMENT, 'after a production build');
    assert.deepStrictEqual(await build('production'), PRODUCTION, 'after a development build');
    // Eleventy writes its own ELEVENTY_* names into the process on every run; the rest is ours.
    assert.deepStrictEqual(changedEnvNames(before).filter((name) => !name.startsWith('ELEVENTY_')), []);
  });

  test('a build with no env carries the environment the process names', async () => {
    assert.deepStrictEqual(await artifactsOf(), { page: 'testing', meta: 'testing', samples: true });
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
