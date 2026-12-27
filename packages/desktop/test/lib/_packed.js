// Which files of a target go into the packaged app: the `files` list of a written
// electron-builder.yml, by electron-builder's own reading of it.

const path = require('node:path');

/**
 * @param {string[]} files - The list.
 * @returns {function(string): boolean} Handed a path from the target's folder.
 */
function packedBy(files) {
  const { FileMatcher } = require(require.resolve('app-builder-lib/out/fileMatcher', { paths: [path.dirname(require.resolve('electron-builder/package.json'))] }));
  const root = path.resolve('target');
  const isPacked = new FileMatcher(root, root, (text) => text, files).createFilter();
  return (file) => isPacked(path.join(root, file), { isDirectory: () => false });
}

module.exports = { packedBy };
