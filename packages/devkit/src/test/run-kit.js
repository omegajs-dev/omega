/**
 * The one way a verb starts the kit's runner: `workkit test` from the installed
 * workkit-core, never the one on PATH, over each chosen scope (the target's own
 * `test/`, the framework's) with its paths and an optional `--filter`, through
 * `runScopes`, the one entry every verb calls. The runner's output goes through
 * this process's own writers, so the verb's `logs/test.log` tee holds the whole run.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { STOP_SIGNALS } = require('../stop-signals.js');
const { makeTempDir } = require('../temp-dir.js');
const { FANOUT_ENV, noMatchExitCode, noMatchMessage, reportUnmatched } = require('./scope.js');
const { withEnv } = require('./with-env.js');
const { runInitSetups, InitHookError } = require('./init-hooks.js');
const { RUN_FACTS_ENV, writeRunFacts } = require('./run-facts.js');

// The kit's no-match knob: a run whose filter matched no case writes the filter to this file.
const NO_MATCH_ENV = 'WORKKIT_TEST_NO_MATCH';

// The env var naming the target's root to a framework-scope run, which starts in the framework's own folder.
const TARGET_ROOT_ENV = 'OMEGA_TEST_TARGET_ROOT';

// The folder every scope keeps its suites in, and its typed paths are read against first.
const SUITE_DIR = 'test';

// What a run a stop signal ended answers, as the backend verb's does.
const STOPPED_EXIT_CODE = 130;

// What the runner's node runs before the kit's bin: a verb gone, however it went,
// closes the channel, which the runner hears as a SIGTERM; unref'd, so the channel
// never holds a finished run open. The kit's workers end with the runner by theirs.
// The bin is ESM and loads through import(), which a top-level await in it cannot break.
const KEEPER = `process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
process.channel.unref();
import(require('node:url').pathToFileURL(process.argv[1]).href);`;

/**
 * The kit's bin file: workkit-core exports only `./test` and `./run`, and its
 * `bin/workkit.js` sits beside the `test/` folder.
 * @returns {string} The absolute path of the bin.
 */
function kitBin() {
  return path.join(path.dirname(require.resolve('workkit-core/test')), '..', 'bin', 'workkit.js');
}

/**
 * The git env the kit's suite walk in `root` needs. An installed package's root
 * sits in a `node_modules` folder a brand's git ignores, where the kit finds no
 * suite; a git ceiling at its parent leaves the root in no work tree, which the
 * kit reads as nothing ignored.
 * @param {string} root - The folder the runner starts in.
 * @returns {object} `GIT_CEILING_DIRECTORIES` for a root inside `node_modules`, else nothing.
 */
function kitGitEnv(root) {
  const at = path.resolve(root);
  return at.split(path.sep).includes('node_modules') ? { GIT_CEILING_DIRECTORIES: path.dirname(at) } : {};
}

/**
 * A typed path read against `dir`, its backslashes taken as separators.
 * @param {string} dir - The folder the path is read from.
 * @param {string} typed - The path as typed.
 * @returns {string} The absolute path.
 */
function typedPath(dir, typed) {
  return path.resolve(dir, typed.replaceAll('\\', '/'));
}

/**
 * The paths that name a suite under `root`, by the kit's own walk (its door's
 * `findSuites`) and its rule: a suite file, or a folder inside `root` holding one.
 * @param {string} root - The folder the runner starts in.
 * @param {string[]} paths - Suite paths from `root`.
 * @returns {string[]} Those paths, as given, in their order.
 */
