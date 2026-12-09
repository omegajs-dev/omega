/**
 * The one way a verb starts the kit's runner: `workkit test` from the installed
 * workkit-core, never the one on PATH, in a target with its paths and an
 * optional `--filter`. The runner's output goes through this process's own
 * writers, so the verb's `logs/test.log` tee holds the whole run.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { STOP_SIGNALS } = require('../stop-signals.js');
const { makeTempDir } = require('../temp-dir.js');
const { SCOPE_WORDS, SCOPE_PREFIX, FANOUT_ENV, noMatchExitCode, noMatchMessage, reportUnmatched } = require('./scope.js');
const { withEnv } = require('./with-env.js');

const { GONE_FLAGS } = require('./gone-flags.js');

// The kit's no-match knob: a run whose filter matched no case writes the filter to this file.
const NO_MATCH_ENV = 'WORKKIT_TEST_NO_MATCH';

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
 * What one `omega test` argv asks of the runner, or the line refusing it.
 * @param {{_?: string[], filter?: string|boolean}} options - The verb's parsed argv, `_[0]` the verb.
 * @param {object} [env] - The environment the refusal's code reads (default process.env).
 * @returns {{paths: string[], filter: string|null, refused: string|null, exitCode: number}} The suite paths as typed, the filter, the refusal line (null when none), and the code a refusal ends on: a scope word's is the no-match code, so a brand fan-out counts it a miss.
 */
function kitArgs(options, env = process.env) {
  const positionals = (options._ || []).slice(1).map(String);
  const word = positionals.find((arg) => SCOPE_WORDS.includes((arg.match(SCOPE_PREFIX) || [])[1]));
  const flag = GONE_FLAGS.find((name) => options[name] !== undefined);
  const bareFilter = options.filter === true || options.filter === '';
  let refused = null;
  if (word !== undefined) refused = `omega test refuses the scope word "${word}": a run takes suite paths, [paths] [--filter=<text>]`;
  else if (flag !== undefined) refused = `omega test refuses --${flag}: a run takes suite paths, [paths] [--filter=<text>]`;
  else if (bareFilter) refused = 'omega test refuses --filter with no text: a run takes suite paths, [paths] [--filter=<text>]';
  const filter = options.filter === undefined || bareFilter ? null : String(options.filter);
  return { paths: positionals, filter, refused, exitCode: word === undefined ? 1 : noMatchExitCode(env) };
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
  const named = paths.map((each) => path.resolve(root, each.replaceAll('\\', '/')));
  // The door's walk reads git under this process's env and takes no env of its own.
  const suites = withEnv(kitGitEnv(root), () => findSuites(root, named.filter(inRoot)));
  return paths.filter((each, at) => inRoot(named[at]) && suites.some((suite) => suite === named[at] || suite.startsWith(`${named[at]}${path.sep}`)));
}

/**
 * A verb's typed paths, checked against the suites under `root` before it
 * prepares or boots anything. Each path naming no suite is logged by name;
 * outside a brand fan-out any such path ends the run, and under one each is
 * named to the walk and the run goes on with the rest, or answers the no-match code.
 * @param {string} root - The folder the runner starts in.
 * @param {string[]} typed - The paths as typed, from the cwd.
 * @param {function(string): void} log - Prints one line (the verb's logger).
 * @param {object} [env] - The environment the fan-out signal is read from (default process.env).
 * @returns {{paths: string[], exitCode: number|null}} The carried paths from `root`, or the code to end the run with.
 */
function carriedPaths(root, typed, log, env = process.env) {
  const fromRoot = typed.map((each) => path.relative(root, path.resolve(each)) || '.');
  if (fromRoot.length === 0) return { paths: [], exitCode: null };

  const carried = suitePaths(root, fromRoot);
  const unmatched = typed.filter((each, at) => !carried.includes(fromRoot[at]));
  unmatched.forEach((each) => log(noMatchMessage(each)));
  if (!env[FANOUT_ENV] && unmatched.length > 0) return { paths: [], exitCode: 1 };
  reportUnmatched(unmatched, env);
  return carried.length === 0 ? { paths: [], exitCode: noMatchExitCode(env) } : { paths: carried, exitCode: null };
}

/**
 * Run `workkit test` in `cwd` over `paths`, with `--filter=<filter>` and
 * `--pool=<pool>` when given, the runner's environment this process's with `env` over it.
 * A filter that matches no case answers `noMatchExitCode()`, and a stop signal to
 * this process ends the runner and answers 130 once its output has passed through.
 * @param {{cwd: string, paths?: string[], filter?: string|null, env?: object, pool?: number|null}} options - The folder the runner starts in, the suite paths (from `cwd`), the case filter, the env vars the runner and its suites get besides this process's, and how many suites run at once (the kit's own width when null).
 * @returns {Promise<number>} The runner's exit code; 1 when a signal ended it alone.
 */
function runKit({ cwd, paths = [], filter = null, env: extra = {}, pool = null }) {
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
      if (stopped) resolve(STOPPED_EXIT_CODE);
      else if (missed) resolve(noMatchExitCode());
      else resolve(code === null ? 1 : code);
    });
  });
}

module.exports = { runKit, kitArgs, suitePaths, carriedPaths, NO_MATCH_ENV };
