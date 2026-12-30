/**
 * GitHub Actions repo secrets: the one boundary for every framework whose CI needs the
 * brand's `.env` keys. `gh secret` is the only transport (it encrypts locally); without a
 * usable `gh` a publish fails loudly. Which ones may go is stale-secrets.js's answer.
 *
 * Two invariants:
 *   - Values travel on STDIN, never in argv: argv is readable in `ps` and lands
 *     in exec error messages. gh reads stdin whenever `--body` is absent.
 *   - Values are NEVER logged. Only key names appear in output.
 *
 * GitHub never gives a secret's value back, so every publish is unconditional.
 */
const { execFileSync } = require('node:child_process');

const { assertGhReady, gh, ghJson, isNotFound, readRefusal } = require('./github-repo.js');

/** Default exec boundary — execFileSync, injectable everywhere below (tests). */
function defaultExecFn(file, args, options) {
  return execFileSync(file, args, options).toString();
}

/**
 * The argv for one `gh secret` call on one key. The VALUE is deliberately absent:
 * it is delivered on stdin by setActionsSecret.
 *
 * @param {object} options
 * @param {string} options.repo - `owner/name`
 * @param {string} options.key - Secret name
 * @param {string} [options.verb] - `set` (the default) or `delete`
 * @returns {string[]} gh arguments
 */
function buildSecretArgs(options) {
  const { repo, key, verb = 'set' } = options || {};
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`[devkit actions-secrets] repo must be "owner/name", got: ${repo || '(none)'}`);
  }
  if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`[devkit actions-secrets] invalid secret name: ${key || '(none)'}`);
  }
  return ['secret', verb, key, '--repo', repo];
}

/**
 * Set ONE Actions repo secret. The value goes to gh's stdin.
 *
 * @param {object} options
 * @param {string} options.repo - `owner/name`
 * @param {string} options.key - Secret name
 * @param {string} options.value - Secret value (stdin; never logged)
 * @param {function} [options.execFn] - Injectable exec (tests)
 * @param {object} [options.env] - The environment `gh` runs in and is found on (default: process.env)
 */
function setActionsSecret(options) {
  const { repo, key, value, env = process.env } = options || {};
  const execFn = (options || {}).execFn || defaultExecFn;

  execFn('gh', buildSecretArgs({ repo, key }), {
    input: String(value == null ? '' : value),
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
  });
}

// How many characters in a row a line may not share with a secret's value.
const SHARED_RUN = 8;

/** Whether a line gh wrote holds the value it was sent, or a run of it. */
function echoes(line, value) {
  const runs = Array.from({ length: Math.max(0, line.length - SHARED_RUN + 1) }, (_, at) => line.slice(at, at + SHARED_RUN));

  return line.includes(value) || runs.some((run) => value.includes(run));
}

/**
 * Why gh refused a `secret set`: the line of the permission it lacks, else the first line it
 * wrote on stderr. A gh (or a wrapper) may echo its stdin there, so no line holding the value,
 * or a run of it, is read. When the first is one, the first line of the error itself, the
 * command, which names the key alone, stands in.
 * @param {Error} error - What the exec threw.
 * @param {string} secret - The value that was sent.
 * @param {string[]} args - The argv gh ran with.
 * @param {object} [env] - The environment gh ran in (default: process.env).
 * @returns {string}
 */
function refusalReason(error, secret, args, env) {
  const [command] = String(error.message || error).split('\n', 1);
  const lines = String(error.stderr || '').trim().split('\n');
  const safe = lines.filter((line) => !echoes(line, String(secret)));

  const refusal = readRefusal(Object.assign(new Error(command), { stderr: safe.join('\n') }), args, { env });
  if (refusal.refused) return refusal.message;

  return lines[0] && safe[0] === lines[0] ? lines[0] : command;
}

/**
 * Why a gh() call that sent no value failed, on one line: the permission it lacks, else the
 * first line gh wrote.
 * @param {Error} error - What gh() threw.
 * @returns {string}
 */
