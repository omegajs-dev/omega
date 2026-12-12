/**
 * linkedBrand(prefix): a locally linked brand, the world devkit's docs-sync
 * prelude keeps current. A scratch monorepo (the map, `docs/shared/config.md`,
 * a manager package, and the REAL devkit linked in so its docs lane runs) and a
 * brand whose `node_modules/@omega.js/manager` links to that manager.
 */

const fs = require('node:fs');
const path = require('node:path');
const { writeTree, writeLinkedTree } = require('./write-tree.js');
const { LINK_TYPE } = require('./fixture-links.js');
const { MAP_FILE } = require('../../tools/vendor-docs.js');

// This devkit's own root, two up from src/test.
const DEVKIT = path.join(__dirname, '..', '..');

/**
 * Write the scratch monorepo, then the brand linked to its manager.
 * @param {string} prefix - The scratch folders' name prefix
 * @returns {{monorepo: string, manager: string, brand: string}} The monorepo, its manager package and the brand; the kit removes them at exit
 */
function linkedBrand(prefix) {
  const monorepo = writeTree({
    'package.json': JSON.stringify({ name: 'omega' }),
    'packages/manager/package.json': JSON.stringify({ name: '@omega.js/manager' }),
    [MAP_FILE]: '# the map\n',
    'docs/shared/config.md': '# config\n',
  }, prefix);
  fs.symlinkSync(DEVKIT, path.join(monorepo, 'packages', 'devkit'), LINK_TYPE);

  const manager = path.join(monorepo, 'packages', 'manager');
  const brand = writeLinkedTree({}, prefix, { '@omega.js/manager': manager });
  return { monorepo, manager, brand };
}

module.exports = { linkedBrand };
