/**
 * The per-brand deploy record: one key per target NAME (never its type, so two
 * web targets never share a stamp) under the `deploy` section of
 * `.omega/state.json` (gitignored, per-machine).
 *
 * The manager's testing service reads it to tell "never deployed" (live-URL
 * checks skip) from "deployed but down" (an error), and records a brand with no
 * record whose live URL answers. state.json is shared, one top-level section per
 * kind of fact: this module touches ONLY `deploy` and passes the rest through
 * verbatim.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { writeJson } = require('./write-json.js');
const { findInstallRoot } = require('./local.js');

function stateFile(dir) {
  return path.join(findInstallRoot(dir), '.omega', 'state.json');
}

/**
 * Read the machine state with its `deploy` section resolved (empty when the
 * file or the section is absent).
 *
 * @param {string} file - The state.json path.
 * @returns {Object} The machine state, `deploy` section included.
 */
function loadState(file) {
  const state = jetpack.read(file, 'json') || {};
  state.deploy = state.deploy || {};
  return state;
}

/**
 * Run fn under a best-effort cross-process lock on the records file, so two
 * targets deploying in parallel can't drop each other's record in the
 * read-modify-write. Lock contention waits briefly; a stale lock (owner
 * crashed) is stolen after 5s; on timeout we proceed unlocked — a deploy
 * must never fail over its bookkeeping.
 * @param {string} file - Records file path.
 * @param {function} fn - Critical section.
 * @returns {*} fn's result.
 */
function withStateLock(file, fn) {
  const lockDir = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const deadline = Date.now() + 2000;
  let locked = false;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lockDir);
      locked = true;
      break;
    } catch (e) {
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > 5000) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch (statError) {
        continue; // Lock vanished between mkdir and stat — retry immediately
      }
      // Synchronous 25ms wait (no async surface here by design)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }

  try {
    return fn();
  } finally {
    if (locked) {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  }
}

/**
 * Record a successful deploy for a target.
 *
 * @param {Object} options
 * @param {string} options.dir - Any directory inside the brand (target or root)
 * @param {string} options.target - Target name (web, admin, backend, desktop, …)
 * @param {Object} [options.detail] - Extra fields (method, adopted, …)
 * @returns {Object} The written record
 */
function recordDeploy(options) {
  const file = stateFile(options.dir);
  const key = options.target;

  return withStateLock(file, () => {
    const state = loadState(file);

    state.deploy[key] = { at: new Date().toISOString(), ...(options.detail || {}) };
    writeJson(file, state);

    return state.deploy[key];
  });
}

/**
 * The recorded deploy for a target, null when the brand has never deployed it
 * from this machine (and no manage run has adopted a live site yet).
 *
 * @param {Object} options - { dir, target }
 * @returns {Object|null}
 */
function readDeployRecord(options) {
  const file = stateFile(options.dir);
  // Under the lock, so a read never meets a parallel deploy's half-written file
  const state = withStateLock(file, () => loadState(file));
  return state.deploy[options.target] || null;
}

module.exports = { recordDeploy, readDeployRecord };
