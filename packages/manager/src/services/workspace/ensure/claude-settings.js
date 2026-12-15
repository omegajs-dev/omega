/**
 * Ensure the brand's Claude settings turn the omega plugin on: the committed
 * `.claude/settings.json` carries `omega@omega` on, the private
 * `.claude/settings.local.json` no omega key. Then, outside the boot lane, the
 * machine: one line when the plugin is not installed, and the two update
 * commands when it is older than this OMEGA.
 */
const chalk = require('chalk').default;

const { ensureClaudeSettings, invalidWarning, SETTINGS_FILE, LOCAL_SETTINGS_FILE, PLUGIN_ID } = require('../../../lib/claude-settings.js');
const { installHint, machinePluginState, ensureMachinePlugin } = require('../../../lib/claude-machine.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

const FAMILY_VERSION = require('../../../../package.json').version;

const COMMITTED_LABELS = {
  present: `${SETTINGS_FILE} enables the omega plugin (${PLUGIN_ID})`,
  created: `Created ${SETTINGS_FILE}: the omega plugin loads in every session here`,
  healed: `Healed ${SETTINGS_FILE}: the omega plugin on, no marketplace declared (your other settings kept)`,
};
const LOCAL_LABELS = {
  removed: `Took the omega keys out of ${LOCAL_SETTINGS_FILE}`,
};
const PLANS = {
  created: `create ${SETTINGS_FILE} to enable the omega plugin (${PLUGIN_ID})`,
  healed: `heal ${SETTINGS_FILE} to enable the omega plugin (${PLUGIN_ID})`,
  removed: `take the omega keys out of ${LOCAL_SETTINGS_FILE}`,
};

/**
 * The plugin on this machine: a hint while it is not installed, an
 * update while it is behind. The machine is read once, and that state is
 * what the update acts on. A failing `claude` is the machine's, never the
 * brand's, so it warns and the walk goes on.
 *
 * @param {{ execFn?: Function, env?: object }} host - The runner (execFileSync by default) and the run's env
 */
function ensureMachine({ execFn, env }) {
  try {
    const state = machinePluginState({ execFn, env });
    if (!state.claude) {
      return null;
    }
    if (!state.version) {
      console.log(`      ${chalk.yellow('⚠')} ${installHint(state)}`);
      return 'not-installed';
    }
    const { actions } = ensureMachinePlugin({ execFn, env, familyVersion: FAMILY_VERSION, machine: state });
    if (actions.length > 0) {
      console.log(`      ${chalk.green('✓')} Claude plugin on this machine: ${actions.join(', ')} (${PLUGIN_ID}, OMEGA ${FAMILY_VERSION})`);
    }
    return actions.length > 0 ? actions.join(',') : null;
  } catch (error) {
    console.log(`      ${chalk.yellow('⚠')} Could not check the Claude plugin on this machine: ${error.message.split('\n')[0]}`);
    return 'failed';
  }
}

// Tests inject `execFn` so the real machine is never touched.
module.exports = async ({ brandRoot, options = {}, execFn }) => {
  const result = ensureClaudeSettings(brandRoot, { dryRun: options.dryRun });

  const invalid = [
    result.committed === 'invalid' && SETTINGS_FILE,
    result.local === 'invalid' && LOCAL_SETTINGS_FILE,
  ].filter(Boolean);
  for (const file of invalid) {
    console.log(`      ${chalk.yellow('⚠')} ${invalidWarning(file)}`);
  }

  if (options.dryRun) {
    const plans = [PLANS[result.committed], PLANS[result.local]].filter(Boolean);
    plans.forEach((plan) => dryRunPlan(plan));
    if (invalid.length > 0) {
      return { status: 'warned', reason: `${invalid.join(', ')} not valid JSON`, output: { claudeSettings: result } };
    }
    return plans.length > 0 ? { output: { claudeSettings: 'planned' } } : null;
  }

  for (const label of [COMMITTED_LABELS[result.committed], LOCAL_LABELS[result.local]].filter(Boolean)) {
    console.log(`      ${chalk.green('✓')} ${label}`);
  }

  // The boot lane runs on every `npm start`: it writes the files and spawns no `claude`
  const machine = options.lane === 'boot' ? null : ensureMachine({ execFn, env: options.env });
  const changed = result.committed !== 'present' || result.local !== 'absent' || machine !== null;
  const output = changed ? { output: { claudeSettings: { ...result, ...(machine ? { machine } : {}) } } } : null;
  if (invalid.length > 0) {
    return { status: 'warned', reason: `${invalid.join(', ')} not valid JSON`, ...output };
  }
  return output;
};
