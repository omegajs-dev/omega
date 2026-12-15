// Minimal main-window renderer entry for the boot-layer self-test fixture.
import omega from '@omega.js/desktop/renderer';

omega.initialize();

// The boot inspect reads this renderer's environment, which must be the lane's and
// not the word baked into the bundle, so it needs a handle on the instance.
window.__omegaInstance = omega;

// The client's base class, which the renderer's own extends: boot/renderer-instance.test.js.
window.__omegaClient = require('@omega.js/client').Omega;

// A vendored core module resolves through the renderer's `__main_assets__`
// alias: an alias that does not resolve fails this fixture's
// build, and the boot inspect reads the export it bound.
window.__omegaCreateShell = require('__main_assets__/js/core/app-shell.js').createShell;
