/**
 * `omega test <path>` on a backend target checks the path against the target's
 * suites before anything boots: a path naming no suite fails the run, naming
 * it, with no emulator started. The run is the real verb in a scratch target,
 * as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

describe('omega test on a backend target', () => {
  test('a path that names no suite in the target fails naming it, and boots no emulator', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE });
    const result = await runVerb(dir, ['test/nope.test.js'], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.timedOut, false, result.output);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('test/nope.test.js'), `the run names the path\n${result.output}`);
    // The emulator the test verb starts writes its traffic to dist/emulator.log (docs/backend/logging.md).
    assert.ok(!fs.existsSync(path.join(dir, 'dist', 'emulator.log')), `no emulator booted\n${result.output}`);
    assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), 'no suite ran');
  });
});
