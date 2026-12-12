/**
 * The opt-in test lanes THIS framework serves.
 *
 * A lane is a gate module at `src/cli/commands/test-lanes/<name>.js` and a
 * suite directory `test/<name>/` the runner keeps unreachable until that gate
 * opens it. The NAME binding them has one home, this package.json's
 * `omega.testLanes`, which the brand-root `--lane=` fan-out reads too.
 *
 * The manifest is package-root.js's `PACKAGE_JSON`; devkit's `declaredLanes`
 * reads its lanes, the one reader every caller shares.
 */
const { declaredLanes: manifestLanes } = require('@omega.js/devkit/test/declared-lanes');
const { PACKAGE_JSON } = require('./package-root.js');

// The env var an opened lane names itself in for the runner and every suite: a
// lane suite runs its cases only under its own name, and the connect trap stands down.
const LANE_ENV = 'OMEGA_TEST_LANE';

/**
 * Every lane this framework declares.
 *
 * @returns {string[]} The declared lane names (empty when none are declared)
 */
function declaredLanes() {
  return manifestLanes(PACKAGE_JSON);
}

/**
 * The lane's own name, proved against the declaration.
 *
 * A gate module names itself with this, so a module whose file name drifted
 * from the manifest fails LOUDLY at load instead of gating a lane nothing can
 * reach.
 *
 * @param {string} name - The lane name (a gate module passes its own basename)
 * @returns {string} The same name
 * @throws {Error} When the manifest does not declare it
 */
function assertDeclaredLane(name) {
  const lanes = declaredLanes();
  if (!lanes.includes(name)) {
    throw new Error(
      `test lane "${name}" is not declared in ${PACKAGE_JSON.name}'s package.json (omega.testLanes: ${JSON.stringify(lanes)}): `
      + 'declare it there, or rename the lane module to a declared name.',
    );
  }

  return name;
}

module.exports = { declaredLanes, assertDeclaredLane, LANE_ENV };
