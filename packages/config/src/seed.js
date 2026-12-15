/**
 * Layer-aware consumer config seeding: the ONE home of WHETHER a framework's setup seeds
 * a config/omega.json5.
 *
 *   - inside a brand monorepo ({brand}/targets/{target}) → no file: a seed would shadow
 *     the brand layer with placeholders, and resurrect a deliberately deleted local file
 *     on every setup.
 *   - standalone consumer → the framework's full template, placeholders and all (there
 *     is no brand layer to inherit from).
 */

const { findBrandRoot } = require('./load.js');

/**
 * Decide which seed a target dir should get. Thin wrapper over findBrandRoot so
 * seeding call sites read as intent.
 *
 * @param {string} targetDir - The consumer target dir (or its functions/ dir)
 * @returns {{ standalone: boolean, brandRoot: string|null }}
 */
function resolveSeedMode(targetDir) {
  const brandRoot = findBrandRoot(targetDir);
  return { standalone: !brandRoot, brandRoot };
}

module.exports = { resolveSeedMode };
