// Public test API: what a brand's web suites require. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `require`,
// `loadModule` and `smokeCases`; a suite checks with node:assert/strict:
// const { describe, test, loadModule } = require('@omega.js/web/test');
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

// Web's own suites run from this package's root and build temp brands, so they and
// every child they spawn take a machine home of their own; a brand's suites run
// from its target and keep the real one.
fixtureScratchHome(process.cwd(), PACKAGE_ROOT);

module.exports = {
  ...require('@omega.js/devkit/test'),
  // The framework's own module context: a brand cannot resolve its dependencies
  require(name) {
    return require(name);
  },
  loadModule: require('./load-module.js').loadModule,
  smokeCases: require('./smoke.js').smokeCases,
};
