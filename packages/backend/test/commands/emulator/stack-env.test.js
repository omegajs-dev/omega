/**
 * Test: the env a stack boots on. Its temp folder: a boot clears the one a
 * force-ended stack left, and no other. The proof is the hub's locator file in it:
 * one naming a pid that still runs, or none yet, may be another session's stack, so
 * that folder is never touched. Whose env it is built from: the caller's, else the process's.
 * And its npm, which never waits for a registry.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const jetpack = require('fs-jetpack');
const { describe, test, mkTmp, ownEnv, applyEnv, changedEnvNames } = require('@omega.js/backend/test');
const { stackEnv } = require('../../../dist/cli/utils/stack-env.js');
const { NO_REGISTRY } = require('../../../dist/vendor/devkit/test/loopback-registry.js');

// Set once for the whole file: the temp folder every boot here sits in, which Node reads off the
// process alone, and a name only this file sets, so what a boot reads says whose env it was.
const TEMP = fs.realpathSync(mkTmp('omega-stack-env-'));
const PROBE = 'STACK_ENV_PROBE';
applyEnv({ TMPDIR: TEMP, TEMP, TMP: TEMP, [PROBE]: 'process' });

// What firebase-tools asks npm each time it loads the functions, and how long it stands still for the answer at most.
const VERSION_ASK = ['show', 'firebase-functions', '--json=true'];
const ASK_LIMIT = 10000;

const locator = (pid) => JSON.stringify({ version: '15.38.1', origins: ['http://127.0.0.1:4400'], pid });

describe('the temp folder of a boot', () => {
  test('the ones whose hub is gone are removed ahead of it, one still running or with no readable locator is left', () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const left = {
      'oemu-ended/hub-demo-a.json': locator(gone),
      'oemu-ended/firebase/storage/blobs/upload': 'left',
      'oemu-running/hub-demo-b.json': locator(process.pid),
      'oemu-starting/fire_emu_0.sock': '',
      'oemu-halfway/hub-demo-c.json': '{"version":',
      'omega-other/hub-demo-d.json': locator(gone),
    };
    for (const [file, contents] of Object.entries(left)) jetpack.write(path.join(TEMP, file), contents);

    const { env, removeTemp } = stackEnv({}, { https: false, warn: () => {}, env: ownEnv() });
    const own = path.basename(env.TMPDIR);
    assert.deepStrictEqual(fs.readdirSync(TEMP).filter((name) => name !== own).sort(), ['oemu-halfway', 'oemu-running', 'oemu-starting', 'omega-other']);
    assert.strictEqual(path.dirname(env.TMPDIR), TEMP);

    removeTemp();
    assert.strictEqual(fs.existsSync(env.TMPDIR), false);
  });
});

describe('the env a boot is built on', () => {
  test('an env of the caller\'s own is the one read, and the process\'s stays as it was', (t) => {
    const before = { ...process.env };
    const { env, removeTemp } = stackEnv({}, { https: false, warn: () => {}, env: ownEnv({ [PROBE]: 'own' }) });
    t.after(removeTemp);

    assert.strictEqual(env[PROBE], 'own');
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('with none handed in, the process\'s env is the one read', (t) => {
    const { env, removeTemp } = stackEnv({}, { https: false, warn: () => {} });
    t.after(removeTemp);

    assert.strictEqual(env[PROBE], 'process');
  });
});

describe('the npm of a boot', () => {
  test('the emulator\'s ask for a newer firebase-functions is refused at once, where the caller\'s npm would try for a minute', (t) => {
    const { env, removeTemp } = stackEnv({}, { https: false, warn: () => {}, env: ownEnv(NO_REGISTRY) });
    t.after(removeTemp);

    const { error, stdout } = spawnSync('npm', VERSION_ASK, { env, encoding: 'utf8', timeout: ASK_LIMIT });
    assert.strictEqual(error, undefined, 'npm ended by itself');
    assert.strictEqual(JSON.parse(stdout).error.code, 'ECONNREFUSED', 'and it did ask, of a registry that refuses');
  });
});
