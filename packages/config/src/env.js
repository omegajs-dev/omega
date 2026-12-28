/**
 * .env cascade: the secrets mirror of the omega.json5 hierarchy.
 *
 * Weakest → strongest: company .env ← brand .env ← target .env ← shell, in levels.js's
 * order on the walk load.js owns. Every level is TWO files, its `.env` and the
 * `.env.<environment>` overlay that wins over it. One fold (foldEnv) reads them for
 * the running process and the shipped artifact alike.
 * The contract: docs/shared/config.md § The .env cascade.
 */

const fs = require('node:fs');
const path = require('node:path');

const { findBrandRoot } = require('./load.js');
const { resolveCompany } = require('./company.js');
const { LEVELS } = require('./levels.js');
const { ENV_SCHEMA, envFileGroups, envSchemaEntry } = require('./env-schema.js');
// The one vocabulary lives with the one environment module; this file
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
 * the `.env.<environment>` overlay that wins over it. A layer with no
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
// first file was read, and a name delivered from it. `file`: what a file level has put
// there since, the only keys reloadEnv may drop and re-read.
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
 * Apply the schema's `deliverAs` renames to a value map, in place: the ONE place the
 * rename lives. The brand-level name (`GOOGLE_ANALYTICS_SECRET_WEB`) becomes the runtime
 * name (`GOOGLE_ANALYTICS_SECRET`). The fold applies it to one level at a time, so a value
 * already under the delivered name in that same level WINS (its explicit answer); the
 * source name is consumed either way.
 *
 * @param {Object<string, string>} values - One level's values, mutated in place.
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

// The levels below the target's own, which every target of a brand reads: a key there
// is asked whether it is this target's. The target's level and the shell hold its keys
// by placement.
const SHARED_LEVELS = LEVELS.slice(0, LEVELS.indexOf('target'));

/**
 * The chain's files by level, weakest first in levels.js's order: each level's `.env`,
 * then its overlay. The framework level holds no `.env`, so it contributes none.
 *
 * @param {{ local: string, brand: string|null, company: string|null }} chain - resolveEnvChain's answer.
 * @param {string} [environment] - The overlay's environment; absent = base files only.
 * @returns {Array<{ level: string, file: string }>}
 */
function chainLevelFiles(chain, environment) {
  // Each level's base .env; resolveEnvChain keys the target level's base by its file key
  const bases = { company: chain.company, brand: chain.brand, target: chain.local };

  return LEVELS.flatMap((level) => envLayerFiles(bases[level], environment).map((file) => ({ level, file })));
}

/**
 * The `.env` files of a project dir's chain by level, weakest first: the one list
 * the fold and every `.env` watcher read. Existence is not checked here.
 *
 * @param {string} startDir - See resolveEnvChain.
 * @param {object} [options] - `env`: names the machine home (default `process.env`).
 * @param {string} [options.environment] - The overlay's environment; absent = base files only.
 * @returns {Array<{ level: string, file: string }>} Absolute paths.
 */
function envLevelFiles(startDir, { environment, env = process.env } = {}) {
  return chainLevelFiles(resolveEnvChain(startDir, { env }), environment);
}

/**
 * The values one `.env` file holds: dotenv's parse with an empty value dropped,
 * because a hand-written `KEY=""` states a key without claiming it. The file is
 * OPEN: a key nothing reads, a retired one included, is a line like any other.
 *
 * @param {string} content - The file's content.
 * @returns {Object<string, string>}
 */
function envFileValues(content) {
  return Object.fromEntries(Object.entries(require('dotenv').parse(content)).filter(([, value]) => value !== ''));
}

/**
 * One level's values as a target receives them, mutated in place: a shared level
 * keeps the declared keys delivered to the target (a key the schema does not know
 * is the consumer's own and rides on), then the renames apply to this level alone.
 *
 * @param {Object<string, string>} values
 * @param {string} level
 * @param {string} [target] - Absent: no filter and no rename.
 * @returns {Object<string, string>} The same map.
 */
function atLevel(values, level, target) {
  if (!target) return values;

  if (SHARED_LEVELS.includes(level)) {
    for (const key of Object.keys(values)) {
      if (envSchemaEntry(key) && !deliveringEntry(key, target)) delete values[key];
    }
  }
  applyDeliverAs(values, target);

  return values;
}

/**
 * The ONE .env fold: the files weakest first, each laid over the last, then the
 * shell when given. Each file is judged at its own level, so the more specific
 * file wins whichever name it states a key under.
 * @param {Array<{ level: string, file: string }>} files - Weakest first; a missing one is skipped.
 * @param {object} [options]
 * @param {string} [options.target] - Target name; absent = no filter and no rename.
 * @param {Object<string, string>} [options.shell] - The strongest level, never filtered; an empty value counts.
 * @returns {{ values: Object<string, string>, sources: Object<string, string>, loaded: string[] }}
 *   `sources` maps each key to its level; `loaded` lists the files read, strongest first.
 */
