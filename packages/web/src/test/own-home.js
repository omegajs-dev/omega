/**
 * The machine home of web's own suites: they run from this package's root and
 * build temp brands, so they and every child they spawn take a scratch one; a
 * brand's suites run from its target and keep the real one. The test door loads
 * this first, before anything that could read a config.
 */
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

fixtureScratchHome(process.cwd(), PACKAGE_ROOT);
