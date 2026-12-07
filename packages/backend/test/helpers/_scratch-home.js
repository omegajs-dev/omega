/**
 * The scratch home for a whole suite: a suite that loads a temp brand (or boots
 * the bundled fixture) with recording on, in a run that keeps the real home,
 * runs on its own `OMEGA_HOME` so no line lands in the machine's brand list.
 * `_`-prefixed: the runner skips it in discovery (a helper, not a suite).
 */
const { takeScratchHome } = require('../../dist/vendor/devkit/test/scratch-home.js');

/**
 * Answer the suite with a scratch home taken before its own `setup` and given
 * back after its own `cleanup`, pass or fail.
 * @param {object} suite - The suite definition `defineCases` takes.
 * @returns {object} The same suite, its `setup` and `cleanup` wrapped.
 */
function withScratchHome(suite) {
  let giveBack = null;

  return {
    ...suite,

    async setup(ctx) {
      giveBack = takeScratchHome();
      if (suite.setup) await suite.setup(ctx);
    },

    async cleanup(ctx) {
      try {
        if (suite.cleanup) await suite.cleanup(ctx);
      } finally {
        giveBack();
      }
    },
  };
}

module.exports = { withScratchHome };
