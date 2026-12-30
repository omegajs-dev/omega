/**
 * Ensure a brand with a repo of its own has omega's pre-commit hook: it makes the photos of a commit
 * light, and stops a commit with a file too large for git (lib/commit-hook.js).
 */
const { ensureCommitHook, commitHookLines } = require('../../../lib/commit-hook.js');
const { printHookStep } = require('../../../lib/git-hook.js');

// What a run says where there is nothing to write, and nothing left to a person
const FINE = {
  present: 'The pre-commit hook makes photos light',
  foreign: 'The brand\'s own pre-commit hook calls omega shrink',
  absent: 'No repo of its own, so no pre-commit hook',
};

module.exports = async ({ brandRoot, options = {} }) => {
  const { dryRun = false, env } = options;
  const state = ensureCommitHook(brandRoot, { dryRun, env });
  const lines = commitHookLines(brandRoot, state, { dryRun, env });
  printHookStep(lines, { dryRun, fine: FINE[state] });

  return lines.changes.length > 0 ? { output: { commitHook: dryRun ? 'planned' : state } } : null;
};
