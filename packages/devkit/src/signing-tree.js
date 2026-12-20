/**
 * The signing tree: the ONE resolution of where each Apple signing file is read
 * from and written to. Every file is looked up on its own through the cascade
 * (@omega.js/config's levelFile), the brand's own over its company's, and nothing
 * checks that the files found belong together. A new file goes to the company
 * tree when the brand has one, so its sibling brands share it.
 */
const { join } = require('node:path');
const { levelFile, resolveCompanyRoot } = require('@omega.js/config');

const APPLE_REL = join('.omega', 'certificates', 'apple');

/**
 * The signing tree a root holds: the ONE home of that path.
 *
 * @param {string} root - Company tree root or brand root.
 * @returns {string} Absolute path to .omega/certificates/apple/.
 */
function certsSourceDir(root) {
  return join(root, APPLE_REL);
}

/**
 * Resolve a brand's signing tree, its company found once for every file.
 * @param {object} input
 * @param {string} input.brandRoot - The brand root.
 * @param {string|null} [input.companyRoot] - The company TREE (default: resolved from the brand root).
 * @param {object} [input.env] - The env object that names the machine home (default: process.env).
 * @returns {{ dirs: string[], find: Function, path: Function }} `dirs` the tree folders, brand
 *   first, for a message only; `find(rel)` levelFile's `{ path, level }` or null; `path(rel)`
 *   where that file is written: the place it is held, else the shared tree.
 */
function signingTree({ brandRoot, env, companyRoot = resolveCompanyRoot(brandRoot, { env }) }) {
  const find = (rel) => levelFile(join(APPLE_REL, rel), { brandRoot, companyRoot });

  return {
    dirs: [brandRoot, companyRoot].filter(Boolean).map(certsSourceDir),
    find,
    path: (rel) => find(rel)?.path || join(certsSourceDir(companyRoot || brandRoot), rel),
  };
}

module.exports = { signingTree, certsSourceDir, APPLE_REL };
