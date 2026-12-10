/**
 * The opt-in test lanes THIS framework serves.
 *
 * A lane is a gate module at `src/cli/commands/test-lanes/<name>.js` and a
 * suite directory `test/<name>/` the runner keeps unreachable until that gate
 * opens it. The NAME binding them has one home, this package.json's
 * `omega.testLanes`, which the brand-root `--lane=` fan-out reads too.
 *
 * The manifest sits two levels up in both layouts (`src/utils/`, `dist/utils/`);
 * devkit's `declaredLanes` reads it, the one reader every caller shares.
 */
const fs = require('fs');
const path = require('path');
const { declaredLanes: manifestLanes } = require('@omega.js/devkit/test/declared-lanes');

const MANIFEST = path.resolve(__dirname, '..', '..', 'package.json');

// The env var an opened lane names itself in for the runner and every suite: a
// lane suite runs its cases only under its own name, and the connect trap stands down.
const LANE_ENV = 'OMEGA_TEST_LANE';

let cached = null;

/**
 * Every lane this framework declares.
 *
 * @returns {string[]} The declared lane names (empty when none are declared)
 */
function declaredLanes() {
  if (cached) return cached;

  cached = manifestLanes(JSON.parse(fs.readFileSync(MANIFEST, 'utf8')));

  return cached;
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
      `test lane "${name}" is not declared in ${MANIFEST} (omega.testLanes: ${JSON.stringify(lanes)}) — `
      + 'declare it there, or rename the lane module to a declared name.',
    );
  }

  return name;
}

module.exports = { declaredLanes, assertDeclaredLane, MANIFEST, LANE_ENV };
