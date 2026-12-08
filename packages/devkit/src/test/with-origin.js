/**
 * withOrigin(dir, url): a real work tree whose `origin` is `url`, for a case
 * that reads a checkout's remote the way a deploy or a heal does.
 */

const { runOk } = require('./run-ok.js');

/**
 * `git init -q` in `dir`, then add `url` as its `origin`; a failed git run throws.
 * @param {string} dir - The folder to make a work tree
 * @param {string} url - The full remote URL, `https://...` or `git@...`
 * @returns {string} `dir`
 */
function withOrigin(dir, url) {
  runOk('git', ['-C', dir, 'init', '-q']);
  runOk('git', ['-C', dir, 'remote', 'add', 'origin', url]);
  return dir;
}

module.exports = { withOrigin };
