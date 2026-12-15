/**
 * The ONE argv parse behind every OMEGA CLI: node's `util.parseArgs` under the
 * value rule. A value-less flag (one a CLI declares, or a path-taking verb's
 * `paths.switches`) never takes a value; every other flag takes the next token
 * that does not start with `-`, else it is `true`. `--flag=value` always wins.
 * A kebab flag lands under its camel spelling too, `--no-<x>` is `<x>` set
 * false, and a repeated flag overwrites unless declared a multiple, one
 * occurrence of which stays a string. Positionals come back at `_`.
 * Stdlib plus its siblings: a vendored module pushes no dependency onto its hosts.
 */

const { parseArgs } = require('node:util');
const { VERBS, findVerb } = require('./verbs.js');
const { refusal } = require('./scaffold-guard.js');

// The value-less flags of every verb that takes paths, declared for every CLI:
// one read as taking a value would swallow the path after it.
const PATH_SWITCHES = VERBS.flatMap((row) => (row.paths === null ? [] : row.paths.switches));

/** `signed-dir` becomes `signedDir`, the spelling most commands read. */
function camelCase(name) {
  return name.replace(/-([a-z0-9])/g, (match, character) => character.toUpperCase());
}

/**
 * The options map for THIS line: the declarations plus every flag the value
 * rule says carries a value. A clustered short (`-abc`) declares nothing and
 * stays boolean, and so does a `--no-<x>` negation.
 */
function declarationsFor(args, booleans, multiples) {
  const options = {};

  for (const name of booleans) options[name] = { type: 'boolean' };
  for (const name of multiples) options[name] = { type: 'string', multiple: true };

  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === '--') break;

    const flag = /^--([^-=][^=]*)(=)?/.exec(token) || /^-([^-])$/.exec(token);
    if (!flag) continue;

    const name = flag[1];
    if (options[name]) continue;

    // A negation is value-less, so the token behind it is a positional of its own.
    if (name.startsWith('no-')) {
      options[name] = { type: 'boolean' };
      continue;
    }

    const next = args[index + 1];
    if (flag[2] || (next !== undefined && !next.startsWith('-'))) {
      options[name] = { type: 'string' };
    }
  }

  return options;
}

/**
 * Parse a CLI argv tail into the options object the CLIs read. A line opening
 * with the flag spelling of a verb that takes paths (`-t`, `--launch`) reads as
 * that verb, so a path after it is a positional.
 *
 * @param {string[]} args - The argv tail (`process.argv.slice(2)`).
 * @param {object} [declarations]
 * @param {string[]} [declarations.booleans] - The CLI's own value-less flags (`--major`), the only list it owes
 * @param {string[]} [declarations.multiples] - Value flags that accumulate when repeated (`--where`).
 * @returns {object} `{ _: positionals, ...flags }`, each kebab flag under both spellings
 * @throws {Error} When `--env` is typed ahead of a bare `--`: a refusal, so no verb runs.
 */
function parseArgv(args, declarations = {}) {
  const { booleans = [], multiples = [] } = declarations;
  const row = args.length > 0 && args[0].startsWith('-') ? findVerb(args[0]) : null;
  const line = row !== null && row.paths !== null ? [row.name, ...args.slice(1)] : args;
  const options = declarationsFor(line, [...PATH_SWITCHES, ...booleans], multiples);

  const { values, positionals } = parseArgs({ args: line, options, strict: false, allowPositionals: true });
  const parsed = { _: positionals };

  for (const [key, raw] of Object.entries(values)) {
    // A repeated declaration always answers an array; one occurrence is one value.
    const value = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;

    // Negation names the POSITIVE flag. Last spelling wins: `--secrets --no-secrets` ends false.
    const negated = key.startsWith('no-');
    const name = negated ? key.slice(3) : key;

    parsed[name] = negated ? false : value;
    if (name.includes('-')) parsed[camelCase(name)] = parsed[name];
  }

  // A verb reads its environment at `options.env`, so a typed word there would replace it
  if ('env' in parsed) {
    throw refusal('omega: --env is not a flag: a command reads its environment from the shell and the .env files. Nothing ran.');
  }

  return parsed;
}

module.exports = { parseArgv, declarationsFor };
