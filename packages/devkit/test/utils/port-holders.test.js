/**
 * `readPortHolders(port)` against a real child listening on a port of its own,
 * then through a stand-in `lsof` first on a child's PATH where the read goes wrong.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree, mkTmp, run, start, verbEnv, freePort, alive, endTree, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { readPortHolders } = require('../../src/port-holders.js');

const LISTENER = `require('node:net').createServer().listen(Number(process.argv[1]), '127.0.0.1', () => console.log('listening'));`;

/** The read of a port in a child whose `lsof` is this shell script, or is nowhere on its PATH. */
function readOn(script) {
  const dir = script === null ? mkTmp('no-lsof-') : writeTree({ lsof: `#!/bin/sh\n${script}\n` }, 'stand-in-lsof-');
  if (script !== null) fs.chmodSync(path.join(dir, 'lsof'), 0o755);
  const source = `console.log(JSON.stringify(require(${JSON.stringify(require.resolve('../../src/port-holders.js'))}).readPortHolders(4000)))`;
  return run(process.execPath, ['-e', source], { env: verbEnv({ PATH: dir }) });
}

describe('the processes listening on a port', { skip: process.platform === 'win32' && 'no lsof on Windows' }, () => {
  test('names the one that listens, and none once it has ended', async (t) => {
    const port = await freePort();
    const listener = start(process.execPath, ['-e', LISTENER, String(port)]);
    t.after(() => { if (alive(listener.child.pid)) endTree(listener.child.pid, 'SIGKILL'); });
    await t.waitFor(() => assert.match(listener.output(), /listening/), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(readPortHolders(port), [listener.child.pid]);

    listener.child.kill('SIGKILL');
    await listener.done;
    assert.deepStrictEqual(readPortHolders(port), []);
  });

  test('a read that fails is thrown with its reason, never answered as nobody listening', () => {
    for (const [script, reason] of [["echo 'lsof is out of order' >&2\nexit 1", /lsof is out of order/], ['exit 2', /Command failed/], [null, /ENOENT/]]) {
      const { status, stdout, stderr } = readOn(script);
      assert.strictEqual(status, 1, `${reason}: ${stdout}`);
      assert.match(stderr, /the process on port 4000 could not be read/);
      assert.match(stderr, reason);
    }
  });
});
