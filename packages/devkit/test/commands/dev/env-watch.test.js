/**
 * env-watch RELOAD tests: what a fired reload changes in the env it was handed, or
 * in process.env with none. Which files are watched is pinned by the per-framework
 * suites (web `commands/dev/env-watch`, desktop/extension `build/commands/dev/env-watch`).
 *
 * Ownership of a key is REMEMBERED (the key set an env carried before the first
 * file read into it), never inferred from presence, so a case's shell key is in its
 * env before anything reads a `.env` into that env.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, changedEnvNames, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadEnv } = require('@omega.js/config');
const { watchEnvChain } = require('../../../src/env-watch.js');

// Short enough to keep the case fast, long enough to still collapse the write
// burst the fixture itself makes.
const DEBOUNCE_MS = 20;

// A case waits on the reload itself (the watcher's `log`). macOS starts the fs.watch stream on
// another thread and never tells of a write before it is live, so the fixture re-applies its
// idempotent write every RETRY_MS until the watcher reports. A busy Mac reports many seconds
// late: the ceiling only keeps a dead watcher from hanging the run.
const RETRY_MS = 100;
const RELOAD_CEILING_MS = SPAWN_TIMEOUT;

/**
 * A standalone target dir with a `.env`: the smallest chain that reloads
 * (nothing above it, so nothing else can claim a key).
 */
function targetFixture(contents) {
  const root = mkTmp('devkit-env-watch-');

  fs.writeFileSync(path.join(root, '.env'), contents);

  return root;
}

/**
 * Arm a watcher, on the env `options` carries or on none, apply `mutate`
 * (idempotent), and resolve once the watcher has reloaded. The watcher closes
 * here, before the case returns.
 */
async function afterReload(root, mutate, options = {}) {
  let reloaded = false;
  let onReload = () => {};
  const watcher = watchEnvChain({ projectDir: root, debounceMs: DEBOUNCE_MS, log: () => { reloaded = true; onReload(); }, ...options });

  try {
    const deadline = Date.now() + RELOAD_CEILING_MS;
    while (!reloaded && Date.now() < deadline) {
      mutate();
      await new Promise((resolve) => {
        onReload = resolve;
        setTimeout(resolve, RETRY_MS);
      });
    }
  } finally {
    watcher.close();
  }
}

describe('env-watch', () => {
  test('a NEW key lands in the env it was handed after the debounce, and process.env stays as it was', async () => {
    const env = ownEnv(['OMEGA_ENV_WATCH_NEW', 'OMEGA_ENV_WATCH_SEED']);
    const before = { ...process.env };
    const root = targetFixture('OMEGA_ENV_WATCH_SEED="seed"\n');

    await afterReload(root, () => {
      fs.writeFileSync(path.join(root, '.env'), 'OMEGA_ENV_WATCH_SEED="seed"\nOMEGA_ENV_WATCH_NEW="landed"\n');
    }, { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_NEW, 'landed', 'a key the env did not already carry is claimed by the reload');
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('with no env handed to it, a NEW key lands in process.env', async () => {
    // A name of this case's own, in this file's own process: nothing to put back
    const key = `OMEGA_ENV_WATCH_PROCESS_${process.pid}`;
    const root = targetFixture('');
    assert.strictEqual(key in process.env, false, 'the key must not exist before the reload, or the case proves nothing');

    await afterReload(root, () => {
      fs.writeFileSync(path.join(root, '.env'), `${key}="landed"\n`);
    });

    assert.strictEqual(process.env[key], 'landed');
  });

  test('an EDITED value lands: the file layer owns the key, so the reload rewrites it', async () => {
    const env = ownEnv(['OMEGA_ENV_WATCH_EDITED']);
    const root = targetFixture('OMEGA_ENV_WATCH_EDITED="original"\n');

    // The boot load: what every dev lane's CLI/gulp start already did, and what
    // puts the key in the env (as a FILE-owned key) in the first place.
    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_EDITED, 'original', 'the boot load must have claimed the key, or the case proves nothing');

    await afterReload(root, () => {
      fs.writeFileSync(path.join(root, '.env'), 'OMEGA_ENV_WATCH_EDITED="edited"\n');
    }, { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_EDITED, 'edited', 'a file layer owns what it loaded, so the reload drops it and re-reads the edit');
  });

  test('a SHELL-set key survives an edited file value untouched', async () => {
    const env = ownEnv({ OMEGA_ENV_WATCH_SHELL: 'shell' });
    const root = targetFixture('OMEGA_ENV_WATCH_SHELL="from-file"\n');

    // The boot load: the file loses to the shell, the same no-override rule that
    // has always made an exported value win.
    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_SHELL, 'shell', 'the shell must still win at boot, or the case proves nothing');

    await afterReload(root, () => {
      fs.writeFileSync(path.join(root, '.env'), 'OMEGA_ENV_WATCH_SHELL="edited-in-file"\n');
    }, { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_SHELL, 'shell', 'the reload rewrites only file-owned keys: the shell owns this one forever');
  });

  test('a key DROPPED from the file is dropped from the env', async () => {
    const env = ownEnv(['OMEGA_ENV_WATCH_REMOVED', 'OMEGA_ENV_WATCH_KEPT']);
    const root = targetFixture('OMEGA_ENV_WATCH_REMOVED="original"\nOMEGA_ENV_WATCH_KEPT="kept"\n');

    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_REMOVED, 'original', 'the boot load must have claimed the key, or the case proves nothing');

    await afterReload(root, () => {
      fs.writeFileSync(path.join(root, '.env'), 'OMEGA_ENV_WATCH_KEPT="kept"\n');
    }, { env });

    assert.strictEqual('OMEGA_ENV_WATCH_REMOVED' in env, false, 'a file-owned key the file no longer declares is gone: the reload re-reads the file, it does not merge onto the old set');
  });
});
