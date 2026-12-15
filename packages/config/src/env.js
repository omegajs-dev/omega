/**
 * .env cascade: the secrets mirror of the omega.json5 hierarchy.
 *
 * Weakest → strongest: company .env ← brand .env ← local .env ← shell, on the walk
 * load.js owns. Every layer is TWO files, its `.env` and the `.env.<environment>` overlay
 * that wins over it, and only the RUNNING environment's overlay is ever read.
 *
 * Secrets are DEFINED once at their source level and RESOLVED here. Only a target that
 * physically ships an env file gets one materialized (composeTargetEnv below).
 * The contract: docs/shared/config.md § The .env cascade.
 */

const fs = require('node:fs');
const path = require('node:path');

const { findBrandRoot } = require('./load.js');
const { resolveCompany } = require('./company.js');
const { ENV_SCHEMA, envFileGroups, envSchemaEntry } = require('./env-schema.js');
// The one vocabulary lives with the one environment module (#817); this file
// re-exports it so the .env overlay names and the runtime answer stay one list.
const { ENV_ENVIRONMENTS } = require('./environment.js');

// The env file's one name, devkit's.
const { ENV_FILE } = require('@omega.js/devkit/env-file');

/**
 * The AMBIENT environment answer: the sniff a lane runs ONCE to decide what to set, and
 * the default overlay selection. It is the PRODUCER of `OMEGA_ENVIRONMENT`, never a
 * second reader of it (`environment.js` is the reader), so a value already set wins.
 *
 * The final `else` is PRODUCTION on purpose: a deployed Cloud Function has no
 * FUNCTIONS_EMULATOR and often no ENVIRONMENT var, so "no signal" IS the normal
 * production state. Defaulting to development would make every deployed function skip
 * real side effects (emails/analytics/webhooks).
 * @param {object} [options] - `env`: the env object to read (default `process.env`).
 * @returns {'testing'|'production'|'development'} The environment.
 */
function envEnvironment({ env = process.env } = {}) {
  // The one input, when a lane already named it.
  if (ENV_ENVIRONMENTS.includes(env.OMEGA_ENVIRONMENT)) {
    return env.OMEGA_ENVIRONMENT;
  }
  if (env.ENVIRONMENT === 'production') {
    return 'production';
  } else if (
    env.ENVIRONMENT === 'development'
    || env.FUNCTIONS_EMULATOR === true
    || env.FUNCTIONS_EMULATOR === 'true'
    || env.TERM_PROGRAM === 'Apple_Terminal'
    || env.TERM_PROGRAM === 'vscode'
  ) {
    return 'development';
  } else {
    return 'production';
  }
}

/**
 * The files ONE layer of the chain contributes, WEAKEST first: its `.env`, then
 * the `.env.<environment>` overlay that wins over it (#586). A layer with no
 * path contributes nothing; existence is not checked here.
 *
 * @param {string|null} envPath - The layer's base .env path.
 * @param {string} [environment] - The running environment; absent = base only.
 * @returns {string[]} Absolute paths, weakest first.
 */
function envLayerFiles(envPath, environment) {
  if (!envPath) return [];

  return environment ? [envPath, `${envPath}.${environment}`] : [envPath];
}

/**
 * Resolve the .env chain for a project dir, strongest file first.
 *
 * `startDir` is the dir whose .env is the local layer — the project root for
 * web/desktop/extension, the functions dir for a backend (its .env rides
 * the deploy artifact). Brand discovery normalizes a target subdir (functions/,
 * dist/) → target root, same as the config loader.
 * @param {string} startDir
 * @param {object} [options] - `env`: the env object that names the machine home (default `process.env`).
 * @returns {{ local: string, brand: string|null, company: string|null }}
 *   Absolute .env paths (existence not checked here).
 */
function resolveEnvChain(startDir, { env = process.env } = {}) {
  const targetDir = path.resolve(startDir);
  const brandRoot = findBrandRoot(targetDir);
  // The company is named by the BRAND's config; when startDir IS a brand root, its own
  // config names it. The layer's `.env` path is named whether or not it exists, because
  // the `.env.<environment>` overlay derives from it: a company that ships only an
  // overlay still layers.
  const company = resolveCompany(brandRoot || targetDir, undefined, { env });

  return {
    local: path.join(targetDir, ENV_FILE),
    brand: brandRoot ? path.join(brandRoot, ENV_FILE) : null,
    company: company.dir ? path.join(company.dir, ENV_FILE) : null,
  };
}

