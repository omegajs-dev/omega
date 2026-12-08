/**
 * `describeRun(result)` from the door: the one line a failed child run is
 * reported by, naming how it ended and what it wrote to stderr.
 */
const assert = require('node:assert/strict');
const { describe, test, describeRun, run } = require('@omega.js/devkit/test');

describe('describeRun', () => {
  test('names the status, signal, deadline flag and stderr of a run', () => {
    const result = run(process.execPath, ['-e', 'process.stderr.write("it broke"); process.exit(3)']);

    assert.strictEqual(describeRun(result), 'status 3, signal null, timedOut false: it broke');
  });
});
