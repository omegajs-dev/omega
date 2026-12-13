// Build-layer tests for the time-limited command runner. The real limit is
// minutes; the mechanism is proven with a one-second one against a real child
// that would sit for 30s.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

const { execWithLimit } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'exec-with-limit.js'));

describe('exec-with-limit: a child that never returns is rejected at the limit and terminated', () => {
  test('the limit rejects on its own timer, naming the label and the seconds', async () => {
    const started = Date.now();

    let threw;
    try {
      await execWithLimit('node -e "setTimeout(function () {}, 30000)"', { limitMs: 1000, label: 'signtool' });
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.strictEqual(threw.message, 'signtool produced no verdict within 1s and was terminated');
    // Rejected at the limit, not at the child's leisure.
    assert.ok((Date.now() - started) < (5000));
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
