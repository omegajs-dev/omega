/**
 * Ensure a linked brand that uses workkit can run its checks on GitHub: the pre-push hook that sends
 * the packed omega of a push, and the settings line that installs it there. Both are taken away
 * from a brand that needs them no more (lib/push-checks.js).
 */
const { printHookStep } = require('../../../lib/git-hook.js');
const { ensurePushChecks, pushChecksLines, SETTINGS_FILE } = require('../../../lib/push-checks.js');

module.exports = async ({ brandRoot, options = {} }) => {
  const { dryRun = false, env } = options;
  const result = ensurePushChecks(brandRoot, { dryRun, env });
  const lines = pushChecksLines(brandRoot, result, { dryRun, env });
  printHookStep(lines, { dryRun, fine: result.entry === 'present' ? 'The push checks install the packed omega' : 'The push checks need no packed omega' });

  const output = lines.changes.length > 0 ? { output: { pushChecks: dryRun ? 'planned' : result } } : null;
  return result.entry === 'invalid' ? { status: 'warned', reason: `${SETTINGS_FILE} does not read as workkit's settings`, ...output } : output;
};
