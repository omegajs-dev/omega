/**
 * The one reader of a framework manifest's `omega.testLanes`, the opt-in test
 * lanes it serves, and the env var an opened one names itself in, with no
 * dependency, so a vendored framework and the manager read them without loading
 * the kit's runner. The reader's callers: backend's `declaredLanes()` and the
 * manager's `--lane` fan-out.
 */

// The env var an opened lane names itself in for the runner and every suite: a
// lane suite runs its cases only under its own name, and the connect trap stands down.
const LANE_ENV = 'OMEGA_TEST_LANE';

/**
 * @param {object} manifest - A parsed framework package.json
 * @returns {string[]} A fresh copy of its declared lanes, empty when none are declared
 * @throws {Error} When `omega.testLanes` is present but not an array of strings
 */
function declaredLanes(manifest) {
  const lanes = manifest.omega === undefined ? undefined : manifest.omega.testLanes;
  if (lanes === undefined) return [];
  if (!Array.isArray(lanes) || !lanes.every((lane) => typeof lane === 'string')) {
    throw new Error(`${manifest.name} omega.testLanes must be an array of lane names, got ${JSON.stringify(lanes)}`);
  }

  return [...lanes];
}

module.exports = { declaredLanes, LANE_ENV };
