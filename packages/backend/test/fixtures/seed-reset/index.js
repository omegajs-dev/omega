/**
 * The functions of the seed reset suite's target: its auth functions answer
 * late, as on a cold machine. on-create runs no event until LATE_MS after its
 * first, and none at all while `silent.txt` stands at the target's root;
 * on-delete runs none until the run's setup has, after the seed, nor while
 * `hold-delete.txt` stands there.
 */
const fs = require('node:fs');
const path = require('node:path');
const omega = require('@omega.js/backend');

// Longer than one 15s try at an account, well under the function's own 60s.
const LATE_MS = 20000;
// This file runs staged, in the target's dist/.
const ROOT = path.join(__dirname, '..');
const at = (name) => path.join(ROOT, name);

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** `fn`, each of its events held until `ready` answers, and dropped when that is false. */
const held = (fn, ready) => new Proxy(fn, {
  apply: async (target, self, args) => (await ready() ? Reflect.apply(target, self, args) : undefined),
});

async function createReady() {
  if (fs.existsSync(at('silent.txt'))) return false;

  // Each event runs in a worker of its own, so the first one's time is a file's.
  fs.closeSync(fs.openSync(at('first-create.txt'), 'a'));
  const { birthtimeMs } = fs.statSync(at('first-create.txt'));
  await sleep(birthtimeMs + LATE_MS - Date.now());
  return true;
}

async function deleteReady() {
  while (!fs.existsSync(at('seeded.txt')) || fs.existsSync(at('hold-delete.txt'))) await sleep(100);
  return true;
}

omega.initialize({});

module.exports = {
  ...omega.functions,
  omega_authOnCreate: held(omega.functions.omega_authOnCreate, createReady),
  omega_authOnDelete: held(omega.functions.omega_authOnDelete, deleteReady),
};