// Key OWNERSHIP per env object, remembered because presence cannot answer it: after a boot
// load EVERY key is "already set". `shell`, forever: what the object carried BEFORE its
// first file was read. `file`: what a file layer has put there since, the only keys
// reloadEnv may drop and re-read.
const ownership = new WeakMap();

/**
 * One env object's ownership record. The first ask fixes its `shell` set: no
 * file was read into it yet, so whatever it carries came from outside.
 *
 * @param {object} env
 * @returns {{ shell: Set<string>, file: Set<string> }}
 */
function ownedKeys(env) {
  if (!ownership.has(env)) ownership.set(env, { shell: new Set(Object.keys(env)), file: new Set() });

  return ownership.get(env);
}

/**
 * Record a key a file layer just delivered into an env object.
 *
 * A key the shell brought stays shell-owned even if something deleted it and a
 * file layer then supplied it: reloadEnv must never rewrite one.
 *
 * @param {object} env
 * @param {string} key
 */
function markFileOwned(env, key) {
  const owned = ownedKeys(env);
  if (!owned.shell.has(key)) owned.file.add(key);
}

/**
 * Load an ordered list of .env files (strongest first) with dotenv's no-override
 * semantics: keys already in the env object always win, so load order = precedence.
 * A null or missing entry skips silently.
 * One rule on top of plain dotenv: a file layer's EMPTY value (`KEY=""`) never claims the
 * key, so a placeholder can't shadow a real value from another layer. Only the shell can
 * deliberately set a key to empty.
 * @param {Array<string|null>} envPaths
 * @param {object} [options] - `env`: the env object to load into (default `process.env`).
 * @returns {string[]} The files that existed and were loaded.
 */
function loadEnvChain(envPaths, { env = process.env } = {}) {
  // Asked before any file is read, so the shell-owned set is fixed first
  ownedKeys(env);

  const loaded = [];

  for (const envPath of envPaths) {
    if (!envPath || !fs.existsSync(envPath)) continue;

    const parsed = parseEnvFile(envPath);
    for (const [key, value] of Object.entries(parsed)) {
      if (value === '' || key in env) continue;
      env[key] = value;
      markFileOwned(env, key);
    }

    loaded.push(envPath);
  }

  return loaded;
}

/**
 * Load the .env cascade for a list of LAYER ROOTS, strongest root first: each
 * root's `.env` plus the `.env.<environment>` overlay that wins over it. The
 * known-layers counterpart of loadEnv, for a walk that already knows its chain.
 *
 * @param {Array<string|null>} roots - Layer roots, strongest first; a null root skips.
 * @param {object} [options]
 * @param {object} [options.env] - The env object to load into (default `process.env`).
 * @param {string} [options.environment] - The environment whose overlay applies
 *   (defaults to the running one).
 * @returns {string[]} The files that existed and were loaded.
 */
function loadEnvRoots(roots, { env = process.env, environment = envEnvironment({ env }) } = {}) {
  // Strongest first, so a layer's overlay is offered before its own base
  return loadEnvChain(roots.flatMap((root) => envLayerFiles(root && path.join(root, ENV_FILE), environment).reverse()), { env });
}

/**
 * Apply the schema's `deliverAs` renames to a value map, in place: the ONE place the
 * rename lives. The brand-level name (`GOOGLE_ANALYTICS_SECRET_WEB`) becomes the runtime
 * name (`GOOGLE_ANALYTICS_SECRET`). A value already sitting under the delivered name WINS
 * (the shell, or a human's explicit answer); the source name is consumed either way.
 *
 * @param {Object<string, string>} values - Mutated in place (a parsed layer, or an env object).
 * @param {string} target - Target name ('backend', 'web', …).
 * @returns {string[]} The delivered names that were set.
 */
function applyDeliverAs(values, target) {
  const delivered = [];

  for (const entry of ENV_SCHEMA) {
    if (!entry.deliverAs || !entry.targets.includes(target)) continue;

    const value = values[entry.name];
    delete values[entry.name];
    if (!value) continue;
    if (values[entry.deliverAs]) continue;

    values[entry.deliverAs] = value;
    delivered.push(entry.deliverAs);
  }

  return delivered;
}