function foldEnv(files, { target, shell } = {}) {
  const values = {};
  const sources = {};
  const loaded = [];

  const lay = (level, levelValues) => {
    for (const [key, value] of Object.entries(levelValues)) {
      values[key] = value;
      sources[key] = level;
    }
  };

  for (const { level, file } of files) {
    if (!fs.existsSync(file)) continue;

    loaded.unshift(file);
    lay(level, atLevel(envFileValues(fs.readFileSync(file, 'utf8')), level, target));
  }
  if (shell) lay('shell', atLevel({ ...shell }, 'shell', target));

  return { values, sources, loaded };
}

/**
 * Land the fold of some files in an env object, its shell-owned keys as the
 * strongest level. A key already in the object stays: the shell's, or one an
 * earlier load placed. Every other key lands file-owned, except a name delivered
 * from a shell source name, which is the shell's.
 * @param {Array<{ level: string, file: string }>} files - See foldEnv.
 * @param {object} options - `env`: the env object to load into.
 * @param {string} [options.target] - See foldEnv.
 * @returns {string[]} The files read, strongest first.
 */
function landFiles(files, { target, env }) {
  const owned = ownedKeys(env);
  const shell = Object.fromEntries([...owned.shell].filter((key) => key in env).map((key) => [key, env[key]]));
  const { values, sources, loaded } = foldEnv(files, { target, shell });

  for (const [key, value] of Object.entries(values)) {
    if (key in env) continue;

    env[key] = value;
    if (sources[key] === 'shell') {
      owned.shell.add(key);
      owned.file.delete(key);
    } else {
      markFileOwned(env, key);
    }
  }
  // A shell key missing from the fold's values is a source name the rename consumed
  for (const key of Object.keys(shell)) {
    if (!(key in values)) delete env[key];
  }

  return loaded;
}

/**
 * Load the .env cascade of a project dir into an env object, under its shell.
 * @param {string} startDir - See resolveEnvChain.
 * @param {object} [options] - `env`: the env object to load into (default `process.env`).
 * @param {string} [options.target] - Target name ('web', 'desktop', …): filters the shared
 *   levels to its keys and lands the `deliverAs` renames. Without it neither happens.
 * @param {string} [options.environment] - The overlay's environment (default: the running one).
 * @returns {{ chain: { local: string, brand: string|null, company: string|null }, loaded: string[] }}
 */
function loadEnv(startDir, { target, env = process.env, environment = envEnvironment({ env }) } = {}) {
  const chain = resolveEnvChain(startDir, { env });

  return { chain, loaded: landFiles(chainLevelFiles(chain, environment), { target, env }) };
}

/**
 * Load ONE .env file that belongs to no brand (a machine's own settings) into an
 * env object, under its shell: no level above it, no overlay, no filter, no rename.
 * @param {string} file - The file's path; a missing one loads nothing.
 * @param {object} [options] - `env`: the env object to load into (default `process.env`).
 * @returns {{ loaded: string[] }}
 */
function loadEnvFile(file, { env = process.env } = {}) {
  return { loaded: landFiles([{ level: 'target', file }], { env }) };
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
 * Compose the env a target's own artifact ships with: the fold from FILES ONLY, no
 * shell, because a build must produce the same artifact under any terminal.
 * docs/shared/config.md § The env schema, `targets:`.
 * @param {object} options - `env` names only the machine home and the running environment.
 * @param {string} options.targetDir - The target root (its .env is the target level).
 * @param {string} [options.target] - Target name ('backend', 'web', …); left out, every key of
 *   every level, for a value worked out from a key that no target is given.
 * @param {string} [options.environment] - The overlay's environment (default: the running one).
 * @returns {{ values: Object<string, string>, sources: Object<string, string> }}
 *   `sources` maps each key to its level (`company`/`brand`/`target`), for logging by NAME.
 */
function composeTargetEnv({ targetDir, target, env = process.env, environment = envEnvironment({ env }) }) {
  const { values, sources } = foldEnv(envLevelFiles(targetDir, { environment, env }), { target });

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

module.exports = { loadEnv, loadEnvFile, reloadEnv, ENV_ENVIRONMENTS, envEnvironment, resolveEnvChain, envLayerFiles, envLevelFiles, envFileValues, applyDeliverAs, composeTargetEnv, assertEnvReadsBack, envLine, serializeEnv };
