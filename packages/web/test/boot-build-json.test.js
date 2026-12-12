/**
 * The boot runtime initializes the web runtime instance from the page's ONE
 * build snapshot ([#894](https://github.com/Omega-JS-Stack/omega/issues/894)).
 *
 * `runtime/boot.js` used to read `window.Configuration`, the legacy UJM name
 * web alone carried. It reads `window.OMEGA_BUILD_JSON.config` now, the same
 * name and the same `.config` a desktop renderer and every extension context
 * read, and the page bakes it in `core/_includes/core/foot.html` (pinned by
 * config-rekey.test.js).
 *
 * Same convention as the wakeup-ping suite: the REAL module through esbuild
 * behind its bundler aliases, with the instance stubbed at its boundary.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const path = require('node:path');
const { WEB } = require('./lib/web-target.js');

const RUNTIME = path.join(WEB, 'runtime', 'boot.js');

// The instance is the stub every assertion reads, and the icon transport is a
// fetcher with nothing to say here.
const STUBS = {
  './omega.js': 'export default globalThis.__omegaInstance;',
  // The dev palette is a development-only dynamic import; a run with no bake
  // reads as development, so it is answered rather than left to fail loudly.
  '__main_assets__/js/libs/dev.js': 'export default () => {};',
  './icons.js': 'export const createIconResolver = () => () => null;',
};

/**
 * Boot the real runtime against a page that baked `buildJson`.
 * @param {object|undefined} buildJson - what the page assigned to the global
 * @returns {Promise<object>} the calls the instance stub recorded
 */
async function boot(buildJson) {
  const initialized = [];

  globalThis.window = {
    ...(buildJson === undefined ? {} : { OMEGA_BUILD_JSON: buildJson }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.document = {
    documentElement: { dataset: { pagePath: '/pricing' } },
    addEventListener: () => {},
    querySelectorAll: () => [],
  };
  globalThis.__omegaInstance = {
    initialize: async (configuration) => { initialized.push(configuration); },
    isDevelopment: () => false,
    icons: { start: () => {} },
  };

  const runtime = await loadModule(RUNTIME, {}, { stubs: STUBS });
  await runtime.bootMain(() => {});

  return { initialized };
}

describe('boot-build-json', () => {
  test('#894: bootMain hands the web runtime the page\'s OMEGA_BUILD_JSON.config', async () => {
    const config = {
      runtime: 'web',
      environment: 'production',
      brand: { id: 'boot', name: 'Boot' },
      client: { consent: { enabled: true } },
    };
    const { initialized } = await boot({ config, package: { name: 'boot', version: '1.0.0' }, mode: { environment: 'production' } });

    assert.strictEqual(initialized.length, 1, 'the instance is initialized exactly once');
    // The `config` blob and nothing around it: the wrapper's own facts (package,
    // mode, license, builtAt) are never part of the client contract.
    assert.deepStrictEqual(initialized[0], config);
  });

  test('#894: a page with no bake initializes with undefined, never a crash', async () => {
    // A minimal fixture page (no foot include) still boots: the client fills its
    // own defaults, and a TypeError here would take every page module with it.
    const { initialized } = await boot(undefined);

    assert.deepStrictEqual(initialized, [undefined]);
  });
});
