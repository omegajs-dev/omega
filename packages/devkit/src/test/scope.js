/**
 * What `omega test` is asked for. `readTestArgs` is the one reader every verb
 * uses: `--target`, `--scope=brand|framework|all`, `--filter`, `--pool` and paths,
 * each old prefix word (`framework:`, `full:`, `desktop:`, ...) refused naming `--scope`,
 * each flag no run takes, or the place it runs in does not, refused by name, and
 * each `--lane` the verb does not declare refused naming those it does.
 * The no-match line and the brand fan-out's no-match signal live here too.
 */

const { TARGET_TYPE_TWIN } = require('../verbs.js');
const { parseTargetTokens } = require('../target-picker.js');
const { RUN_USAGE, unknownFlagRefusal } = require('./run-flags.js');
const { unknownLane, isLaneName } = require('./unknown-lane.js');

// What `--scope` takes: a target's own `test/`, its framework's shipped `test/`, or both, brand first.
const TEST_SCOPES = ['brand', 'framework', 'all'];

// Where an `omega test` runs: a brand root, one target, or a framework package's own run.
const PLACES = ['root', 'target', 'package'];

// Every prefix word `readTestArgs` refuses, pointing at `--scope`: the source words and each target type id.
const SCOPE_WORDS = ['framework', 'omega', 'mgr', 'project', 'brand', 'full', ...TARGET_TYPE_TWIN.map((row) => row.id)];

// A prefixed target, `<word>:<path>`, its path possibly empty.
const SCOPE_PREFIX = /^([a-z-]+):(.*)$/;

/**
 * The ONE line every `omega test` prints when a typed path or glob picks no
 * test file, in a target, at a brand root and at the monorepo root alike.
 *
 * @param {string} typed - The path or glob as typed
 * @param {string|null} [hint] - The path that would have matched, from the same folder (run-kit's hintPath)
 * @returns {string} The message (the caller adds its own log tag)
 */
function noMatchMessage(typed, hint = null) {
  return `No test file matches "${typed}".${hint === null ? '' : ` Did you mean "${hint}"?`}`;
}

// A brand-root run fans ONE filter out over every target, where a target with
// no such case is a legitimate no-op rather than a typo. The manager sets this
// signal on the runs it forwards and reads the exit code below to tell a miss
// from a failure. Its presence is the whole signal.
const FANOUT_ENV = 'OMEGA_TEST_FANOUT';

// The exit code a no-match answers with under that signal: distinct, so the
// fan-out counts misses without confusing them with failures. A standalone run
// stays 1, the code every human and every CI already reads as "this failed".
const NO_MATCH_EXIT_CODE = 3;

/**
 * The exit code a no-match run ends on, given its environment.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment to read (default: process.env)
 * @returns {number} NO_MATCH_EXIT_CODE inside a brand-root fan-out, else 1
 */
function noMatchExitCode({ env = process.env } = {}) {
  return env[FANOUT_ENV] ? NO_MATCH_EXIT_CODE : 1;
}

/**
 * How a flag whose value follows `=` alone was misused, in the kit's own words.
 * @param {object} options - The verb's parsed argv.
 * @param {string[]} args - The args as typed, the one place `--filter x` differs from `--filter=x`.
 * @param {string} flag - The flag, less its dashes.
 * @param {string} what - What its value is.
 * @returns {string|null} Null when it was left off, or given once with a value.
 */
function misusedFlag(options, args, flag, what) {
  const given = args.filter((arg) => arg === `--${flag}` || arg.startsWith(`--${flag}=`));
  if (given.length > 1) return `--${flag} is given once`;
  return given.includes(`--${flag}`) || [true, false, ''].includes(options[flag]) ? `--${flag} needs a ${what}` : null;
}

/**
 * A flag as it was typed: the parse answers a bare one `true` and its `--no-` form `false`.
 * @param {string} flag - The flag, less its dashes.
 * @param {string|boolean} value - Its parsed value.
 * @returns {string}
 */
function typedFlag(flag, value) {
  if (value === true) return `--${flag}`;
  return value === false ? `--no-${flag}` : `--${flag}=${value}`;
}

