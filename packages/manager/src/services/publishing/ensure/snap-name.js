/**
 * The Snap Store name `brand.id` (snapName), registered for a brand that ships
 * the snap: the build pins it and the site links it, so the store must hold it
 * before the first upload. The names the account holds are read first, so a
 * second run registers nothing. snapcraft logs in with the env's
 * SNAPCRAFT_STORE_CREDENTIALS, and with none the step waits for it.
 *
 * No snapcraft, or a login it rejects, gets the login page behind an Enter
 * prompt and the manual step, and the step WARNS until it is done. Every call
 * goes through `options.execFn` (execFileSync by default) and every prompt
 * through `options.prompt` (over devkit/prompt), so a test stands in for both.
 */
const { execFileSync } = require('node:child_process');
const chalk = require('chalk').default;
const { FORMATS, snapName } = require('@omega.js/config');
const { formatShips } = require('@omega.js/config/env-when');
const { SNAPCRAFT, missingTool, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { PUBLISHING_WALK } = require('@omega.js/devkit/ship-plan');

const { change } = require('../../../lib/change.js');

// The snap's row: the store's label and the page a human logs in on
const SNAP = FORMATS.desktop.linux.snap;

// What `snapcraft names` prints, in any format, for an account with no names
const NO_NAMES = 'No registered snaps';

/**
 * Run `snapcraft` on the injected runner.
 *
 * @param {Function} execFn - The runner: `(file, args, options) => stdout`
 * @param {string[]} args - Arguments after `snapcraft`
 * @param {object} options - `env`, the environment snapcraft runs in and is found on
 * @returns {string} stdout
 */
function snapcraft(execFn, args, { env }) {
  return String(execFn('snapcraft', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }));
}

/**
 * The names the logged-in account holds, off `snapcraft names --format json`
 * (`{ snaps: [{ name, since, visibility, notes }] }`). An account that holds
 * none gets snapcraft's plain sentence instead of JSON; anything else that is
 * not JSON throws.
 *
 * @param {Function} execFn - The runner
 * @param {object} options - `env`, see snapcraft()
 * @returns {string[]}
 */
function heldNames(execFn, { env }) {
  const out = snapcraft(execFn, ['names', '--format', 'json'], { env }).trim();
  if (out === NO_NAMES) return [];

  return JSON.parse(out).snaps.map((snap) => snap.name);
}

/**
 * The warned return a missing tool or login earns: the login page behind an
 * Enter prompt (a dry run only prints it), then the manual step.
 *
 * @param {object} options - The run options (`dryRun`, `env`)
 * @param {object} prompt - devkit/prompt, with the run's stand-ins over it
 * @param {string} name - The snap name
 * @param {string} problem - What is missing, one sentence
 * @returns {Promise<object>} A `{ status: 'warned' }` handler return
 */
async function manualStep(options, prompt, name, problem) {
  if (!options.dryRun) {
    await prompt.pressEnterToOpen(SNAP.console, `the ${SNAP.label} login`, { env: options.env });
  }

  const step = `${problem} Log in at ${SNAP.console} (\`snapcraft export-login -\` mints SNAPCRAFT_STORE_CREDENTIALS), `
    + `then run \`snapcraft register ${name}\` or re-run \`${PUBLISHING_WALK}\`.`;
  console.log(`      ${chalk.yellow('⚠')} ${step}`);

  return { status: 'warned', reason: step, output: { snapName: { name, registered: false } } };
}

module.exports = async (context) => {
  const options = context.options || {};
  const { env = process.env } = options;
  const execFn = options.execFn || execFileSync;
  const prompt = { ...require('@omega.js/devkit/prompt'), ...options.prompt };

  const snapTargets = context.shipping
    .filter((target) => target.type === 'desktop' && formatShips(context.brandConfig.targets[target.name], 'linux', 'snap'));

  if (snapTargets.length === 0) {
    console.log(`      ${chalk.dim('⊘ no target ships the snap')}`);
    return null;
  }

  const name = snapName(context.brandConfig);

  // The `keys` step has said it is missing. A login of this machine's own may be another
  // account's, so no name is registered with it
  if (!env.SNAPCRAFT_STORE_CREDENTIALS) {
    console.log(`      ${chalk.dim(`⊘ the snap name ${name} waits for SNAPCRAFT_STORE_CREDENTIALS`)}`);
    return null;
  }

  // snapcraft is this step's tool alone: no target needs it to run
  const missing = missingTool(SNAPCRAFT, snapTargets[0], { execFn, env });
  if (missing) {
    return manualStep(options, prompt, name, `${machineToolLine(missing)}.`);
  }

  try {
    snapcraft(execFn, ['whoami'], { env });
  } catch {
    return manualStep(options, prompt, name, `snapcraft is not logged in to the ${SNAP.label}.`);
  }

  if (heldNames(execFn, { env }).includes(name)) {
    console.log(`      ${chalk.green('✓')} Snap name ${chalk.cyan(name)} ${chalk.dim('(held by this account)')}`);
    return { output: { snapName: { name, registered: false } } };
  }

  const made = await change(context, {
    what: `register the snap name ${name} at the ${SNAP.label}`,
    write: () => {
      try {
        snapcraft(execFn, ['register', name, '--yes'], { env });
      } catch (error) {
        // The store's own words are on stderr: the message holds the command alone
        throw new Error(String(error?.stderr || error?.message || '').trim());
      }
    },
  });

  return { output: { snapName: { name, registered: Boolean(made) } } };
};
