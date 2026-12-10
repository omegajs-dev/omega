/**
 * The one reader of a framework manifest's `omega.testLanes`, the opt-in test
 * lanes it serves, with no dependency, so a vendored framework and the manager
 * read it without loading the kit's runner. Its callers: backend's
 * `declaredLanes()`, web's `omega test`, and the manager's `--lane` fan-out.
 */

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

module.exports = { declaredLanes };
