/**
 * verbEnv(extra, drop), startTestVerb and runTestVerb: a framework's real
 * `omega test` run as a child in a scratch target, leading its own process group,
 * on an env free of the outer run's runner context, CI flag, run mode and `--yes`, on test
 * ports, with a scratch machine home. timedOutOutput: what a command its limit ended answers.
 * askUntilEnded: the one second ask that ends a run.
 * runKitFixture: the kit's own runner as such a child, over a suite's fixture folder.
 */

const { stripVTControlCharacters } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { start, run, mkTmp, SPAWN_TIMEOUT } = require('workkit-core/test');
const { YES_ENV } = require('../argv.js');
const { NO_REGISTRY } = require('./loopback-registry.js');
const { kitBin } = require('./run-kit.js');

// What a verb child never inherits: a CI flag, a run mode, an outer `--yes`, and by prefix an outer run's runner context and facts.
const DROPPED_ENV = ['CI', 'GITHUB_ACTIONS', 'ENVIRONMENT', 'OMEGA_ENVIRONMENT', 'TEST_EXTENDED_MODE', YES_ENV];
const DROPPED_PREFIXES = ['NODE_TEST', 'OMEGA_TEST', 'WORKKIT_'];

/**
 * This process's env for a verb child: without DROPPED_ENV, the dropped prefixes
 * and every key `drop` names, on test ports and a scratch OMEGA_HOME, plus `extra`. A verb asks
 * npm's registry for a newer omega by itself, so the child has none to reach but one `extra` names.
 * @param {object} [extra] - Vars set over the rest
 * @param {(key: string) => boolean} [drop] - A caller's own keys to drop besides
 * @returns {object}
 */
function verbEnv(extra = {}, drop = () => false) {
  const kept = Object.entries(process.env).filter(([key]) => !DROPPED_ENV.includes(key)
    && !DROPPED_PREFIXES.some((prefix) => key.startsWith(prefix))
    && !drop(key));
  return { ...Object.fromEntries(kept), ...NO_REGISTRY, OMEGA_TEST_PORTS: 'true', OMEGA_HOME: mkTmp('omega-verb-home-'), ...extra };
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
 * The output of a command its timeout ended, closing on a line that says which limit ended it.
 * @param {string} command - The command as a reader types it (`omega test`)
 * @param {number} timeout - The limit that ended it, in ms
 * @param {string} output - What it printed, kept as it is
 * @returns {string}
 */
function timedOutOutput(command, timeout, output) {
  return `${output}\n${command} timed out after ${timeout}ms`;
}

/**
 * Run `node <cli> test <args>` in `cwd` to its end, its output without colour codes.
 * The output of a run its timeout ended closes on a line saying so.
 * @param {string} cli - The framework's CLI file
 * @param {string} cwd - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, timeout: number}} options - As startTestVerb takes them
 * @returns {Promise<{status: number|null, pid: number, output: string, timedOut: boolean}>}
 */
async function runTestVerb(cli, cwd, args, options) {
  const verb = startTestVerb(cli, cwd, args, options);
  const { status, timedOut } = await verb.done;
  const printed = stripVTControlCharacters(verb.output());
  const output = timedOut ? timedOutOutput('omega test', options.timeout, printed) : printed;
  return { status, pid: verb.pid, output, timedOut };
}

// Past the window in which a copy of a signal is the same ask.
const NEXT_ASK_MS = 500;

/**
 * Ask a child that was asked to stop once already exactly one time more, and wait
 * for its end. The window of a copy opens once the first ask's handler is done, so
 * the second goes out that long after the run did something only a handled ask does.
 * @param {object} t - The case
 * @param {object} started - The kit's started child
 * @param {function(): void} handled - A look that throws until the run shows it handled the first ask: its teardown's
 *   first step, or a program it ended. What the handler itself does is too early, since it may still be going
 * @param {string} [signal] - The second ask; another signal than the first tells the two endings apart
 * @returns {Promise<object>} How the child ended, as its `done` says it
 */
async function askUntilEnded(t, started, handled, signal = 'SIGINT') {
  await t.waitFor(handled, { timeout: SPAWN_TIMEOUT, interval: 50 });
  await delay(NEXT_ASK_MS);
  started.child.kill(signal);
  return started.done;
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

module.exports = { verbEnv, startTestVerb, runTestVerb, timedOutOutput, askUntilEnded, runKitFixture };
