/**
 * Clean build-output directories: each one is emptied and stays where it is, since
 * one that is removed and made again counts as a write to the folder around it.
 *
 * Relative paths resolve against process.cwd(), same as the framework clean
 * commands that call this.
 */

const jetpack = require('fs-jetpack');

/**
 * Empty each directory; a missing one is created.
 * @param {string[]} dirs - Directories to clean (relative or absolute).
 */
function cleanDirs(dirs) {
  dirs.forEach((dir) => jetpack.dir(dir, { empty: true }));
}

module.exports = { cleanDirs };
