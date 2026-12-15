// Runtime mode helpers: plain functions the context `Omega` classes (src/omega.js,
// src/page-context.js) and the build-time module (src/build.js) call.
//
// The environment half is only re-exported: @omega.js/config's `environment.js`
// is the ONE module every OMEGA target answers from. An extension context has no
// process.env, so it answers what its artifact WAS BUILT AS, wherever it is
// loaded from. Testing is its own word: gate "anything non-production" with
// `!isProduction()`. See docs/extension/environment-detection.md.
const { getEnvironment, isDevelopment, isProduction, isTesting } = require('@omega.js/config/environment');

// `getVersion()` returns the extension's version string.
//   1. `chrome.runtime.getManifest().version` when running inside an extension context.
//   2. `<cwd>/package.json#version` for build-time scripts.
//   3. null when neither resolves.
function getVersion() {
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
    try {
      return chrome.runtime.getManifest().version || null;
    } catch (_) { /* fall through */ }
  }
  try {
    const path = require('path');
    const pkg = require(path.join(process.cwd(), 'package.json'));
    return pkg.version || null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  getVersion,
};
