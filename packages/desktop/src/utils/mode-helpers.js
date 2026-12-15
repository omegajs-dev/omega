// Runtime mode helpers for the process `Omega` classes and the build-time module. The
// environment half is @omega.js/config's `environment.js`, re-exported; only getVersion() is
// desktop's own. The contract: docs/desktop/environment-detection.md.
//
// isProduction() is a real positive check, never `!isDevelopment()`: `testing` is neither, so
// gate "anything non-production" with `!isProduction()`. This file rides the renderer bundle
// too, so it must never need a Node built-in at load.
const environment = require('@omega.js/config/environment');

// The app's version: `electron.app.getVersion()` in main, else `<cwd>/package.json`, else
// null. A renderer has no `electron.app`, so in a packaged app this finds nothing there: it
// reads the version baked into OMEGA_BUILD_JSON, or asks main over IPC.
function getVersion() {
  if (typeof require !== 'undefined') {
    try {
      const { app } = require('electron');
      if (app && typeof app.getVersion === 'function') return app.getVersion();
    } catch (_) {}
  }
  // Build-time scripts / non-Electron contexts: read project package.json.
  try {
    const path = require('path');
    const pkg = require(path.join(process.cwd(), 'package.json'));
    return pkg.version || null;
  } catch (_) {
    // Only legitimate failure: no package.json at cwd. Tolerate so build-time
    // tooling running outside a project root still loads cleanly.
    return null;
  }
}

module.exports = {
  isDevelopment: environment.isDevelopment,
  isProduction: environment.isProduction,
  isTesting: environment.isTesting,
  getEnvironment: environment.getEnvironment,
  getVersion,
};
