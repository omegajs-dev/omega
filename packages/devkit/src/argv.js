/**
 * The ONE argv parse behind every OMEGA CLI: node's `util.parseArgs` under the value
 * rule. A value-less flag (`--yes`, SHARED_SWITCHES, one a CLI declares, a path-taking
 * verb's `paths.switches`, a `--no-<x>`) reads `=true` as given and refuses any other value;
 * every other flag takes its `=value`, else the next token not led by `-`, else `true`.
 * A kebab flag lands under its camel spelling too, `--no-<x>` is `<x>` set
 * false, and a repeated flag overwrites unless declared a multiple, one
 * occurrence of which stays a string. Positionals come back at `_`.
 * Stdlib plus its siblings: a vendored module pushes no dependency onto its hosts.
 */

const { parseArgs } = require('node:util');
const { VERBS, findVerb } = require('./verbs.js');
const { refusal } = require('./scaffold-guard.js');
const { camelCase } = require('./camel-case.js');

// The value-less flags of every verb that takes paths, declared for every CLI:
// one read as taking a value would swallow the path after it.
const PATH_SWITCHES = VERBS.flatMap((row) => (row.paths === null ? [] : row.paths.switches));

// The other value-less flags more than one CLI reads, declared for every CLI: a flag two
// of them would declare belongs here, so a brand root and a target read one line alike.
const SHARED_SWITCHES = ['dry-run', 'major', 'force-fresh', 'direct', 'secrets', 'local', 'https', 'strict'];

// What `--yes` sets on a run's environment, so every command the run starts inherits it.
const YES_ENV = 'OMEGA_YES';

/**
 * Approve the run's yes/no questions when `--yes` was typed, and ask them when `--no-yes` was,
 * whatever the shell holds (docs/devkit/index.md § Questions and --yes).
 * @param {object} options - The parsed command line.
 * @param {object} env - The run's environment, set in place.
 */
function approveQuestions(options, env) {
  if (options.yes === true) env[YES_ENV] = '1';
  if (options.yes === false) delete env[YES_ENV];
}

/**
 * The options map for THIS line: the declarations, `--yes`, plus every flag the
 * value rule says carries a value. A clustered short (`-abc`) declares nothing
 * and stays boolean, and so does a `--no-<x>` negation.
 */
function declarationsFor(args, booleans, multiples) {
  const options = { yes: { type: 'boolean' } };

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
 * @param {string[]} [declarations.booleans] - The value-less flags the CLI alone reads (`--seed`), the only list it owes
 * @param {string[]} [declarations.multiples] - Value flags that accumulate when repeated (`--where`).
 * @returns {object} `{ _: positionals, ...flags }`, each kebab flag under both spellings
 * @throws {Error} When `--env`, or a value on a value-less flag, is typed ahead of a bare `--`: a refusal, so no verb runs.
 */
function parseArgv(args, declarations = {}) {
  const { booleans = [], multiples = [] } = declarations;
  const row = args.length > 0 && args[0].startsWith('-') ? findVerb(args[0]) : null;
  const line = row !== null && row.paths !== null ? [row.name, ...args.slice(1)] : args;
  const options = declarationsFor(line, [...SHARED_SWITCHES, ...PATH_SWITCHES, ...booleans], multiples);

  const { values, positionals, tokens } = parseArgs({ args: line, options, strict: false, allowPositionals: true, tokens: true });
  const parsed = { _: positionals };
  const valueLess = (name) => options[name]?.type === 'boolean';

  // Every occurrence, not the last one alone: a value is never dropped in silence
  for (const { kind, name, rawName, value } of tokens) {
    if (kind !== 'option' || !valueLess(name) || value === undefined || value === 'true') continue;
    const off = name.startsWith('no-') ? '' : `, or --no-${name} to turn it off`;
    throw refusal(`omega: ${rawName} takes no value, got "${value}": type ${rawName} alone${off}. Nothing ran.`);
  }

  for (const [key, raw] of Object.entries(values)) {
    // A repeated declaration always answers an array; one occurrence is one value.
    const typed = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    const value = valueLess(key) ? true : typed;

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

module.exports = { parseArgv, declarationsFor, approveQuestions, SHARED_SWITCHES, YES_ENV };
