/**
 * The one way a verb starts the kit's runner: `workkit test` from the installed
 * workkit-core, never the one on PATH, over each chosen scope (the target's own
 * `test/`, the framework's) with its paths, read from the cwd, and an optional
 * `--filter`, through `runScopes`, the one entry every verb calls. The runner's output goes through
 * this process's own writers, painted for its stdout by the kit's painter, so the verb's
 * `logs/test.log` tee holds the whole run and no suite inherits a color variable.
 */

const fs = require('node:fs');
const path = require('node:path');
const { signalExitCode, hearStop } = require('../stop-signals.js');
const { startProgram } = require('../start-program.js');
const { makeTempDir } = require('../temp-dir.js');
const { resolveTyped, respell, isGlob, isInside, shownPath } = require('../typed-path.js');
const { noMatchExitCode, noMatchMessage } = require('./scope.js');
const { withEnv } = require('./with-env.js');
const { runInitSetups, InitHookError } = require('./init-hooks.js');
const { RUN_FACTS_ENV, writeRunFacts } = require('./run-facts.js');

// The kit's no-match knob: a run whose filter matched no case writes the filter to this file.
const NO_MATCH_ENV = 'WORKKIT_TEST_NO_MATCH';

// The kit's summary knob: every run writes its counts to this file, one JSON line.
const SUMMARY_ENV = 'WORKKIT_TEST_SUMMARY';

// The env var naming the target's root to a framework-scope run, which starts in the framework's own folder.
const TARGET_ROOT_ENV = 'OMEGA_TEST_TARGET_ROOT';

// The folder every scope keeps its suites in: what a run with no path runs.
const SUITE_DIR = 'test';