/**
 * What one `omega test` argv asks for, by the one flag set every verb reads:
 * `[--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]`.
 * `--target` picks targets at a brand root alone, a framework package's own run takes no `--scope`,
 * and `--lane` names a lane the verb declares. `--filter` and `--pool` take their value after `=`
 * alone, as the kit reads them: npm's script shell tells a filtered run, never a proof, by `--filter=`.
 * @param {{_?: string[], target?: string|boolean, scope?: string, filter?: string|boolean, pool?: string|boolean, lane?: string|boolean}} options - The verb's parsed argv, `_[0]` the verb.
 * @param {'root'|'target'|'package'} place - Where the run is: a brand root, one target, or a framework package's own run.
 * @param {string[]|null} lanes - The lanes the verb declares; null for a brand root, which hands every lane to the targets declaring it.
 * @param {{pool?: number|null, args?: string[]}} [line] - The one width a verb whose suites share a service runs them at (null for any), and the args as typed.
 * @returns {{targets: string[]|null, scope: string, paths: string[], filter: string|null, pool: number|null, refused: string|null}} The picked target names (null when left off), the scope (left off, `all` beside a path, since the path picks its own, else `brand`), the paths as typed, the filter, the width (the verb's one width, or null, when left off), and the refusal line (null when none); a refused run ends on 1.
 */
function readTestArgs(options, place, lanes, { pool: width = null, args = process.argv.slice(2) } = {}) {
  // Every verb names its place by a literal and its lanes from its manifest, so another is a caller's bug.
  if (!PLACES.includes(place)) throw new Error(`readTestArgs: "${place}" is no place (${PLACES.join(', ')})`);
  if (lanes !== null && !Array.isArray(lanes)) throw new Error(`readTestArgs: lanes must be a list or null, not ${JSON.stringify(lanes)}`);
  const positionals = (options._ || []).slice(1).map(String);
  const word = positionals.find((arg) => SCOPE_WORDS.includes((arg.match(SCOPE_PREFIX) || [])[1]));
  const unknown = unknownFlagRefusal(options);
  const misused = misusedFlag(options, args, 'filter', 'text') || misusedFlag(options, args, 'pool', 'number');
  const pool = options.pool === undefined || misused !== null ? width : Number(options.pool);
  const targets = options.target === undefined ? null : parseTargetTokens(options.target === true ? '' : options.target);
  const scope = options.scope === undefined ? (positionals.length > 0 ? 'all' : 'brand') : String(options.scope);
  let refused = null;
  if (word !== undefined) refused = `omega test refuses the scope word "${word}": pick the scope with --scope, ${RUN_USAGE}`;
  else if (unknown !== null) refused = unknown;
  else if (misused !== null) refused = `${misused}: ${RUN_USAGE}`;
  else if (options.pool !== undefined && !/^0*[1-9]\d*$/.test(options.pool)) refused = `--pool must be a whole number, 1 or more, got ${options.pool}`;
  else if (width !== null && pool !== width) refused = `omega test refuses --pool=${pool} here: these suites share one service, so the one width is --pool=${width}`;
  else if (targets !== null && place !== 'root') refused = 'omega test refuses --target outside a brand root: it picks targets at the brand root, and this run is already one target or package';
  else if (targets !== null && targets.length === 0) refused = `omega test refuses --target with no names: ${RUN_USAGE}`;
  else if (options.scope !== undefined && place === 'package') refused = 'omega test refuses --scope in a framework package\'s own run: it picks a target\'s scopes, and the package runs its own test/';
  else if (!TEST_SCOPES.includes(scope)) refused = `omega test refuses ${typedFlag('scope', options.scope)}: the scope is brand, framework or all`;
  else if (options.lane !== undefined && !(lanes === null ? isLaneName(options.lane) : lanes.includes(options.lane))) refused = unknownLane(options.lane, lanes);
  return {
    targets,
    scope,
    paths: positionals,
    filter: options.filter === undefined || misused !== null ? null : String(options.filter),
    pool,
    refused,
  };
}

module.exports = { readTestArgs, noMatchMessage, noMatchExitCode, NO_MATCH_EXIT_CODE, FANOUT_ENV };
