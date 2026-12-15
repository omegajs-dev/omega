/**
 * environment.js: the ONE environment module every OMEGA target answers from.
 *
 * ONE INPUT: `OMEGA_ENVIRONMENT` in the `env` given (the process's own by default), then the
 * baked `this.config.environment`. Never sniff anything else (`app.isPackaged`, `NODE_ENV`, ...).
 * NO DEFAULT: a context with no input throws, because a guessed environment is how a dev
 * build ships as production, silently.
 * This module requires NOTHING: it is bundled into browser artifacts and vendored into
 * @omega.js/client, so a single `node:fs` at the top would break them.
 * Which lane names what: docs/shared/config.md § The environment.
 */

// The ONE environment vocabulary: every `.env.<name>` overlay, every
// `config/omega.<name>.json5` overlay and every framework's environment answer is one of
// these, and nothing anywhere spells a fourth.
const ENV_ENVIRONMENTS = ['development', 'testing', 'production'];

// The ONE input's name, spelled once so every error message and every writer
// reads it from here.
const ENVIRONMENT_VAR = 'OMEGA_ENVIRONMENT';

/**
 * The env object a browser-safe `env` option means: the given one, else the process's own.
 * Asked inside a function, never in a signature: a browser bundle has no `process`.
 * @param {object} [env] - the env object the caller was given.
 * @returns {object|undefined} that object, else `process.env`, else undefined where there is none.
 */
function processEnv(env) {
  return env || (typeof process !== 'undefined' ? process.env : undefined);
}

/**
 * The Node input: the environment variable, when this context has an env at all.
 * @param {object} [env] - the env object to read (default: the process's own).
 * @returns {string|undefined} the raw value.
 */
function fromEnv(env) {
  return processEnv(env)?.[ENVIRONMENT_VAR];
}

/**
 * The browser input: the build fact baked into `OMEGA_BUILD_JSON.config`,
 * reached through the instance the call was made on.
 * @param {object} [context] - the `this` of the call.
 * @returns {string|undefined} the raw value.
 */
function fromBakedConfig(context) {
  return context && context.config ? context.config.environment : undefined;
}

/**
 * The running environment, from the one input.
 *
 * @this {object} [context] - an instance carrying the baked `config`.
 * @param {object} [options]
 * @param {object} [options.env] - the env object to read (default: the process's own).
 * @returns {'development'|'testing'|'production'} exactly one of the three.
 * @throws {Error} when neither input names one of the three.
 */
function getEnvironment({ env } = {}) {
  const value = fromEnv(env) || fromBakedConfig(this);

  if (!ENV_ENVIRONMENTS.includes(value)) {
    // Loud by design: every lane sets the input, so reaching here is a broken
    // lane, and any answer invented here would be wrong somewhere it matters.
    throw new Error(`${ENVIRONMENT_VAR} is not set to one of ${ENV_ENVIRONMENTS.join(' | ')} (got ${value === undefined ? 'nothing' : JSON.stringify(value)}). On Node the lane that boots or builds this target sets it; in a browser context it is the baked OMEGA_BUILD_JSON.config.environment, which every OMEGA build writes.`);
  }

  return value;
}

/**
 * @this {object} [context] - an instance carrying the baked `config`.
 * @param {object} [options] - See getEnvironment.
 * @returns {boolean} true only in development (never in testing).
 */
function isDevelopment(options) {
  return getEnvironment.call(this, options) === 'development';
}

/**
 * @this {object} [context] - an instance carrying the baked `config`.
 * @param {object} [options] - See getEnvironment.
 * @returns {boolean} true only in production, a real positive check.
 */
function isProduction(options) {
  return getEnvironment.call(this, options) === 'production';
}

/**
 * @this {object} [context] - an instance carrying the baked `config`.
 * @param {object} [options] - See getEnvironment.
 * @returns {boolean} true only while a test lane runs this process.
 */
function isTesting(options) {
  return getEnvironment.call(this, options) === 'testing';
}

/**
 * The ONE writer of the one input, so every lane that names an environment
 * spells it the same way and a fourth word is refused at the moment it is
 * written rather than at the moment it is read.
 *
 * @param {string} value - one of the three names.
 * @param {object} [options]
 * @param {object} [options.env] - the env object to write (default: the process's own).
 * @returns {string} the same value, so a caller can name it and pass it on.
 * @throws {Error} when it is not one of the three.
 */
function setEnvironment(value, { env } = {}) {
  if (!ENV_ENVIRONMENTS.includes(value)) {
    throw new Error(`${ENVIRONMENT_VAR} cannot be set to ${value === undefined ? 'nothing' : JSON.stringify(value)}: it is one of ${ENV_ENVIRONMENTS.join(' | ')}.`);
  }

  processEnv(env)[ENVIRONMENT_VAR] = value;

  return value;
}

/**
 * The environment a NODE BUILD LANE is for (desktop's and extension's build modules, at
 * load). The build-mode flag wins over anything inherited, so a production build spawned
 * from a test run still bakes production; else a named value stands, else `development`.
 *
 * It DECIDES and the caller writes it with `setEnvironment()`. The default belongs to a
 * build lane alone: a READER still gets no default at all.
 *
 * @param {boolean} buildMode - The lane's build-mode flag (`build.isBuildMode()`).
 * @param {object} [options] - See getEnvironment.
 * @returns {'development'|'testing'|'production'} the word that lane is for.
 */
function buildLaneEnvironment(buildMode, { env } = {}) {
  return buildMode ? 'production' : (fromEnv(env) || 'development');
}

module.exports = {
  ENV_ENVIRONMENTS,
  ENVIRONMENT_VAR,
  processEnv,
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  setEnvironment,
  buildLaneEnvironment,
};
