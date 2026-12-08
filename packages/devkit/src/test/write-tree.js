/**
 * writeTree(files, prefix): a fixture tree in a fresh scratch folder, the one
 * builder a suite writes `{ relativePath: content }` files through.
 */

const fs = require('node:fs');
const path = require('node:path');
const { mkTmp } = require('workkit-core/test');

/**
 * Write each file under a new `mkTmp(prefix)` folder, making its parents.
 * @param {Object<string, string>} files - Relative path to contents
 * @param {string} prefix - The scratch folder's name prefix
 * @returns {string} The folder, realpathed; the kit removes it at exit
 */
function writeTree(files, prefix) {
  const root = mkTmp(prefix);
  for (const [relative, contents] of Object.entries(files)) {
    const abs = path.join(root, relative);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  }
  return root;
}

module.exports = { writeTree };
