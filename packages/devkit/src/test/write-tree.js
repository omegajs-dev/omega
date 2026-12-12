/**
 * writeTree(files, prefix): a fixture tree in a fresh scratch folder, the one
 * builder a suite writes `{ relativePath: content }` files through.
 * writeLinkedTree(files, prefix, links): the same tree with packages linked into
 * its node_modules, the one scratch target a framework is installed in.
 */

const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp } = require('workkit-core/test');
const { LINK_TYPE } = require('./fixture-links.js');

/**
 * Write each file under a new `mkTmp(prefix)` folder, making its parents.
 * @param {Object<string, string>} files - Relative path to contents
 * @param {string} prefix - The scratch folder's name prefix
 * @returns {string} The folder, realpathed; the kit removes it at exit
 */
function writeTree(files, prefix) {
  const root = mkTmp(prefix);
  for (const [relative, contents] of Object.entries(files)) {
    jetpack.write(path.join(root, relative), contents);
  }
  return root;
}

/**
 * writeTree, then link each package at `node_modules/<name>` of the folder, as an install has it.
 * @param {Object<string, string>} files - Relative path to contents
 * @param {string} prefix - The scratch folder's name prefix
 * @param {Object<string, string>} links - Package name to the folder it links to
 * @returns {string} The folder, realpathed; the kit removes it at exit
 */
function writeLinkedTree(files, prefix, links) {
  const root = writeTree(files, prefix);
  for (const [name, target] of Object.entries(links)) {
    const linkPath = path.join(root, 'node_modules', name);
    jetpack.dir(path.dirname(linkPath));
    fs.symlinkSync(target, linkPath, LINK_TYPE);
  }
  return root;
}

module.exports = { writeTree, writeLinkedTree };
