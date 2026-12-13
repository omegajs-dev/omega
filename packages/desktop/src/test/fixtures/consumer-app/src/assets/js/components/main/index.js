// Minimal main-window renderer entry for the boot-layer self-test fixture.
import omega from '@omega.js/desktop/renderer';

omega.initialize();

// The boot inspect reads this renderer's environment, which must be the lane's and
// not the word baked into the bundle, so it needs a handle on the instance.
window.__omegaInstance = omega;

// A vendored core module resolves through the renderer's `__main_assets__`
// alias: an alias that does not resolve fails this fixture's
// build, and the boot inspect reads the export it bound.
window.__omegaCreateShell = require('__main_assets__/js/core/app-shell.js').createShell;