/**
 * Resolve + load the full .env cascade for a project dir: shell > local > brand >
 * company, each layer's `.env.<environment>` overlay winning over its own `.env`.
 *
 * @param {string} startDir - See resolveEnvChain.
 * @param {object} [options] - `env`: the env object to load into (default `process.env`).
 * @param {string} [options.target] - Target name ('web', 'desktop', …): lands the schema's
 *   `deliverAs` renames in that object too. Without it nothing is renamed.
 * @param {string} [options.environment] - The environment whose overlay applies
 *   (defaults to the running one).
 * @returns {{ chain: { local: string, brand: string|null, company: string|null }, loaded: string[] }}
 */
function loadEnv(startDir, { target, env = process.env, environment = envEnvironment({ env }) } = {}) {
  const chain = resolveEnvChain(startDir, { env });
  // Strongest first, so a layer's overlay is offered before its own base
  const files = ['local', 'brand', 'company']
    .flatMap((layer) => envLayerFiles(chain[layer], environment).reverse());
  const loaded = loadEnvChain(files, { env });
  // A delivered name INHERITS its source key's ownership, so it is normally file-owned and
  // an edited source value reaches it. But the rename CONSUMES the source key: once the
  // shell exported that name, the delivered one is the only place the shell's value still
  // lives, and calling it file-owned would let a reload drop it.
  if (target) {
    const owned = ownedKeys(env);
    const shellSourced = new Set(ENV_SCHEMA
      .filter((entry) => entry.deliverAs && entry.targets.includes(target) && owned.shell.has(entry.name))
      .map((entry) => entry.deliverAs));

    for (const key of applyDeliverAs(env, target)) {
      // Inheritance is the whole answer, so a shell-sourced delivery also CLEARS
      // a file-owned mark an earlier load left on that name
      if (shellSourced.has(key)) owned.file.delete(key);
      else markFileOwned(env, key);
    }
  }
  return { chain, loaded };
}

/**
 * Re-read the .env cascade for a project dir so EDITED file values land. loadEnv alone
 * cannot: its no-override rule skips the key the boot load put there. So this DROPS every
 * file-owned key first, never one the shell brought, then runs the same load. It re-reads
 * only the chain it is GIVEN: an env object that took several keeps the reloaded one's.
 *
 * @param {string} startDir - See resolveEnvChain.
 * @param {object} [options] - See loadEnv, `env` included.
 * @param {string} [options.target] - Target name ('web', 'desktop', …).
 * @param {string} [options.environment] - The environment whose overlay applies.
 * @returns {{ chain: { local: string, brand: string|null, company: string|null }, loaded: string[] }}
 */
function reloadEnv(startDir, { target, env = process.env, environment = envEnvironment({ env }) } = {}) {
  const owned = ownedKeys(env);
  for (const key of owned.file) delete env[key];
  owned.file.clear();

  return loadEnv(startDir, { target, env, environment });
}

/**
 * Parse one .env file into a plain map. Missing files read as empty.
 *
 * The layer is OPEN: an .env may carry keys outside omega, so a key nothing
 * reads (a retired one included) is simply unread. `omega migrate` names those.
 *
 * @param {string|null} envPath
 * @returns {Object<string, string>} Parsed key → value.
 */
function parseEnvFile(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return {};

  return require('dotenv').parse(fs.readFileSync(envPath, 'utf8'));
}

/**
 * The schema entry that DELIVERS `key` to `target`, if any — an exact name
 * first, then the dynamic families' patterns (`envSchemaEntry`'s order). A key
 * is delivered only when its entry names the target AND its group renders into
 * a real file: the `file: false` groups are the backend's own resolution lanes
 * (config at boot, the developer's shell), never something a brand hands down.
 *
 * @param {string} key - The env var name in the brand/company layer.
 * @param {string} target - Target name ('backend', 'web', …).
 * @returns {object|undefined} The entry, or undefined when the key stays home.
 */
function deliveringEntry(key, target) {
  const fileGroups = new Set(envFileGroups().map((group) => group.id));
  const claims = (entry) => entry.targets.includes(target) && fileGroups.has(entry.group);

  return ENV_SCHEMA.find((entry) => entry.name === key && claims(entry))
    || ENV_SCHEMA.find((entry) => entry.match instanceof RegExp && entry.match.test(key) && claims(entry));
}

