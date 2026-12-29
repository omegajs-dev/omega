/**
 * The file a caller of POST /admin/cron/run or POST /admin/hooks/run names, found through
 * the one cascade lookup, or the error both routes answer.
 */
const path = require('path');
const { levelFile } = require('@omega.js/config');

/**
 * Find the file a caller names, with or without its `.js`.
 *
 * @param {string} kind - What the 404 calls it, such as `Hook`
 * @param {string} name - The id or path as sent
 * @param {object} options - levelFile's roots, plus `folders`
 * @param {string[]} [options.folders] - Folders each level also holds it under, after its root
 * @returns {{ found: { path: string, level: string } }|{ error: { message: string, code: number } }}
 */
module.exports = function findNamedFile(kind, name, { folders = [], ...roots }) {
  const file = `${name.replace(/\.js$/, '')}.js`;

  try {
    const found = levelFile([file, ...folders.map((folder) => path.join(folder, file))], roots);

    return found ? { found } : { error: { message: `${kind} not found: ${name}`, code: 404 } };
  } catch (e) {
    // A path that climbs or is absolute is the caller's own mistake
    if (e.code !== 'LEVEL_PATH') {
      throw e;
    }

    return { error: { message: e.message, code: 400 } };
  }
};
