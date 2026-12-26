/**
 * The boot runtime initializes the web runtime instance from the page's ONE
 * build snapshot.
 *
 * `runtime/boot.js` reads `window.OMEGA_BUILD_JSON.config`, never a name of web's
 * own: the same name and the same `.config` a desktop renderer and every extension
 * context read. The page bakes it in `core/_includes/core/foot.html` (pinned by
 * config/key-paths.test.js). The site's `build.js` says there whether the brand has a backend.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');
const { brandSite } = require('../lib/brand-site.js');
const { readBuildJson } = require('../lib/build.js');
const { WEB } = require('../lib/web-target.js');

const RUNTIME = path.join(WEB, 'runtime', 'boot.js');

/**
 * Boot the real runtime on a page that baked `buildJson`, noting what its
 * instance is initialized with on the way through.
 * @param {object} [buildJson] - what the page assigned to the global
 * @returns {Promise<object>} `handed`, the arguments of each initialize, and how the boot `ended`
 */
async function boot(buildJson) {
  const { load, call } = await casePage({
    url: 'https://brand.test/pricing',
    routes: { '/service-worker.js': { status: 404 }, '/build.json': { status: 404 } },
  });
  await load({ runtime: RUNTIME });

  return call(async ({ runtime, omega }, baked) => {
    if (baked) window.OMEGA_BUILD_JSON = baked;
    const handed = [];
    const initialize = omega.initialize;
    omega.initialize = function (...args) {
      handed.push({ count: args.length, config: args[0] });
      return initialize.apply(this, args);
    };

    const ended = await runtime.bootMain(() => {}).then(() => 'booted', (error) => error.message);
    return { handed, ended };
  }, buildJson ?? null);
}

describe('boot-build-json', () => {
  test('bootMain hands the web runtime the page\'s OMEGA_BUILD_JSON.config', async () => {
    const config = {
      ...PAGE_CONFIG,
      runtime: 'web',
      environment: 'production',
      brand: { id: 'boot', name: 'Boot' },
      client: { consent: { enabled: true } },
    };
    const { handed, ended } = await boot({ config, package: { name: 'boot', version: '1.0.0' }, mode: { environment: 'production' } });

    // The `config` blob and nothing around it: the wrapper's own facts (package,
    // mode, license, builtAt) are never part of the client contract.
    assert.deepStrictEqual(handed, [{ count: 1, config }], 'the instance is initialized exactly once');
    assert.strictEqual(ended, 'booted');
  });

  test('a page with no bake initializes with undefined, and the boot names the fact it lacks', async () => {
    // A page with no foot include is a broken artifact: the read itself survives
    // it, so what stops the boot is the one sentence saying what was not baked.
    const { handed, ended } = await boot();

    assert.deepStrictEqual(handed, [{ count: 1 }], 'the client is handed nothing, and no TypeError got there first');
    assert.match(ended, /baked OMEGA_BUILD_JSON\.config\.environment, which every OMEGA build writes/);
  });

  for (const [named, others, backend] of [
    ['no target of the type `backend`', { app: { type: 'desktop' } }, false],
    ['one, named `api`', { api: { type: 'backend' } }, true],
  ]) {
    test(`the build.js of a brand with ${named} says \`backend: ${backend}\``, async () => {
      const pages = await brandSite({ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' }, ...others } });

      assert.strictEqual(readBuildJson(pages).config.backend, backend);
    });
  }
});
