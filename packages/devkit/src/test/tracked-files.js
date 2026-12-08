/**
 * trackedFiles(cwd, pathspecs, options): the files git tracks or would track
 * under <pathspecs>, the one `git ls-files` capture suites share. Through git,
 * so ignored build output and self-referencing node_modules links are never
 * walked.
 */

const { runOk } = require('./run-ok.js');

/**
 * The paths, relative to <cwd>, git lists under <pathspecs>: the files in its
 * index and, unless `untracked` is false, the new ones no ignore rule covers.
 * A listing that fails throws, as `runOk` does.
 * @param {string} cwd - A folder inside the repo the listing reads
 * @param {string[]} pathspecs - git pathspecs, `:(glob)` magic included
 * @param {{ untracked?: boolean }} [options]
 * @returns {string[]}
 */
function trackedFiles(cwd, pathspecs, { untracked = true } = {}) {
  const which = untracked ? ['--cached', '--others', '--exclude-standard'] : [];
  return runOk('git', ['ls-files', '-z', ...which, '--', ...pathspecs], { cwd }).split('\0').filter(Boolean);
}

module.exports = { trackedFiles };
