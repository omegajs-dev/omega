/**
 * The import specifiers web answers for consumer code, as one esbuild plugin:
 * the asset build and the test door's loadModule both bundle through it, so a
 * page module resolves the same framework files in a build and in a test.
 * `@omega.js/client` is none of them: devkit's bundle() answers it, as every
 * library web declares.
 *
 *   __main_assets__/js/...  → the core layer (framework runtime modules)
 *   __main_assets__/themes/…→ the packaged themes dir (e.g. bootstrap js)
 *   @omega.js/web/runtime   → the web runtime instance (runtime/omega.js)
 */
const path = require('node:path');
const { PATHS } = require('./paths.js');

/**
 * Build the consumer-alias plugin over one set of framework locations.
 * @param {object} options
 * @param {string} options.coreDir - the core layer `__main_assets__/` resolves into
 * @param {string} options.themesDir - the packaged themes dir `__main_assets__/themes/` resolves into
 * @returns {object} the esbuild plugin
 */
function consumerAliasPlugin({ coreDir, themesDir }) {
  return {
    name: 'omega-consumer-aliases',
    setup(build) {
      // Asset aliases: __main_assets__ → core layer / themes dir
      build.onResolve({ filter: /^__main_assets__\// }, (args) => {
        const rest = args.path.slice('__main_assets__/'.length);
        const target = rest.startsWith('themes/')
          ? path.join(themesDir, rest.slice('themes/'.length))
          : path.join(coreDir, rest);
        return { path: target };
      });

      // `@omega.js/web/runtime` is this package's own file, pinned here so it
      // resolves the same in the monorepo and in a published install.
      build.onResolve({ filter: /^@omega\.js\/web\/runtime$/ }, () => ({
        path: path.join(PATHS.runtime, 'omega.js'),
      }));
    },
  };
}

module.exports = { consumerAliasPlugin };