function suitePaths(root, paths) {
  const { findSuites } = require('workkit-core/test');
  const inRoot = (at) => {
    const rel = path.relative(root, at);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const named = paths.map((each) => typedPath(root, each));
  // The door's walk reads git under this process's env and takes no env of its own.
  const suites = withEnv(kitGitEnv(root), () => findSuites(root, named.filter(inRoot)));
  return paths.filter((each, at) => inRoot(named[at]) && suites.some((suite) => suite === named[at] || suite.startsWith(`${named[at]}${path.sep}`)));
}

/**
 * Where each scope's runner starts: `brand` in the target, `framework` in the
 * framework's own folder with the target's root in `TARGET_ROOT_ENV`; `all` is both, brand first.
 * @param {{scope: string, targetRoot: string, frameworkRoot: string}} options - A scope `readTestArgs` read, and the two roots.
 * @returns {Array<{scope: string, root: string, env: object}>} One entry per scope, in run order.
 */
function scopeRoots({ scope, targetRoot, frameworkRoot }) {
  const brand = { scope: 'brand', root: targetRoot, env: {} };
  const framework = { scope: 'framework', root: frameworkRoot, env: { [TARGET_ROOT_ENV]: targetRoot } };
  const roots = { brand: [brand], framework: [framework], all: [brand, framework] }[scope];
  // readTestArgs refuses every other scope before a verb gets here, so another is a caller's bug.
  if (roots === undefined) throw new Error(`scopeRoots: "${scope}" is no scope (brand, framework or all)`);
  return roots;
}

/**
 * The typed paths that name a suite in one scope, each read against its `base`
 * (its root's `test/` unless given), then against its root when that names no suite.
 * @param {{root: string, base?: string}} scope - The scope's root, and the folder its paths are read against first.
 * @param {string[]} typed - The paths as typed.
 * @returns {{paths: string[], carries: string[]}} Those paths from the scope's root, and as typed.
 */
function scopePaths({ root, base }, typed) {
  const readFrom = (dir) => typed.map((one) => path.relative(root, typedPath(dir, one)) || '.');
  const inBase = readFrom(base || path.join(root, SUITE_DIR));
  const inRoot = readFrom(root);
  const found = suitePaths(root, inBase);
  const fromRoot = inBase.map((one, at) => (found.includes(one) ? one : inRoot[at]));
  const paths = suitePaths(root, fromRoot);
  return { paths, carries: typed.filter((one, at) => paths.includes(fromRoot[at])) };
}

/**
 * A verb's typed paths, checked against each scope's suites before it prepares or boots
 * anything, each read against the scope's `base` (its root's `test/` unless given), then its root. With
 * none typed, a scope runs its `test/`, or says it holds no suites and runs nothing. A path
 * naming a suite in no scope is logged by name and ends the run, or under a brand fan-out
 * is named to the walk while the rest run, or the run answers the no-match code.
 * @param {Array<{scope: string, root: string, env: object, base?: string}>} scopes - Where each scope's runner starts (scopeRoots), and the folder its paths are read against first.
 * @param {string[]} typed - The paths as typed.
 * @param {function(string): void} log - Prints one line (the verb's logger).
 * @param {object} [signals] - The environment the fan-out signal is read from (default process.env).
 * @returns {{runs: Array<{scope: string, root: string, env: object, paths: string[]}>, exitCode: number|null}} Each scope with suites to run and its paths from its root, or the code to end the run with.
 */
function carriedPaths(scopes, typed, log, signals = process.env) {
  if (typed.length === 0) {
    const held = scopes.filter((each) => {
      if (suitePaths(each.root, [SUITE_DIR]).length > 0) return true;
      log(`The ${each.scope} scope holds no suites under ${path.join(each.root, SUITE_DIR)}: nothing ran there.`);
      return false;
    });
    return { runs: held.map(({ base, ...each }) => ({ ...each, paths: [SUITE_DIR] })), exitCode: null };
  }

  const read = scopes.map(({ base, ...scope }) => {
    const { paths, carries } = scopePaths({ ...scope, base }, typed);
    return { run: { ...scope, paths }, carries };
  });
  const unmatched = typed.filter((one) => !read.some((each) => each.carries.includes(one)));
  unmatched.forEach((one) => log(noMatchMessage(one)));
  if (!signals[FANOUT_ENV] && unmatched.length > 0) return { runs: [], exitCode: 1 };
  reportUnmatched(unmatched, signals);
  const runs = read.map((each) => each.run).filter((run) => run.paths.length > 0);
  return runs.length === 0 ? { runs: [], exitCode: noMatchExitCode(signals) } : { runs, exitCode: null };
}

/**
 * Run the runs `carriedPaths` planned, one after another, each on the kit's
 * runner in its own root. The exit is the first failing run's code; a filter
 * that matched no case in every run answers `noMatchExitCode()`, and a stop
 * signal ends the walk at once with 130.
 * @param {Array<{scope: string, root: string, env: object, paths: string[]}>} runs - The planned runs.
 * @param {{filter?: string|null, pool?: number|null, env?: object, log: function(string): void}} options - The case filter, the pool width, the env every run gets besides its own, and the verb's logger.
 * @returns {Promise<number>} The walk's exit code; 0 when there was nothing to run.
 */
async function runPlanned(runs, { filter = null, pool = null, env = {}, log }) {
  let code = 0;
  let missed = 0;
  for (const run of runs) {
    if (runs.length > 1) log(`The ${run.scope} scope: ${run.root}`);
    const end = await startKit({ cwd: run.root, paths: run.paths, filter, pool, env: { ...env, ...run.env } });
    if (end.stopped) return STOPPED_EXIT_CODE;
    if (end.missed) missed++;
    else if (code === 0) code = end.code;
  }
  return runs.length > 0 && missed === runs.length ? noMatchExitCode() : code;
}

/**
 * Each scope's `test/_init.js` setup, once, in run order; a broken hook is one line and 1.
 * @param {Array<{dir: string, label: string}>} roots - Each scope's `test/`, in run order.
 * @param {string} targetRoot - Handed to every factory and setup as `projectRoot`.
 * @param {function(string): void} error - Prints the broken hook's line.
 * @returns {Promise<{exitCode?: number}>} An exit code when a hook broke, else nothing.
 */
async function initSetups(roots, targetRoot, error) {
  try {
    await runInitSetups(roots, targetRoot);
    return {};
  } catch (thrown) {
    if (!(thrown instanceof InitHookError)) throw thrown;
    error(thrown.message);
    return { exitCode: 1 };
  }
}

/**
 * The one entry every `omega test` verb runs through: the typed paths checked across the chosen
 * scopes, then the verb's `prepare` awaited once, then each chosen scope's `test/_init.js` setup,
 * then each scope run, brand first, the run's facts in `RUN_FACTS_ENV`. `prepare(runs)` answers
 * `{exitCode}` to end the run there, else any of `runs` (the planned runs it narrows), `env`,
 * `facts`, `setup(roots)` (the setups' stand-in, answering `{exitCode}` or `{facts}`) and `done()`,
 * awaited once the run ends however it ends.
 * @param {{scope: string, own?: boolean, targetRoot: string, frameworkRoot: string, paths?: string[], filter?: string|null, pool?: number|null, env?: object, log: function(string): void, error?: function(string): void, prepare?: function(Array<object>): Promise<object>}} options - What `readTestArgs` read; `own` for a framework
 *   package's own run (the framework scope, its paths read from the cwd as the kit's are typed); the two roots, the pool width, the env every run gets, the verb's loggers, and its once-per-run work.
 * @returns {Promise<number>} The exit code.
 */
async function runScopes({ scope, own = false, targetRoot, frameworkRoot, paths = [], filter = null, pool = null, env = {}, log, error = log, prepare = async () => ({}) }) {
  const scopes = scopeRoots({ scope: own ? 'framework' : scope, targetRoot, frameworkRoot }).map((each) => (own ? { ...each, base: process.cwd() } : each));
  const planned = carriedPaths(scopes, paths, log);
  if (planned.exitCode !== null) return planned.exitCode;

  const prepared = await prepare(planned.runs);
  if (prepared.exitCode !== undefined) return prepared.exitCode;
  try {
    const runs = prepared.runs || planned.runs;
    const roots = runs.map((run) => ({ dir: path.join(run.root, SUITE_DIR), label: run.scope }));
    const set = prepared.setup ? await prepared.setup(roots) : await initSetups(roots, targetRoot, error);
    if (set.exitCode !== undefined) return set.exitCode;
    const scratch = makeTempDir('omega-test-run-');
    try {
      const facts = writeRunFacts(scratch.path(), { ...prepared.facts, ...set.facts });
      return await runPlanned(runs, { filter, pool, env: { ...env, ...prepared.env, [RUN_FACTS_ENV]: facts }, log });
    } finally {
      scratch.remove();
    }
  } finally {
    if (prepared.done) await prepared.done();
  }
}

/**
 * Start `workkit test` in `cwd` over `paths`, with `--filter=<filter>` and
 * `--pool=<pool>` when given, the runner's environment this process's with `env` over it.
 * A stop signal to this process ends the runner once its output has passed through.
 * @param {{cwd: string, paths?: string[], filter?: string|null, env?: object, pool?: number|null}} options - The folder the runner starts in, the suite paths (from `cwd`), the case filter, the env vars the runner and its suites get besides this process's, and how many suites run at once (the kit's own width when null).
 * @returns {Promise<{code: number, stopped: boolean, missed: boolean}>} Its exit code (1 when a signal ended it alone), whether a stop signal ended it, and whether its filter matched no case.
 */
function startKit({ cwd, paths = [], filter = null, env: extra = {}, pool = null }) {
  const args = ['-e', KEEPER, kitBin(), 'test', ...(filter === null ? [] : [`--filter=${filter}`]), ...(pool === null ? [] : [`--pool=${pool}`]), ...paths];
  const scratch = filter === null ? null : makeTempDir('omega-run-kit-');
  const noMatchFile = scratch === null ? null : scratch.path('no-match');
  // The child writes to a pipe, so a person at a terminal keeps colour only when asked for it.
  const env = {
    ...process.env,
    ...extra,
    ...kitGitEnv(cwd),
    ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}),
    ...(noMatchFile === null ? {} : { [NO_MATCH_ENV]: noMatchFile }),
  };
  return new Promise((resolve, reject) => {
    // Its own group off Windows, as the kit's workers are, so a terminal's Ctrl+C reaches it once, through onStop;
    // the channel ends it with this process when no signal does.
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: process.platform !== 'win32' });
    let stopped = false;
    const onStop = () => {
      if (stopped) return;
      stopped = true;
      child.kill('SIGTERM');
    };
    const settle = () => {
      STOP_SIGNALS.forEach((signal) => process.removeListener(signal, onStop));
      const missed = noMatchFile !== null && fs.existsSync(noMatchFile);
      // A root run that handed this process a no-match file of its own still hears the miss.
      if (missed && process.env[NO_MATCH_ENV]) fs.appendFileSync(process.env[NO_MATCH_ENV], fs.readFileSync(noMatchFile));
      if (scratch !== null) scratch.remove();
      return missed;
    };
    STOP_SIGNALS.forEach((signal) => process.on(signal, onStop));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('close', (code) => {
      const missed = settle();
      resolve({ code: code === null ? 1 : code, stopped, missed: !stopped && missed });
    });
  });
}

module.exports = { runScopes, scopeRoots, scopePaths, suitePaths, kitBin, NO_MATCH_ENV, TARGET_ROOT_ENV };
