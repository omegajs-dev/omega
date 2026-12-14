/**
 * Test: a boot clears the temp folder a force-ended stack left, and no other.
 * The proof is the hub's locator file in it: one naming a pid that still runs, or
 * none yet, may be another session's stack, so that folder is never touched.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, writeTree, withEnv } = require('@omega.js/backend/test');
const { stackEnv } = require('../../../dist/cli/utils/stack-env.js');

const locator = (pid) => JSON.stringify({ version: '15.38.1', origins: ['http://127.0.0.1:4400'], pid });

describe('the temp folder of a boot', () => {
  test('the ones whose hub is gone are removed ahead of it, one still running or with no readable locator is left', () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const temp = fs.realpathSync(writeTree({
      'oemu-ended/hub-demo-a.json': locator(gone),
      'oemu-ended/firebase/storage/blobs/upload': 'left',
      'oemu-running/hub-demo-b.json': locator(process.pid),
      'oemu-starting/fire_emu_0.sock': '',
      'oemu-halfway/hub-demo-c.json': '{"version":',
      'omega-other/hub-demo-d.json': locator(gone),
    }, 'omega-stack-env-'));

    const { env, removeTemp } = withEnv({ TMPDIR: temp, TEMP: temp, TMP: temp }, () => stackEnv({}, { https: false, warn: () => {} }));
    const own = path.basename(env.TMPDIR);
    assert.deepStrictEqual(fs.readdirSync(temp).filter((name) => name !== own).sort(), ['oemu-halfway', 'oemu-running', 'oemu-starting', 'omega-other']);
    assert.strictEqual(path.dirname(env.TMPDIR), temp);

    removeTemp();
    assert.strictEqual(fs.existsSync(env.TMPDIR), false);
  });
});
