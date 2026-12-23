/**
 * The signing tree: the ONE resolution of where each Apple signing file is read
 * from and written to, the cascade's levelTree (@omega.js/config) on its own folder.
 * Every file is looked up on its own, so nothing checks that the files found
 * belong together.
 */
const { join } = require('node:path');
const { levelTree } = require('@omega.js/config');

const APPLE_REL = join('.omega', 'certificates', 'apple');

/**
 * Resolve a brand's signing tree, its company found once for every file.
 * @param {object} input
 * @param {string} input.brandRoot - The brand root.
 * @param {string|null} [input.companyRoot] - The company TREE (default: resolved from the brand root).
 * @param {object} [input.env] - The env object that names the machine home (default: process.env).
 * @returns {{ dirs: string[], find: Function, path: Function }} levelTree's answer on this folder.
 */
function signingTree(input) {
  return levelTree(APPLE_REL, input);
}

module.exports = { signingTree, APPLE_REL };