// The runner's lines that name a suite: a file's heading, a skipped or a failed case, and the slowest files.
const NAMES_SUITE = /^(▶ | {2}⊘ | {2}- (?:run )?)(.+?\.test\.[cm]?js)(?= \(| › |: )/gm;
const SLOWEST_LINE = /^slowest: .*$/gm;
const SLOWEST_SUITE = /(: |, )(.+?\.test\.[cm]?js)(?= \d)/g;

/**
 * A file of the installed kit by its path in the package: workkit-core exports
 * only `./test` and `./run`, and the rest sits beside the `test/` folder.
 * @param {...string} parts - The path from the package's root.
 * @returns {string} The absolute path.
 */
function kitFile(...parts) {
  return path.join(path.dirname(require.resolve('workkit-core/test')), '..', ...parts);
}

/**
 * The kit's bin file.
 * @returns {string} The absolute path of the bin.
 */
function kitBin() {
  return kitFile('bin', 'workkit.js');
}

/**
 * The runner's lines with each suite they name spelled from the folder the command was
 * typed in, so it pastes back there. The runner names a suite from the folder it starts
 * in, so only a run in this process's own folder is read.
 * @param {string} text - Whole lines of the runner's output.
 * @param {string} root - The folder the runner starts in.
 * @param {object} options - `env`, the run's environment, which names the folder it was typed in.
 * @returns {string}
 */
function suitesAsTyped(text, root, { env }) {
  if (root !== process.cwd()) return text;
  const spell = (line, lead, name) => `${lead}${fs.existsSync(path.join(root, name)) ? shownPath(name, { env }) : name}`;
  return text
    .replace(NAMES_SUITE, spell)
    .replace(SLOWEST_LINE, (line) => line.replace(SLOWEST_SUITE, spell));
}

/**
 * This process's stdout behind the kit's painter, which colors a line by how it
 * starts, so each is written once its end arrives.
 * @param {string} root - The folder the runner starts in.
 * @param {object} options - `env`, as suitesAsTyped takes it.
 * @returns {{write: function(string): void, end: function(): void}} `end` writes a last line with no end of its own.
 */
function paintedStdout(root, { env }) {
  const { paint } = require(kitFile('test', 'lib', 'paint.js'));
  const show = (text) => process.stdout.write(paint(suitesAsTyped(text, root, { env }), process.stdout));
  let rest = '';
  return {
    write: (chunk) => {
      const text = rest + chunk;
      const end = text.lastIndexOf('\n') + 1;
      rest = text.slice(end);
      if (end > 0) show(text.slice(0, end));
    },
    end: () => {
      if (rest !== '') show(rest);
    },
  };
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
 * Every suite under `root`, by the kit's own walk (its door's `findSuites`).
 * @param {string} root - The folder the runner starts in.
 * @param {string[]} named - Absolute paths a run names; one git ignores under `root` adds its suites.
 * @returns {string[]} Absolute paths.
 */
function suitesIn(root, named) {
  const { findSuites } = require('workkit-core/test');
  // The door's walk reads git under this process's env and takes no env of its own.
  return withEnv(kitGitEnv(root), () => findSuites(root, named.filter((at) => isInside(root, at))));
}

/**
 * The paths that name a suite under `root`, by the kit's rule: a suite file, or
 * a folder inside `root` holding one.
 * @param {string} root - The folder the runner starts in.
 * @param {string[]} paths - Suite paths from `root`.
 * @returns {string[]} Those paths, as given, in their order.
 */
function suitePaths(root, paths) {
  const named = paths.map((each) => resolveTyped(each, root));
  const suites = suitesIn(root, named);
  return paths.filter((each, at) => isInside(root, named[at]) && suites.some((suite) => isInside(named[at], suite)));
}

/**
 * Where a path really is, every folder link on the way followed. A file that is
 * itself a link keeps its own name, the one the kit's walk lists and runs it by.
 * @param {string} at - An absolute path.
 * @returns {string|null} Null when nothing is there.
 */
function realPath(at) {
  if (!fs.existsSync(at)) return null;
  return fs.statSync(at).isFile() ? path.join(fs.realpathSync(path.dirname(at)), path.basename(at)) : fs.realpathSync(at);
}

/**
 * The suites a typed glob matches, each by its path from the folder the glob's
 * plain parts name, so a link spelled there is followed. A `node_modules`
 * below that folder is skipped unless the glob spells it.
 * @param {string} typed - The glob as typed.
 * @param {string} from - The folder it is read from.
 * @param {string[]} suites - The scope's suites, their real paths.
 * @returns {string[]} Those it matches.
 */
function globbedSuites(typed, from, suites) {
  const parts = typed.replaceAll('\\', '/').split('/');
  const plain = parts.findIndex(isGlob);
  const dir = realPath(resolveTyped([...parts.slice(0, plain), '.'].join('/'), from));
  if (dir === null) return [];
  const pattern = parts.slice(plain).join('/');
  return suites.filter((suite) => {
    const rel = respell(suite, dir, dir);
    return path.posix.matchesGlob(rel, pattern) && (pattern.includes('node_modules') || !rel.split('/').includes('node_modules'));
  });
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
 * What each typed path or glob picks in the scope at `root`, read from `from` and
 * matched by real path, since a linked framework sits behind a symlink. A path
 * holding the whole scope picks its `test/`, as a run with no path does, unless a
 * `node_modules` it does not spell lies between.
 * @param {string} root - The scope's root.
 * @param {string[]} typed - The paths as typed.
 * @param {string} [from] - The folder they are read from (the cwd unless given).
 * @returns {string[][]} For each typed one, the paths from `root` the kit is handed; none when it picks no suite.
 */
function scopePaths(root, typed, from = process.cwd()) {
  const base = fs.realpathSync(root);
  const named = typed.map((one) => {
    const at = realPath(resolveTyped(one, from));
    const holdsScope = at !== null && isInside(at, base) && !path.relative(at, base).split(path.sep).includes('node_modules');
    return holdsScope ? path.join(base, SUITE_DIR) : at;
  });
  const suites = suitesIn(base, named.filter((at) => at !== null));
  return typed.map((one, index) => {
    const at = named[index];
    // What exists as typed is that path, though its name holds a glob character.
    if (at === null) return isGlob(one) ? globbedSuites(one, from, suites).map((suite) => path.relative(base, suite)) : [];
    return isInside(base, at) && suites.some((suite) => isInside(at, suite)) ? [path.relative(base, at)] : [];
  });
}

/**
 * The typed paths that pick a suite in the scope at `root`.
 * @param {string} root - The scope's root.
 * @param {string[]} typed - The paths as typed.
 * @param {string} [from] - The folder they are read from (the cwd unless given).
 * @returns {string[]} Those paths, as typed.
 */
function pathsInto(root, typed, from = process.cwd()) {
  if (typed.length === 0) return [];
  const picked = scopePaths(root, typed, from);
  return typed.filter((one, at) => picked[at].length > 0);
}

/**
 * The path a typed one that picked nothing was likely meant as: the same text
 * read from a scope's `test/` folder, then from the scope's root.
 * @param {string} typed - The path or glob as typed.
 * @param {string[]} roots - The roots of the scopes the command covers, in run order.
 * @param {string} [from] - The folder to spell it from (the cwd unless given).
 * @returns {string|null} Null when it matches from none of them.
 */
function hintPath(typed, roots, from = process.cwd()) {
  const reads = roots.flatMap((root) => [{ root, dir: path.join(root, SUITE_DIR) }, { root, dir: root }]);
  const hit = reads.find(({ root, dir }) => pathsInto(root, [typed], dir).length > 0);
  return hit === undefined ? null : respell(typed, hit.dir, from);
}

/**
 * What a run runs, read before the verb prepares or boots anything. With no path
 * typed, each scope runs its `test/`, or says it holds no suites and runs nothing;
 * when none holds one, the run ends. Else each scope runs what the typed paths pick
 * in it. A path picking no suite in any scope is an error line naming it and ends the run.
 * @param {Array<{scope: string, root: string, env: object}>} scopes - Where each scope's runner starts (scopeRoots).
 * @param {string[]} typed - The paths as typed.
 * @param {{log: function(string): void, error: function(string): void, env: object}} options - The verb's loggers, one line each, and the run's environment.
 * @returns {{runs: Array<{scope: string, root: string, env: object, paths: string[]}>, exitCode: number|null}} Each scope with suites to run and its paths from its root, or the code to end the run with.
 */
function planRuns(scopes, typed, { log, error, env }) {
  if (typed.length === 0) {
    const held = scopes.filter((each) => {
      if (suitePaths(each.root, [SUITE_DIR]).length > 0) return true;
      log(`The ${each.scope} scope holds no suites under ${path.join(each.root, SUITE_DIR)}: nothing ran there.`);
      return false;
    });
    // A run that would test nothing is never a pass, so it ends ahead of the build or the boot
    return { runs: held.map((each) => ({ ...each, paths: [SUITE_DIR] })), exitCode: held.length === 0 ? noMatchExitCode({ env }) : null };
  }

  const picked = scopes.map((scope) => scopePaths(scope.root, typed));
  const unmatched = typed.filter((one, at) => picked.every((picks) => picks[at].length === 0));
  if (unmatched.length > 0) {
    for (const one of unmatched) {
      const asTyped = shownPath(one, { env });
      const hint = hintPath(asTyped, scopes.map((scope) => scope.root));
      error(noMatchMessage(asTyped, hint === null ? null : shownPath(hint, { env })));
    }
    return { runs: [], exitCode: noMatchExitCode({ env }) };
  }
  const runs = scopes.map((scope, at) => ({ ...scope, paths: [...new Set(picked[at].flat())] }));
  return { runs: runs.filter((run) => run.paths.length > 0), exitCode: null };
}

/**
 * Run the runs `planRuns` planned, one after another, each on the kit's
 * runner in its own root. The exit is the first failing run's code; a filter
 * that matched no case in every run answers `noMatchExitCode()`, and once the
 * run is asked to stop no other starts.
 * @param {Array<{scope: string, root: string, env: object, paths: string[]}>} runs - The planned runs.
 * @param {{filter?: string|null, pool?: number|null, env: object, log: function(string): void, stop: object}} options - The case filter, the pool width, the whole environment each run's own `env` goes over, the verb's logger, and the run's hearStop.
 * @returns {Promise<number>} The walk's exit code; 0 when there was nothing to run.
 */
async function runPlanned(runs, { filter = null, pool = null, env, log, stop }) {
  let code = 0;
  let missed = 0;
  for (const run of runs) {
    if (stop.ask() !== null) break;
    if (runs.length > 1) log(`The ${run.scope} scope: ${run.root}`);
    const end = await startKit({ cwd: run.root, paths: run.paths, filter, pool, env: { ...env, ...run.env }, stop });
    if (end.missed) missed++;
    else if (code === 0) code = end.code;
  }
  return runs.length > 0 && missed === runs.length ? noMatchExitCode({ env }) : code;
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
 * The one entry every `omega test` verb runs through: the typed paths checked across the chosen scopes, then the
 * verb's `prepare` awaited once, then each chosen scope's `test/_init.js` setup, then each scope run, brand first,
 * the run's facts in `RUN_FACTS_ENV`. `prepare(runs, { stop, handOver })` answers `{exitCode}` to end the run there,
 * else any of `runs` (the planned runs it narrows), `env`, `facts`, `setup(roots)` (the setups' stand-in, answering `{exitCode}` or `{facts}`), `check()` (checkedCode's) and `done(stopped)`, awaited once the run ends however it
 * ends, told whether a stop ended it: one that fails says so and changes no code. A stop, heard through `stop` from the
 * prepare on, ends the runner, then `done()`, then whatever is left. `handOver(done)` gives a teardown ahead of a boot,
 * for a stop during it: one that may run again once the boot has settled.
 * @param {{scope: string, own?: boolean, targetRoot: string, frameworkRoot: string, paths?: string[], filter?: string|null, pool?: number|null, env?: object, log: function(string): void, error?: function(string): void, prepare?: function(Array<object>, object): Promise<object>}} options - What `readTestArgs` read, the paths read from the cwd;
 *   `own` for a framework package's own run, the framework scope alone; the two roots, the pool width, the run's whole environment (default process.env; what `prepare` answers as `env` goes over it), the verb's loggers, and its once-per-run work.
 * @returns {Promise<number>} The exit code, a stopped run's 128 plus the signal's number.
 */
async function runScopes({ scope, own = false, targetRoot, frameworkRoot, paths = [], filter = null, pool = null, env = process.env, log, error = log, prepare = async () => ({}) }) {
  const planned = planRuns(scopeRoots({ scope: own ? 'framework' : scope, targetRoot, frameworkRoot }), paths, { log, error, env });
  if (planned.exitCode !== null) return planned.exitCode;

  const stop = hearStop();
  let prepared = {};
  let handed = async () => {};
  const handOver = (done) => { handed = done; };
  const runsOf = () => prepared.runs || planned.runs;
  const ready = (async () => {
    prepared = await prepare(planned.runs, { stop, handOver });
    if (prepared.exitCode !== undefined || stop.ask() !== null) return prepared;
    const roots = runsOf().map((run) => ({ dir: path.join(run.root, SUITE_DIR), label: run.scope }));
    return prepared.setup ? prepared.setup(roots) : initSetups(roots, targetRoot, error);
  })();
  // Once for the answered teardown: a stopped prepare may answer it only as it settles
  const tearDown = async () => {
    const { done = handed } = prepared;
    prepared = { ...prepared, done: undefined };
    try {
      await done(stop.ask() !== null);
    } catch (thrown) {
      error(`The run's teardown failed: ${thrown.message}`);
    }
  };

  let code;
  try {
    const set = await Promise.race([ready, stop.asked]);
    if (stop.ask() === null && set.exitCode === undefined) {
      code = await runReady(runsOf(), { filter, pool, env: { ...env, ...prepared.env }, facts: { ...prepared.facts, ...set.facts }, log, stop });
      code = await checkedCode(code, prepared.check, { error, stop });
    } else {
      code = set.exitCode;
    }
  } finally {
    await stop.unwind(ready, tearDown);
  }
  return stop.ask() === null ? code : signalExitCode(stop.ask().signal);
}

/**
 * A run's exit code once the verb's `check()` has read what the suites left behind, ahead of the
 * teardown. A red run keeps its own code, a check that fails counts as 1, and a stopped run asks nothing.
 * @param {number} code - The code the suites ended with.
 * @param {(function(): Promise<{exitCode: number}|void>)|undefined} check - What the verb's `prepare` answered, if it has one.
 * @param {{error: function(string): void, stop: object}} options - The verb's logger and the run's hearStop.
 * @returns {Promise<number>} The run's code.
 */
async function checkedCode(code, check, { error, stop }) {
  if (check === undefined || stop.ask() !== null) return code;

  try {
    // Raced: a stop is not kept waiting, and its teardown takes away what the check reads
    const answer = await Promise.race([check(), stop.asked]);
    return code || answer?.exitCode || 0;
  } catch (thrown) {
    error(`The run's check failed: ${thrown.message}`);
    return code || 1;
  }
}

/**
 * Run the planned runs with the run's facts in a file of their own, gone once they end.
 * @param {Array<object>} runs - The runs, ready to start.
 * @param {object} options - runPlanned's options, and `facts`, what each suite reads through `RUN_FACTS_ENV`.
 * @returns {Promise<number>} runPlanned's exit code.
 */
async function runReady(runs, { facts, env, ...options }) {
  const scratch = makeTempDir('omega-test-run-');
  try {
    return await runPlanned(runs, { ...options, env: { ...env, [RUN_FACTS_ENV]: writeRunFacts(scratch.path(), facts) } });
  } finally {
    scratch.remove();
  }
}

/**
 * Start `workkit test` in `cwd` over `paths`, with `--filter=<filter>` and
 * `--pool=<pool>` when given, in `env` and nothing of this process's besides it.
 * The run's first stop ends the runner, its output passed through, and what its suites left.
 * @param {{cwd: string, paths?: string[], filter?: string|null, env: object, pool?: number|null, stop: object}} options - The folder the runner starts in, the suite paths (from `cwd`), the case filter, the whole environment the runner and its suites get, how many suites run at once (the kit's own width when null), and the run's hearStop.
 * @returns {Promise<{code: number, missed: boolean}>} Its exit code (a signal's own when one ended it), and whether its filter matched no case.
 */
async function startKit({ cwd, paths = [], filter = null, env, pool = null, stop }) {
  const args = [kitBin(), 'test', ...(filter === null ? [] : [`--filter=${filter}`]), ...(pool === null ? [] : [`--pool=${pool}`]), ...paths];
  const scratch = filter === null ? null : makeTempDir('omega-run-kit-');
  const noMatchFile = scratch === null ? null : scratch.path('no-match');
  const stdout = paintedStdout(cwd, { env });
  const runnerEnv = {
    ...env,
    ...kitGitEnv(cwd),
    ...(noMatchFile === null ? {} : { [NO_MATCH_ENV]: noMatchFile }),
  };
  try {
    const { child, closed } = startProgram(process.execPath, args, { cwd, env: runnerEnv, stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true, stop });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', stdout.write);
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('close', stdout.end);
    const { code } = await closed;
    const missed = noMatchFile !== null && fs.existsSync(noMatchFile);
    // A root run that handed this run a no-match file of its own still hears the miss.
    if (missed && env[NO_MATCH_ENV]) fs.appendFileSync(env[NO_MATCH_ENV], fs.readFileSync(noMatchFile));
    return { code, missed };
  } finally {
    if (scratch !== null) scratch.remove();
  }
}

module.exports = { runScopes, scopePaths, pathsInto, hintPath, suitePaths, kitBin, NO_MATCH_ENV, SUMMARY_ENV, TARGET_ROOT_ENV };
