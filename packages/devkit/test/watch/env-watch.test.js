/**
 * env-watch RELOAD tests: what a fired reload changes in the env it was handed, or
 * in process.env with none. Which files are watched is pinned by the per-framework
 * suites (web `commands/dev/env-watch`, desktop/extension `build/commands/dev/env-watch`).
 * Each case saves once, on a system that tells its watches nothing (`silentWatch`).
 *
 * Ownership of a key is REMEMBERED (the key set an env carried before the first
 * file read into it), never inferred from presence, so a case's shell key is in its
 * env before anything reads a `.env` into that env.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, changedEnvNames, silentWatch, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadEnv } = require('@omega.js/config');
const { watchEnvChain } = require('../../src/env-watch.js');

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
 * Watch the chain, on the env `options` carries or on none, save the target's `.env`
 * once, and resolve once the watcher says it reloaded.
 */
async function afterReload(t, root, contents, options = {}) {
  silentWatch(t);
  const reloads = [];
  const watcher = watchEnvChain({ projectDir: root, log: (line) => reloads.push(line), ...options });
  t.after(() => watcher.close());

  fs.writeFileSync(path.join(root, '.env'), contents);
  await t.waitFor(() => assert.strictEqual(reloads.length, 1, 'the one save was seen'), { timeout: SPAWN_TIMEOUT });
}

describe('env-watch', () => {
  test('a NEW key lands in the env it was handed, and process.env stays as it was', async (t) => {
    const env = ownEnv(['OMEGA_ENV_WATCH_NEW', 'OMEGA_ENV_WATCH_SEED']);
    const before = { ...process.env };
    const root = targetFixture('OMEGA_ENV_WATCH_SEED="seed"\n');

    await afterReload(t, root, 'OMEGA_ENV_WATCH_SEED="seed"\nOMEGA_ENV_WATCH_NEW="landed"\n', { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_NEW, 'landed', 'a key the env did not already carry is claimed by the reload');
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('with no env handed to it, a NEW key lands in process.env', async (t) => {
    // A name of this case's own, in this file's own process: nothing to put back
    const key = `OMEGA_ENV_WATCH_PROCESS_${process.pid}`;
    const root = targetFixture('');
    assert.strictEqual(key in process.env, false, 'the key must not exist before the reload, or the case proves nothing');

    await afterReload(t, root, `${key}="landed"\n`);

    assert.strictEqual(process.env[key], 'landed');
  });

  test('an EDITED value lands: the file layer owns the key, so the reload rewrites it', async (t) => {
    const env = ownEnv(['OMEGA_ENV_WATCH_EDITED']);
    const root = targetFixture('OMEGA_ENV_WATCH_EDITED="original"\n');

    // The boot load: what every dev lane's CLI/gulp start already did, and what
    // puts the key in the env (as a FILE-owned key) in the first place.
    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_EDITED, 'original', 'the boot load must have claimed the key, or the case proves nothing');

    await afterReload(t, root, 'OMEGA_ENV_WATCH_EDITED="edited"\n', { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_EDITED, 'edited', 'a file layer owns what it loaded, so the reload drops it and re-reads the edit');
  });

  test('a SHELL-set key survives an edited file value untouched', async (t) => {
    const env = ownEnv({ OMEGA_ENV_WATCH_SHELL: 'shell' });
    const root = targetFixture('OMEGA_ENV_WATCH_SHELL="from-file"\n');

    // The boot load: the file loses to the shell, the same no-override rule that
    // has always made an exported value win.
    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_SHELL, 'shell', 'the shell must still win at boot, or the case proves nothing');

    await afterReload(t, root, 'OMEGA_ENV_WATCH_SHELL="edited-in-file"\n', { env });

    assert.strictEqual(env.OMEGA_ENV_WATCH_SHELL, 'shell', 'the reload rewrites only file-owned keys: the shell owns this one forever');
  });

  test('a key DROPPED from the file is dropped from the env', async (t) => {
    const env = ownEnv(['OMEGA_ENV_WATCH_REMOVED', 'OMEGA_ENV_WATCH_KEPT']);
    const root = targetFixture('OMEGA_ENV_WATCH_REMOVED="original"\nOMEGA_ENV_WATCH_KEPT="kept"\n');

    loadEnv(root, { env });
    assert.strictEqual(env.OMEGA_ENV_WATCH_REMOVED, 'original', 'the boot load must have claimed the key, or the case proves nothing');

    await afterReload(t, root, 'OMEGA_ENV_WATCH_KEPT="kept"\n', { env });

    assert.strictEqual('OMEGA_ENV_WATCH_REMOVED' in env, false, 'a file-owned key the file no longer declares is gone: the reload re-reads the file, it does not merge onto the old set');
  });
});
