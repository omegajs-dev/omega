/**
 * The ONE reading of a path typed after an omega command: from the folder the
 * command runs in, as git, eslint and Node read one. A parent that starts a
 * command in another folder re-spells each path from that folder first
 * (`respell`, `respellArgs`), so the child reads its paths by the same rule, and
 * names that folder (`typedFromEnv`), so the child prints them from it (`shownPath`).
 * Which args are paths is each verb row's `paths` (verbs.js). Stdlib plus its
 * siblings: the dispatcher that requires it is vendored into every framework dist.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { declarationsFor } = require('./argv.js');

// The folder the user typed a command in, beside the one folder the command was started in.
const TYPED_FROM_ENV = 'OMEGA_TYPED_FROM';

/**
 * The absolute path a typed one names.
 * @param {string} typed - The path as typed, `\` read as `/`.
 * @param {string} [from] - The folder it is read from (the cwd unless given).
 * @returns {string}
 */
function resolveTyped(typed, from = process.cwd()) {
  return path.resolve(from, typed.replaceAll('\\', '/'));
}

/**
 * The same path or glob spelled from another folder, `.` for that folder itself.
 * @param {string} typed - The path as typed.
 * @param {string} from - The folder it is read from.
 * @param {string} to - The folder to spell it from.
 * @returns {string} With `/` between its parts on every platform.
 */
function respell(typed, from, to) {
  return path.relative(to, resolveTyped(typed, from)).replaceAll(path.sep, '/') || '.';
}

/**
 * Whether the text holds a glob character.
 * @param {string} typed - The path as typed, or one part of it.
 * @returns {boolean}
 */
function isGlob(typed) {
  return /[*?[{]/.test(typed);
}

/**
 * Whether `at` is the folder `dir` itself or sits under it, as spelled: no link is followed.
 * @param {string} dir - A folder.
 * @param {string} at - A path, absolute or spelled from the same place as `dir`.
 * @returns {boolean}
 */
function isInside(dir, at) {
  const rel = path.relative(dir, at);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * A path with its links followed, as `isInside` needs both of its paths where a link may stand.
 * The native call, so another case of the letters is the same folder too.
 * @param {string} target - The path.
 * @returns {string} The real path, or the absolute one as spelled when it is not there.
 */
function realPath(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Which of a line's words are paths, by a row's `at`: every one, the places
 * listed, or the places listed for the word the line opens with.
 * @param {'all'|number[]|object} at - The row's `paths.at`.
 * @param {string[]} words - The line's positional args after the verb.
 * @returns {number[]} Places in `words`.
 */
function pathPlaces(at, words) {
  if (at === 'all') return [...words.keys()];
  return (Array.isArray(at) ? at : at[words[0]] || []).filter((place) => place < words.length);
}

/**
 * Rewrite the args of one command line that hold a file path, every other arg kept as typed.
 * @param {string[]} args - The args after the verb, as typed.
 * @param {object|null} paths - The verb row's `paths` (verbs.js); null when it takes none.
 * @param {function(string): (string|null)} rewrite - A path as typed to the arg that replaces it; null drops it.
 * @returns {string[]}
 */
function mapPathArgs(args, paths, rewrite) {
  if (paths === null) return args;
  // --dry-run is the one switch every verb hears
  const options = declarationsFor(args, [...paths.switches, 'dry-run'], []);
  const { tokens } = parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true });
  const words = tokens.filter((token) => token.kind === 'positional');
  const mapped = [...args];
  for (const place of pathPlaces(paths.at, words.map((word) => word.value))) {
    mapped[words[place].index] = rewrite(words[place].value);
  }
  for (const { kind, name, rawName, index, value, inlineValue } of tokens) {
    if (kind !== 'option' || !paths.flags.includes(name) || value === undefined) continue;
    if (inlineValue) mapped[index] = `${rawName}=${rewrite(value)}`;
    else mapped[index + 1] = rewrite(value);
  }
  return mapped.filter((arg) => arg !== null);
}

/**
 * A command line whose paths are spelled from another folder. An empty one names no
 * path and stays empty, and one opening with `/` reads the same from any folder: an
 * absolute path, or `omega customize`'s page URL.
 * @param {string[]} args - The args after the verb, as typed.
 * @param {object|null} paths - The verb row's `paths`.
 * @param {string} from - The folder they were typed in.
 * @param {string} to - The folder the line will run in.
 * @returns {string[]}
 */
function respellArgs(args, paths, from, to) {
  return mapPathArgs(args, paths, (typed) => (typed === '' || path.isAbsolute(typed) ? typed : respell(typed, from, to)));
}

/**
 * The env a parent hands a command it starts in another folder, so the paths that
 * command prints paste back where its user typed it.
 * @param {string} from - The folder the user typed in.
 * @param {string} cwd - The folder the command starts in.
 * @returns {object} One var, `TYPED_FROM_ENV`.
 */
function typedFromEnv(from, cwd) {
  return { [TYPED_FROM_ENV]: JSON.stringify({ from, cwd: fs.realpathSync(cwd) }) };
}

/**
 * A path as a command prints it: spelled from the folder the user typed in, so it
 * pastes back there. The handed folder counts only in the folder it was handed for,
 * so a child started elsewhere spells its paths from its own.
 * @param {string} spelled - The path from the cwd; an absolute one, or a page URL, is kept.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the handed folder is read from (default: process.env).
 * @param {string} [options.cwd] - The folder the command runs in.
 * @returns {string}
 */
function shownPath(spelled, { env = process.env, cwd = process.cwd() } = {}) {
  const handed = env[TYPED_FROM_ENV] ? JSON.parse(env[TYPED_FROM_ENV]) : null;
  if (handed === null || handed.cwd !== cwd || path.isAbsolute(spelled)) return spelled;
  return respell(spelled, cwd, handed.from);
}

/**
 * A file by its absolute path as a command prints it, the way `shownPath` spells one.
 * @param {string} file - The absolute path.
 * @param {object} [options] - `env` and `cwd`, as shownPath takes them.
 * @returns {string}
 */
function shownFile(file, { env = process.env, cwd = process.cwd() } = {}) {
  return shownPath(path.relative(cwd, file), { env, cwd });
}

module.exports = { resolveTyped, respell, isGlob, isInside, realPath, mapPathArgs, respellArgs, typedFromEnv, shownPath, shownFile };
