/**
 * The folder a local run keeps a website's files in: a post made or changed on this
 * computer, its pictures, and what the file route wrote. The backend writes it and
 * `omega dev` shows it. Git ignores it, and no production build looks there.
 */

const path = require('node:path');

/**
 * @param {string} targetDir - The website target's folder.
 * @returns {string} `<targetDir>/.omega/local-content`. A file lies in it at its path from the website's folder.
 */
function localContentDir(targetDir) {
  return path.join(targetDir, '.omega', 'local-content');
}

module.exports = { localContentDir };
