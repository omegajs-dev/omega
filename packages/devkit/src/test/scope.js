/**
 * What `omega test` is asked for. `readTestArgs` is the one reader every verb
 * uses: `--target`, `--scope=brand|framework|all`, `--filter` and paths, each
 * old prefix word (`framework:`, `full:`, `desktop:`, ...) refused naming `--scope`,
 * each flag the place it runs in does not take refused by name, and each `--lane`
 * the verb does not declare refused naming those it does.
 * The brand fan-out's no-match signal and its unmatched file live here too.
 */

const fs = require('fs');
const { TARGET_TYPE_TWIN } = require('../verbs.js');
const { parseTargetTokens } = require('../target-picker.js');
const { RUN_USAGE, goneFlagRefusal } = require('./gone-flags.js');
const { unknownLane } = require('./unknown-lane.js');

// What `--scope` takes: a target's own `test/`, its framework's shipped `test/`, or both, brand first.
const TEST_SCOPES = ['brand', 'framework', 'all'];

// Where an `omega test` runs: a brand root, one target, or a framework package's own run.
const PLACES = ['root', 'target', 'package'];

// Every prefix word `readTestArgs` refuses, pointing at `--scope`: the source words and each target type id.
const SCOPE_WORDS = ['framework', 'omega', 'mgr', 'project', 'brand', 'full', ...TARGET_TYPE_TWIN.map((row) => row.id)];

// A prefixed target, `<word>:<path>`, its path possibly empty.
const SCOPE_PREFIX = /^([a-z-]+):(.*)$/;

/**
 * The ONE line every framework prints when a named target selects zero test
 * files: the same sentence in a web app, a backend, a desktop app and an
 * extension.
 *
 * @param {string} target - The target as the caller spelled it
 * @returns {string} The message (the caller adds its own log tag)
 */
function noMatchMessage(target) {
  return `No test file matches "${target}".`;
}

// A brand-root run fans ONE target out over every target, where a target that
// does not carry that path is a legitimate no-op rather than a typo. The
// manager sets this signal on the runs it forwards and reads the exit code
// below to tell a miss from a failure. Its presence is the whole signal.
const FANOUT_ENV = 'OMEGA_TEST_FANOUT';

// The exit code a no-match answers with under that signal: distinct, so the
// fan-out counts misses without confusing them with failures. A standalone run
// stays 1, the code every human and every CI already reads as "this failed".
const NO_MATCH_EXIT_CODE = 3;

/**
 * The exit code a no-match run ends on, given its environment.
 *
 * @param {object} [env] - The environment to read (defaults to process.env)
 * @returns {number} NO_MATCH_EXIT_CODE inside a brand-root fan-out, else 1
 */
function noMatchExitCode(env = process.env) {
  return env[FANOUT_ENV] ? NO_MATCH_EXIT_CODE : 1;
}

// The file the fan-out hands each target run beside the signal: the target names
// in it, one JSON string a line, each forwarded path it does not carry.
const UNMATCHED_ENV = 'OMEGA_TEST_UNMATCHED';

/**
 * Name `paths` in the fan-out's unmatched file, when the fan-out handed this run one.
 *
 * @param {string[]} paths - The forwarded paths this target does not carry, as typed
 * @param {object} [env] - The environment naming the file (defaults to process.env)
 */
function reportUnmatched(paths, env = process.env) {
  if (!env[UNMATCHED_ENV] || paths.length === 0) return;
  fs.appendFileSync(env[UNMATCHED_ENV], paths.map((each) => `${JSON.stringify(each)}\n`).join(''));
}

/**
 * The paths a target named in its unmatched file.
 *
 * @param {string} file - The file the fan-out handed that target run
 * @returns {string[]} Each path, in order; none when the target wrote nothing
 */
function unmatchedIn(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * What one `omega test` argv asks for, by the one flag set every verb reads:
 * `[--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [paths]`.
 * `--target` picks targets at a brand root alone, a framework package's own run takes no `--scope`,
 * and `--lane` names a lane the verb declares.
 * @param {{_?: string[], target?: string|boolean, scope?: string, filter?: string|boolean, lane?: string|boolean}} options - The verb's parsed argv, `_[0]` the verb.
 * @param {'root'|'target'|'package'} place - Where the run is: a brand root, one target, or a framework package's own run.
 * @param {string[]|null} lanes - The lanes the verb declares; null for a brand root, which hands every lane to the targets declaring it.
 * @returns {{targets: string[]|null, scope: string, paths: string[], filter: string|null, refused: string|null}} The picked target names (null when left off), the scope (`brand` when left off), the paths as typed, the filter, and the refusal line (null when none); a refused run ends on 1.
 */
function readTestArgs(options, place, lanes) {
  // Every verb names its place by a literal and its lanes from its manifest, so another is a caller's bug.
  if (!PLACES.includes(place)) throw new Error(`readTestArgs: "${place}" is no place (${PLACES.join(', ')})`);
  if (lanes !== null && !Array.isArray(lanes)) throw new Error(`readTestArgs: lanes must be a list or null, not ${JSON.stringify(lanes)}`);
  const positionals = (options._ || []).slice(1).map(String);
  const word = positionals.find((arg) => SCOPE_WORDS.includes((arg.match(SCOPE_PREFIX) || [])[1]));
  const gone = goneFlagRefusal(options);
  const bareFilter = options.filter === true || options.filter === '';
  const targets = options.target === undefined ? null : parseTargetTokens(options.target === true ? '' : options.target);
  const scope = options.scope === undefined ? 'brand' : String(options.scope);
  let refused = null;
  if (word !== undefined) refused = `omega test refuses the scope word "${word}": pick the scope with --scope, ${RUN_USAGE}`;
  else if (gone !== null) refused = gone;
  else if (bareFilter) refused = `omega test refuses --filter with no text: ${RUN_USAGE}`;
  else if (targets !== null && place !== 'root') refused = 'omega test refuses --target outside a brand root: it picks targets at the brand root, and this run is already one target or package';
  else if (targets !== null && targets.length === 0) refused = `omega test refuses --target with no names: ${RUN_USAGE}`;
  else if (options.scope !== undefined && place === 'package') refused = 'omega test refuses --scope in a framework package\'s own run: it picks a target\'s scopes, and the package runs its own test/';
  else if (!TEST_SCOPES.includes(scope)) refused = `omega test refuses --scope=${scope}: the scope is brand, framework or all`;
  else if (options.lane !== undefined && lanes !== null && !lanes.includes(options.lane)) refused = unknownLane(options.lane, lanes);
  return {
    targets,
    scope,
    paths: positionals,
    filter: options.filter === undefined || bareFilter ? null : String(options.filter),
    refused,
  };
}

module.exports = { readTestArgs, noMatchMessage, noMatchExitCode, NO_MATCH_EXIT_CODE, FANOUT_ENV, UNMATCHED_ENV, reportUnmatched, unmatchedIn };
