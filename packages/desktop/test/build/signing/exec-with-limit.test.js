// Build-layer tests for the time-limited command runner. The real limit is
// minutes; the mechanism is proven with a one-second one, on a clock the case
// moves, against a real child that never ends by itself.

const path = require('path');
const childProcess = require('child_process');
const assert = require('node:assert/strict');
const { describe, test, endTree, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');

const { execWithLimit } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'exec-with-limit.js'));

describe('exec-with-limit: a child that never returns is rejected at the limit and terminated', () => {
  test('the limit rejects on its own timer, naming the label and the seconds, and the child is ended', async (t) => {
    const spawned = t.mock.method(childProcess, 'spawn');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let threw = null;
    const rejected = execWithLimit('node -e "setInterval(function () {}, 1000)"', { limitMs: 1000, label: 'signtool' }).catch((e) => { threw = e; });
    const child = spawned.mock.calls[0].result;
    const ended = () => child.exitCode !== null || child.signalCode !== null;
    t.after(() => { if (!ended()) endTree(child.pid, 'SIGKILL'); });

    t.mock.timers.tick(999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(threw, null, 'nothing is said before the limit');

    t.mock.timers.tick(1);
    await rejected;
    assert.strictEqual(threw.message, 'signtool produced no verdict within 1s and was terminated');
    assert.strictEqual(ended(), false, 'the rejection never waits for the child to end');
    await t.waitFor(() => assert.ok(ended(), 'a child that never ends by itself is gone'), { timeout: SPAWN_TIMEOUT });
  });

  test('a child that returns in time is untouched, output and all', async () => {
    assert.strictEqual(await execWithLimit('node -e "process.stdout.write(\'ok\')"', { limitMs: 10000 }), 'ok');

    // The child's own failure is the child's own error.
    let threw;
    try {
      await execWithLimit('node -e "console.error(\'bad input\'); process.exit(2)"', { limitMs: 10000 });
    } catch (e) { threw = e; }
    assert.match(threw.message, /bad input/);
  });

  test('a missing limit is a programmer error, refused up front', () => {
    let threw;
    try { execWithLimit('node -v', {}); } catch (e) { threw = e; }
    assert.match(threw.message, /positive limitMs/);
  });
});
