/**
 * Shared state file that lets the test command and the running emulator
 * agree on a small set of env vars without coordinated shell flags.
 *
 * Each start of a stack writes its own (stack-file.js), and so does a test command that joins one;
 * the emulator watches it and changes its instance's env (`process.env`) in place, so a synced
 * var is read per call, never cached at load.
 *
 * `{ "env": { "TEST_EXTENDED_MODE": "true" }, "updatedAt": "..." }`, where an empty
 * string means "unset". Why only SYNCED_ENV_KEYS flows through:
 * docs/backend/test-framework.md § Extended Mode.
 */
const jetpack = require('fs-jetpack');
const { stackFile } = require('./stack-file.js');

const TEST_MODE_FILENAME = 'test-mode.json';

// Explicit allowlist of env vars that flow from the test command into the
// running emulator. Add a key here to make it live-syncable; nothing else
// flows through.
const SYNCED_ENV_KEYS = [
  'TEST_EXTENDED_MODE',
];

/**
 * Resolve the absolute path to the test-mode file for a given consumer project.
 *
 * @param {string} projectDir - Consumer project root (the directory that
 *                               contains `firebase.json` / `functions/`).
 * @param {object} [options] - `env`, whose stack is meant, as stackFile takes it.
 * @returns {string} Absolute path to `<projectDir>/.temp/test-mode-<hub port>.json`.
 */
function getTestModeFilePath(projectDir, options) {
  return stackFile(projectDir, TEST_MODE_FILENAME, options);
}

/**
 * Read the current test-mode payload from disk. Tolerant — returns `null`
 * if the file is missing or unreadable, never throws.
 *
 * @param {string} projectDir
 * @param {object} [options] - As getTestModeFilePath takes it.
 * @returns {{ env: Object<string, string>, updatedAt: string } | null}
 */
function readTestMode(projectDir, options) {
  const filePath = getTestModeFilePath(projectDir, options);

  if (!jetpack.exists(filePath)) {
    return null;
  }

  try {
    const data = jetpack.read(filePath, 'json');
    if (!data || typeof data !== 'object') {
      return null;
    }
    return {
      env: (data.env && typeof data.env === 'object') ? data.env : {},
      updatedAt: data.updatedAt || null,
    };
  } catch (e) {
    return null;
  }
}

/**
 * Write the desired env subset to disk. Atomic via fs-jetpack. Creates the
 * `.temp/` directory if missing. Filters input through SYNCED_ENV_KEYS so
 * only allowlisted keys are persisted, even if the caller passes extras.
 *
 * @param {string} projectDir
 * @param {Object<string, string|undefined>} envInput - Map of env vars to sync. An empty or
 *   undefined value is persisted as '' (meaning "unset on receiving side").
 * @param {object} [options] - As getTestModeFilePath takes it.
 * @returns {string} Absolute path of the written file (for logging).
 */
function writeTestMode(projectDir, envInput, options) {
  const filePath = getTestModeFilePath(projectDir, options);
  const env = {};

  for (const key of SYNCED_ENV_KEYS) {
    const v = envInput?.[key];
    env[key] = v == null ? '' : String(v);
  }

  const payload = {
    env,
    updatedAt: new Date().toISOString(),
  };

  jetpack.write(filePath, payload, { atomic: true });

  return filePath;
}

/**
 * Capture the allowlisted subset of an env into a plain object.
 * Convenience for callers that want to write "whatever I currently have".
 *
 * @param {object} [options]
 * @param {object} [options.env] - the env object to read (default `process.env`).
 * @returns {Object<string, string>}
 */
function captureSyncedEnv({ env = process.env } = {}) {
  const out = {};

  for (const key of SYNCED_ENV_KEYS) {
    out[key] = env[key] == null ? '' : String(env[key]);
  }

  return out;
}

/**
 * Apply a `data.env` payload to an env object in place. Used by the watcher
 * inside the emulator process. Returns a list of `{key, was, now}`
 * for any key that actually changed (caller can log these).
 *
 * An empty-string value means "unset": the key is deleted from the env object.
 *
 * @param {{ env: Object<string, string> } | null} data
 * @param {object} [options]
 * @param {object} [options.env] - the env object to change (default `process.env`).
 * @returns {Array<{ key: string, was: string|undefined, now: string|undefined }>}
 */
function applyEnvFromFile(data, { env = process.env } = {}) {
  if (!data || !data.env) {
    return [];
  }

  const changed = [];

  for (const key of SYNCED_ENV_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(data.env, key)) {
      continue;
    }

    const was = env[key];
    const next = data.env[key];

    if (next === '' || next == null) {
      if (was != null) {
        delete env[key];
        changed.push({ key, was, now: undefined });
      }
    } else if (was !== next) {
      env[key] = next;
      changed.push({ key, was, now: next });
    }
  }

  return changed;
}

/**
 * Install the test-mode-file watcher: sync the env vars the start of this stack, or a test
 * command, wrote before this process booted, then watch the file for live changes.
 * Called by omega.initialize() in the test environment, once per env object:
 * a second call on a watched one does nothing, so a reload never stacks listeners.
 *
 * @param {string} projectDir - the consumer project root (the parent of its functions dir).
 * @param {object} logger - where the sync and flip lines go (omega.logger).
 * @param {object} [options]
 * @param {boolean} [options.quiet] - skip the resolved-mode line (per-worker noise under the emulator).
 * @param {object} [options.env] - the env object kept in sync (default `process.env`).
 */
const watched = new WeakSet();
function watchTestMode(projectDir, logger, { quiet = false, env = process.env } = {}) {
  if (watched.has(env)) {
    return;
  }
  watched.add(env);

  // A sync/flip is an EVENT and always says so; the resolved mode only announces
  // itself when not quiet.
  const apply = (word) => {
    const data = readTestMode(projectDir, { env });
    for (const c of applyEnvFromFile(data, { env })) {
      logger.log(`test-mode ${word} ${c.key}: ${c.was || '(unset)'} → ${c.now || '(unset)'}`);
    }
    return data;
  };

  // Loaded here: a live backend never watches. Armed ahead of the first read, so a
  // write between the two is told.
  const { watchFiles } = require('@omega.js/devkit/watch');
  watchFiles({ paths: getTestModeFilePath(projectDir, { env }), quietMs: 0, onChange: () => { apply('flip'); } });

  // Initial sync: any state the test/emulator command wrote before this process booted
  const initial = apply('sync');
  if (!quiet) {
    logger.log(`test-mode resolved TEST_EXTENDED_MODE=${!!env.TEST_EXTENDED_MODE} (file ${initial ? 'present' : 'absent'})`);
  }
}

module.exports = {
  watchTestMode,
  TEST_MODE_FILENAME,
  SYNCED_ENV_KEYS,
  getTestModeFilePath,
  readTestMode,
  writeTestMode,
  captureSyncedEnv,
  applyEnvFromFile,
};