/**
 * Compose the env a target's own artifact ships with, from FILES ONLY: no value comes from
 * `env`, because a build must produce the same artifact under any shell. The env schema
 * filters the two brand-side layers, `deliverAs` renames in EVERY layer, and an empty value
 * never claims a key: docs/shared/config.md § The env schema, `targets:`.
 * @param {object} options - `env` names only the machine home and the running environment.
 * @param {string} options.targetDir - The target root (its .env is the local layer).
 * @param {string} options.target - Target name ('backend', 'web', …).
 * @param {string} [options.environment] - The overlay's environment (default: the running one).
 * @returns {{ values: Object<string, string>, sources: Object<string, string> }}
 *   `sources` maps each key to its layer (`company`/`brand`/`target`), for logging by NAME.
 */
function composeTargetEnv({ targetDir, target, env = process.env, environment = envEnvironment({ env }) }) {
  const chain = resolveEnvChain(targetDir, { env });
  const values = {};
  const sources = {};

  const deliver = (key, value, layer) => {
    if (!value) return;
    values[key] = value;
    sources[key] = layer;
  };

  // Weakest first — each file overwrites what the ones below it delivered, and
  // a layer's overlay sits directly above its own base
  const files = [
    ...envLayerFiles(chain.company, environment).map((file) => ({ file, layer: 'company', filtered: true })),
    ...envLayerFiles(chain.brand, environment).map((file) => ({ file, layer: 'brand', filtered: true })),
    // The TARGET layer passes through unfiltered: placement IS the targeting
    ...envLayerFiles(chain.local, environment).map((file) => ({ file, layer: 'target', filtered: false })),
  ];

  for (const { file, layer, filtered } of files) {
    const claimed = {};
    for (const [key, value] of Object.entries(parseEnvFile(file))) {
      // The filter is on DECLARED keys: an entry that does not name this target keeps its
      // key home. A key the schema knows nothing about is the CONSUMER's own, names no
      // target to be judged by, and rides down to every target.
      if (filtered && envSchemaEntry(key) && !deliveringEntry(key, target)) continue;
      claimed[key] = value;
    }

    applyDeliverAs(claimed, target);
    for (const [key, value] of Object.entries(claimed)) {
      deliver(key, value, layer);
    }
  }

  return { values, sources };
}

/**
 * Throw unless dotenv reads every given value back from `content` exactly as
 * given. The error names the keys, never a value.
 *
 * @param {string} content - .env content holding the written lines.
 * @param {Object<string, string>} values - The values those lines must carry.
 */
function assertEnvReadsBack(content, values) {
  const parsed = require('dotenv').parse(content);
  const changed = Object.keys(values).filter((key) => parsed[key] !== String(values[key]));
  if (changed.length === 0) return;

  throw new Error(`.env: the value of ${changed.join(', ')} would not read back unchanged from KEY="value" (dotenv expands a literal \\n or \\r, a quote followed by # ends the value, and a trailing backslash can run into the next line)`);
}

/**
 * Serialize one value as a double-quoted .env line, the serializer SSOT every
 * writeback rides. The value goes in raw (dotenv reads `"`, `\`, `'`, `#` back
 * unchanged); a real newline or carriage return becomes `\n` / `\r`, which
 * dotenv expands back. A value dotenv would read back changed, such as a
 * literal backslash-n or backslash-r, throws naming the key only.
 *
 * @param {string} key - Env var name.
 * @param {string} value - Value to serialize.
 * @returns {string} `KEY="value"`.
 */
function envLine(key, value) {
  const raw = String(value).replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  const line = `${key}="${raw}"`;
  assertEnvReadsBack(line, { [key]: value });

  return line;
}

/**
 * Serialize composed values as .env content, one envLine per key. The whole
 * file is judged too: a value ending in a backslash can carry dotenv's read
 * into the next line, which no single line shows.
 *
 * @param {Object<string, string>} values
 * @returns {string} The file content, newline-terminated.
 */
function serializeEnv(values) {
  const lines = Object.entries(values).map(([key, value]) => envLine(key, value));
  const content = `${lines.join('\n')}\n`;
  assertEnvReadsBack(content, values);

  return content;
}

module.exports = { loadEnv, reloadEnv, ENV_ENVIRONMENTS, envEnvironment, resolveEnvChain, envLayerFiles, loadEnvChain, loadEnvRoots, applyDeliverAs, composeTargetEnv, assertEnvReadsBack, envLine, serializeEnv };
