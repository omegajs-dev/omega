/**
 * The ONE env reader: every framework read of a brand-supplied key goes through here,
 * never `process.env`, and the key must be in @omega.js/config's `ENV_SCHEMA`.
 * `envReader({ env })` is the same reader over another env object.
 *
 * Runtime/platform vars are NOT in the schema and never come through here:
 * `FIREBASE_CONFIG`, `FUNCTIONS_EMULATOR`, the `OMEGA_*_PORT` map and the like.
 *
 * Values are never printed. Errors name the KEY and the fix. The contract, and the
 * `.env.<environment>` overlays: docs/backend/index.md.
 */
const { envSchemaEntry, baseMissingKeys, missingConfigKeys } = require('@omega.js/config');
const { getEnvironment } = require('@omega.js/config/environment');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

/** How a missing key gets fixed, by who is supposed to provide it. */
function remedy(entry) {
  return entry && typeof entry.generated === 'function'
    ? 'Run `npx omega manage` at the brand root (it mints the key), then redeploy the backend.'
    : 'Add it to the brand .env, then redeploy: every backend verb composes dist/.env from the cascade.';
}

/**
 * The resolved value of a declared env key: the cascade's value, else the
 * schema's static default, else undefined. An empty string reads as absent — a
 * key set to nothing is not set.
 *
 * @param {string} name - The env var name.
 * @param {object} [options]
 * @param {object} [options.env] - The env object to read (default `process.env`), here and below.
 * @returns {string|undefined} The value.
 * @throws {Error} UnknownEnvKeyError when the schema does not declare `name`.
 */
function get(name, { env = process.env } = {}) {
  const entry = envSchemaEntry(name);

  if (!entry) {
    // Programmer error, not configuration: reading an undeclared key can only
    // ever return undefined, so it fails at the read instead of at the symptom
    const error = new Error(`${name} is not declared in the env schema (@omega.js/config's env-schema.js) — declare it there, or read a runtime var directly.`);
    error.name = 'UnknownEnvKeyError';
    throw error;
  }

  return env[name] || entry.default;
}

/**
 * Whether a declared env key resolves to a value — the switch every optional
 * provider gates on (`env.has('SENDGRID_API_KEY')`).
 *
 * @param {string} name - The env var name.
 * @param {object} [options] - See get().
 * @returns {boolean} True when the key resolves to a non-empty value.
 */
function has(name, options) {
  return !!get(name, options);
}

/**
 * The value of a key the caller cannot proceed without.
 *
 * @param {string} name - The env var name.
 * @param {object} [options] - See get().
 * @returns {string} The value.
 * @throws {Error} MissingEnvKeyError (code 500) naming the key and the fix.
 */
function require_(name, options) {
  const value = get(name, options);
  if (value) { return value; }

  const entry = envSchemaEntry(name);
  // A missing key is the server's misconfiguration, never the caller's input
  const error = errorWithCode(`${name} is missing from the .env cascade: ${entry.description} ${remedy(entry)}`, 500);
  error.name = 'MissingEnvKeyError';
  throw error;
}

/**
 * Validate every key this target refuses to run without, in ONE pass — the
 * boot guard. Missing keys are reported together: a brand fixes its .env
 * once, not once per restart.
 *
 * @param {string} [target] - The target whose required keys to check.
 * @param {object} [options] - See get().
 * @throws {Error} MissingEnvKeysError (code 500) listing every missing key.
 */
function assertRequired(target = 'backend', { env = process.env } = {}) {
  const missing = baseMissingKeys(env, { target, verb: 'start' }).map((row) => row.key);
  if (missing.length === 0) { return; }

  const lines = missing.map((name) => `  - ${name}: ${envSchemaEntry(name).description}`);
  const error = errorWithCode(
    `${missing.length} required env ${missing.length === 1 ? 'key is' : 'keys are'} missing from the .env cascade:\n${lines.join('\n')}\n`
    + `${remedy(envSchemaEntry(missing[0]))}`,
    500,
  );
  error.name = 'MissingEnvKeysError';
  error.keys = missing;
  throw error;
}

/**
 * Validate every key this brand's OWN config or another key made mandatory (the schema's
 * `requiredWhen` and `requiredBeside`): a reCAPTCHA site key with no secret half 403s every
 * protected POST. The caller in index.js decides the cost: production refuses, everything
 * else warns. Misses name the BRAND-LEVEL key, the name a human puts in the .env.
 * @param {object} config - The resolved omega.json5 config.
 * @param {string} [target] - The target whose rules to check.
 * @param {object} [options] - See get().
 * @throws {Error} MissingConditionalEnvKeysError (code 500) naming every key
 *   and the config path or the key that made it mandatory.
 */
function assertRules(config, target = 'backend', { env = process.env } = {}) {
  // What every brand owes is assertRequired's above, and reporting a key twice
  // in one boot would just be noise: this is what THIS config adds.
  const missing = missingConfigKeys(config, env, { target, verb: 'start' });
  if (missing.length === 0) { return; }

  const named = missing.map((row) => row.text).join(', ');
  const error = errorWithCode(
    `${missing.length} env ${missing.length === 1 ? 'key this brand\'s config requires is' : 'keys this brand\'s config requires are'} missing from the .env cascade: ${named}. `
    + `${remedy(envSchemaEntry(missing[0].key))}`,
    500,
  );
  error.name = 'MissingConditionalEnvKeysError';
  error.keys = missing.map((row) => row.key);
  throw error;
}

/**
 * Whether a boot that FAILED assertRequired() may warn and continue instead
 * of refusing. Exactly one lane qualifies: a process with no consumer
 * omega.json5 is the framework booting itself, where no manage run minted keys.
 * Anything shaped like a brand refuses in EVERY environment, development
 * included: the key is one `npx omega manage` away. The self-test fixture IS
 * brand-shaped, so its required keys are seeded (ensureFixtureEnv in
 * cli/commands/test-self.js).
 * @param {object} context
 * @param {boolean} context.hasConsumerConfig - Whether a consumer omega.json5 resolved.
 * @returns {boolean} True when the fault is advisory.
 */
function guardIsAdvisory({ hasConsumerConfig }) {
  return !hasConsumerConfig;
}

/**
 * The reader over ONE env object: the calls above, each answering from it.
 * `omega.env` is the one over the env its instance was booted with.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The env object to read (default `process.env`).
 * @returns {object} { getEnvironment, get, has, require, assertRequired, assertRules }
 */
function envReader({ env = process.env } = {}) {
  return {
    getEnvironment: () => getEnvironment({ env }),
    get: (name) => get(name, { env }),
    has: (name) => has(name, { env }),
    require: (name) => require_(name, { env }),
    assertRequired: (target) => assertRequired(target, { env }),
    assertRules: (config, target) => assertRules(config, target, { env }),
  };
}

/**
 * The env object an instance was booted with, for code that holds the instance
 * and reads a variable live. Never log it: it carries every secret.
 *
 * @param {object} [omega] - The instance; with none, or before its boot, `process.env`.
 * @returns {object} The env object.
 */
function instanceEnv(omega) {
  return omega?.options?.env || process.env;
}

module.exports = {
  // @omega.js/config's own `getEnvironment()`, re-exported because the provider
  // libraries read the environment through this reader and hold no Omega handle
  getEnvironment,
  get,
  has,
  require: require_,
  assertRequired,
  assertRules,
  guardIsAdvisory,
  envReader,
  instanceEnv,
};
