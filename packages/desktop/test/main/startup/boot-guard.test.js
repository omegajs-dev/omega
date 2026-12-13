// Main-process tests for lib/_boot-guard.js: one timer from the first boot line until
// just before auth. Each guard gets a short limit and its own write and exit seams,
// so a run ends nothing real and no case waits out the 60 s the app uses.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { createBootGuard } = require('../../../dist/lib/_boot-guard.js');

// A guard whose line and exit land in `record`, for the case to read back.
function recordedGuard(limitMs) {
  const record = { lines: [], exits: [] };
  const guard = createBootGuard({
    limitMs,
    write: (line) => { record.lines.push(line); },
    exit: (code) => { record.exits.push(code); },
  });
  return { guard, record };
}

describe('boot guard (main)', () => {
  inApp('main', ({ test, waitFor }) => {
    test('a boot that stops before auth writes one line naming its last step and exits non-zero', async () => {
      const { guard, record } = recordedGuard(20);
      guard.start();
      guard.step('protocol');
      guard.step('usage');

      await waitFor(() => record.exits.length > 0);

      return record;
    }, ({ lines, exits }) => {
      assert.strictEqual(lines.length, 1);
      assert.ok(lines[0].includes('last step: usage'), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify('last step: usage')}`);
      assert.strictEqual(exits.length, 1);
      assert.strictEqual(typeof exits[0], 'number');
      assert.notStrictEqual(exits[0], 0);
    });

    // Order, not time: a second guard armed later with the same limit runs out
    // after the stopped one would have, so its exit is the point to read at.
    test('a boot that reaches auth stops the timer, so a slow keychain prompt ends nothing', async () => {
      const stopped = recordedGuard(20);
      stopped.guard.start();
      stopped.guard.step('usage');
      stopped.guard.stop();

      const later = recordedGuard(20);
      later.guard.start();
      await waitFor(() => later.record.exits.length > 0);

      return stopped.record;
    }, ({ lines, exits }) => {
      assert.deepStrictEqual(lines, []);
      assert.deepStrictEqual(exits, []);
    });
  });
});
