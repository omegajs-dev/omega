/**
 * The machine home, pointed at a temp dir for a PART of a test run.
 *
 * `./temp-home` takes a scratch home for the whole process through `takeScratchHome`.
 * A suite that loads a brand with recording on, inside a run that keeps the real home (a brand
 * target's `omega test --scope=framework`), takes one here for its own length and gives it back
 * when it ends, so its load adds no line to the developer's `brands.json`.
 */
const path = require('node:path');
const { makeTempDir } = require('../temp-dir.js');

/**
 * Point `OMEGA_HOME` at a fresh `omega-test-home-` temp dir.
 *
 * @returns {() => void} Puts the earlier `OMEGA_HOME` back (or unsets it) and removes the dir.
 */
function takeScratchHome() {
  const earlier = process.env.OMEGA_HOME;
  const home = makeTempDir('omega-test-home-');
  process.env.OMEGA_HOME = home.path();

  return function giveBack() {
    if (earlier === undefined) {
      delete process.env.OMEGA_HOME;
    } else {
      process.env.OMEGA_HOME = earlier;
    }
    home.remove();
  };
}

/**
 * A run of a project that is no brand of this machine takes `./temp-home` before
 * its first config load, and every child inherits it. Backend's and desktop's test
 * verbs call it for their bundled fixture, and web's test door for a run from the
 * web package itself. Any other project keeps the real home.
 *
 * @param {string} project - The project the run boots.
 * @param {string} bundled - The project that takes the scratch home (an absolute path).
 * @returns {boolean} Whether the scratch home was taken.
 */
function fixtureScratchHome(project, bundled) {
  if (path.resolve(project) !== bundled) {
    return false;
  }
  require('./temp-home');
  return true;
}

module.exports = { takeScratchHome, fixtureScratchHome };
