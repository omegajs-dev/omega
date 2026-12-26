/**
 * Ensure a linked brand that uses workkit can run its checks on GitHub: the pre-push hook that sends
 * the packed omega of a push, and the settings line that installs it there. Both are taken away
 * from a brand that needs them no more (lib/push-checks.js).
 */
const chalk = require('chalk').default;

const { ensurePushChecks, pushChecksLines, SETTINGS_FILE } = require('../../../lib/push-checks.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

module.exports = async ({ brandRoot, options = {} }) => {
  const { dryRun = false, env } = options;
  const result = ensurePushChecks(brandRoot, { dryRun, env });
  const { changes, left } = pushChecksLines(brandRoot, result, { dryRun, env });

  for (const line of changes) {
    if (dryRun) dryRunPlan(line);
    else console.log(`      ${chalk.green('✓')} ${line}`);
  }
  for (const line of left) {
    console.log(`      ${chalk.yellow('⚠')} ${line}`);
  }
  if (changes.length + left.length === 0) {
    console.log(`      ${chalk.green('✓')} ${result.entry === 'present' ? 'The push checks install the packed omega' : 'The push checks need no packed omega'}`);
  }

  const output = changes.length > 0 ? { output: { pushChecks: dryRun ? 'planned' : result } } : null;
  return result.entry === 'invalid' ? { status: 'warned', reason: `${SETTINGS_FILE} does not read as workkit's settings`, ...output } : output;
};