function ghLine(error) {
  const [line] = (error.refused ? error.message : error.stderr || error.message).split('\n', 1);

  return line;
}

/**
 * The keys a publish or a delete could not do, as the one line an error carries.
 * @param {Array<{ key: string, message: string }>} failed - What either one answered.
 * @returns {string} `KEY: reason; OTHER_KEY: reason`
 */
function failedKeys(failed) {
  return failed.map(({ key, message }) => `${key}: ${message}`).join('; ');
}

/**
 * Publish a whole key → value map as Actions repo secrets. One key's failure
 * does not abort the rest: every key is tried and the failures come back named.
 * @param {object} options
 * @param {string} options.repo - `owner/name`
 * @param {Object<string, string>} options.secrets - key → value
 * @param {function} [options.execFn] - Injectable exec (tests)
 * @param {object} [options.logger] - `{ log, warn, error }` (defaults to console)
 * @param {object} [options.env] - As setActionsSecret takes it
 * @returns {{ published: string[], failed: Array<{ key: string, message: string }> }}
 * @throws {Error} when there is no usable `gh`
 */
function publishActionsSecrets(options) {
  options = options || {};
  const repo = options.repo;
  const secrets = options.secrets || {};
  const execFn = options.execFn || defaultExecFn;
  const logger = options.logger || console;
  const { env } = options;

  const keys = Object.keys(secrets);
  const result = { published: [], failed: [] };
  if (keys.length === 0) return result;

  try {
    assertGhReady({ execFn, env });
  } catch (error) {
    throw new Error(`${error.message}\n  or skip: run deploy with --no-secrets`);
  }

  for (const key of keys) {
    try {
      setActionsSecret({ repo, key, value: secrets[key], execFn, env });
      result.published.push(key);
    } catch (e) {
      const message = refusalReason(e, secrets[key], buildSecretArgs({ repo, key }), env);
      result.failed.push({ key, message });
      logger.error(`Failed to publish secret ${key}: ${message}`);
    }
  }

  return result;
}

/**
 * The names of a repo's Actions secrets, which is all GitHub tells of them.
 * @param {object} options
 * @param {string} options.repo - `owner/name`
 * @param {function} [options.execFn] - Injectable exec (tests)
 * @param {object} [options.env] - As setActionsSecret takes it
 * @returns {string[]}
 * @throws {Error} gh's failure, as gh() throws it: no usable `gh`, no such repo, a sign-in that may not look
 */
function listActionsSecrets({ repo, execFn, env }) {
  const secrets = ghJson(['secret', 'list', '--repo', repo, '--json', 'name'], { execFn, env }) || [];

  return secrets.map(({ name }) => name);
}

/**
 * Delete Actions repo secrets. Every key is tried, and the failures come back named. One that is
 * gone already counts as deleted: two targets that deploy at once can both have found it.
 * @param {object} options
 * @param {string} options.repo - `owner/name`
 * @param {string[]} options.keys - The names, as GitHub lists them
 * @param {function} [options.execFn] - Injectable exec (tests)
 * @param {object} [options.env] - As setActionsSecret takes it
 * @returns {{ deleted: string[], failed: Array<{ key: string, message: string }> }}
 */
function deleteActionsSecrets({ repo, keys, execFn, env }) {
  const result = { deleted: [], failed: [] };

  for (const key of keys) {
    try {
      gh(buildSecretArgs({ repo, key, verb: 'delete' }), { execFn, env });
      result.deleted.push(key);
    } catch (error) {
      if (isNotFound(error)) {
        result.deleted.push(key);
      } else {
        result.failed.push({ key, message: ghLine(error) });
      }
    }
  }

  return result;
}

module.exports = {
  buildSecretArgs,
  setActionsSecret,
  publishActionsSecrets,
  listActionsSecrets,
  deleteActionsSecrets,
  failedKeys,
  ghLine,
};
