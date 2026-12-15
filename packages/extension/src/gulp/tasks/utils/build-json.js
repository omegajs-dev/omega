// Read the OMEGA_BUILD_JSON snapshot back OUT of a built artifact.
//
// The snapshot is ONE file, `build.js` at the artifact's root: plain statements
// assigning `self.OMEGA_BUILD_JSON`. A test that inspects a built artifact needs
// the answer a browser gets, so this RUNS the file rather than regexing it.

const fs = require('fs');
const vm = require('vm');

/**
 * The build snapshot an artifact carries.
 * @param {string} file - absolute path of an emitted `build.js`
 * @returns {object} the OMEGA_BUILD_JSON wrapper (`{ config, package, mode, license, builtAt }`)
 * @throws {Error} when the file carries no snapshot: an artifact without one is a broken build, never a default
 */
function readBakedBuildJson(file) {
  const source = fs.readFileSync(file, 'utf8');

  // The file is self-contained, with no imports and no browser APIs, and `self`
  // is the one global it assigns: the same scope a service worker's
  // importScripts gives it and a page's script tag gives it.
  const scope = { self: {} };
  try {
    vm.runInNewContext(source, scope);
  } catch (e) {
    throw new Error(`${file} is not an OMEGA_BUILD_JSON file (it did not run as one: ${e.message})`);
  }

  if (!scope.self.OMEGA_BUILD_JSON) {
    throw new Error(`${file} assigned no OMEGA_BUILD_JSON: the build wrote something else here`);
  }

  return scope.self.OMEGA_BUILD_JSON;
}

module.exports = { readBakedBuildJson };
