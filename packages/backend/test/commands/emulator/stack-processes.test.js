/**
 * Test: whose processes a teardown may end: the ones carrying the stack's own
 * temp folder in their environment, whatever their parent, and nobody else's.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { stackProcesses, endStack } = require('../../../dist/cli/utils/stack-processes.js');

// A process that starts one in a group of its own, names its pid in `out`, and leaves: the one left has no parent of the stack's.
const LEAVES_ONE = `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
require('node:fs').writeFileSync(process.argv[1], String(child.pid));
child.unref();`;

describe('the processes of a stack', { skip: process.platform === 'win32' && 'no environment can be read on Windows' }, () => {
  test('are the ones its temp folder is in the environment of, an orphan too: another stack\'s, and a command that only names the folder, are left running', async (t) => {
    const dir = fs.realpathSync(mkTmp('omega-stack-processes-'));
    const folder = path.join(dir, 'oemu-a1B2c3');
    const leave = async (name, tmp) => {
      const out = path.join(dir, name);
      await start(process.execPath, ['-e', LEAVES_ONE, out], { env: { PATH: process.env.PATH, SPACED: 'one\ntwo three', TMPDIR: tmp, ZED: 'z' }, timeout: SPAWN_TIMEOUT }).done;
      t.after(() => { if (alive(pidIn(out))) process.kill(pidIn(out), 'SIGKILL'); });
      return pidIn(out);
    };
    const ours = await leave('ours', folder);
    const neighbour = await leave('neighbour', `${folder}4`);
    const named = start(process.execPath, ['-e', 'setInterval(() => {}, 1000)', `TMPDIR=${folder}`, 'end'], { timeout: SPAWN_TIMEOUT });
    t.after(() => named.end('SIGKILL'));

    assert.deepStrictEqual(stackProcesses(folder), [ours]);
    assert.deepStrictEqual(stackProcesses(folder, [neighbour, named.pid]), []);

    assert.strictEqual(await endStack(folder), 1);
    assert.deepStrictEqual([ours, neighbour, named.pid].map(alive), [false, true, true]);
    assert.strictEqual(await endStack(folder), 0);
  });
});
