/**
 * verbEnv(extra, drop), startTestVerb and runTestVerb: a framework's real
 * `omega test` run as a child in a scratch target, leading its own process group,
 * on an env free of the outer run's runner context, CI flag and run mode, with a
 * scratch machine home. askUntilEnded: a second Ctrl+C. runKitFixture: the kit's own runner as such a child, over
 * a suite's fixture folder.
 */

const { stripVTControlCharacters } = require('node:util');
const { start, run, mkTmp } = require('workkit-core/test');
const { kitBin } = require('./run-kit.js');

// What a verb child never inherits: a CI flag, a run mode, and by prefix an outer run's runner context and facts.
const DROPPED_ENV = ['CI', 'GITHUB_ACTIONS', 'ENVIRONMENT', 'OMEGA_ENVIRONMENT', 'TEST_EXTENDED_MODE'];
const DROPPED_PREFIXES = ['NODE_TEST', 'OMEGA_TEST', 'WORKKIT_'];

/**
 * This process's env for a verb child: without DROPPED_ENV, the dropped prefixes
 * and every key `drop` names, on a scratch OMEGA_HOME, plus `extra`.
 * @param {object} [extra] - Vars set over the rest
 * @param {(key: string) => boolean} [drop] - A caller's own keys to drop besides
 * @returns {object}
 */
function verbEnv(extra = {}, drop = () => false) {
  const kept = Object.entries(process.env).filter(([key]) => !DROPPED_ENV.includes(key)
    && !DROPPED_PREFIXES.some((prefix) => key.startsWith(prefix))
    && !drop(key));
  return { ...Object.fromEntries(kept), OMEGA_HOME: mkTmp('omega-verb-home-'), ...extra };
}

/**
 * Start `node <cli> test <args>` in `cwd`, leading its own process group, so a
 * timeout ends the verb and all it started.
 * @param {string} cli - The framework's CLI file
 * @param {string} cwd - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, timeout: number}} options - The child's whole env (verbEnv's by default), and the run's timeout in ms
 * @returns {object} The kit's started child
 */
function startTestVerb(cli, cwd, args, { env = verbEnv(), timeout }) {
  return start(process.execPath, [cli, 'test', ...args], { cwd, env, detached: true, timeout });
}

/**
 * Run `node <cli> test <args>` in `cwd` to its end, its output without colour codes.
 * @param {string} cli - The framework's CLI file
 * @param {string} cwd - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, timeout: number}} options - As startTestVerb takes them
 * @returns {Promise<{status: number|null, pid: number, output: string, timedOut: boolean}>}
 */
async function runTestVerb(cli, cwd, args, options) {
  const verb = startTestVerb(cli, cwd, args, options);
  const { status, timedOut } = await verb.done;
  return { status, pid: verb.pid, output: stripVTControlCharacters(verb.output()), timedOut };
}

// Past the window in which a copy of a signal is the same ask.
const NEXT_ASK_MS = 500;

/**
 * Press Ctrl+C on a child that was asked to stop once already, again and again
 * until it ends, as a person does. One press on a timer can land while a busy
 * machine still holds the first, where it counts as a copy of it.
 * @param {object} started - The kit's started child
 * @param {string} [signal] - The signal of each press
 * @returns {Promise<object>} How the child ended, as its `done` says it
 */
async function askUntilEnded(started, signal = 'SIGINT') {
  const presses = setInterval(() => started.child.kill(signal), NEXT_ASK_MS);
  try {
    return await started.done;
  } finally {
    clearInterval(presses);
  }
}

/**
 * Run `workkit test <paths>` in `dir` to its end, on verbEnv's env without colour,
 * so the outer run's runner context never reaches the child run.
 * @param {string} dir - The fixture folder the runner starts in
 * @param {string[]} [paths] - The suite paths, from `dir`; every suite in it when none
 * @param {object} [env] - Vars set over verbEnv's
 * @returns {{status: number, output: string, lines: string[]}} The run, and its output's lines each trimmed
 */
function runKitFixture(dir, paths = [], env = {}) {
  const { status, output } = run(process.execPath, [kitBin(), 'test', ...paths], { cwd: dir, env: verbEnv({ NO_COLOR: '1', ...env }) });
  return { status, output, lines: output.split('\n').map((line) => line.trim()) };
}

module.exports = { verbEnv, startTestVerb, runTestVerb, askUntilEnded, runKitFixture };
