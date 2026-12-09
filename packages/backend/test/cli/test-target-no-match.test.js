/**
 * The no-match rule for test paths, under a brand-root fan-out: a forwarded
 * path this target does not carry is a miss, not a failure. The target names
 * it in the fan-out's unmatched file and answers the no-match code, before
 * anything boots. The standalone miss (exit 1) is runner/verb-paths. The run
 * is the real verb in a scratch target, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { FANOUT_ENV, UNMATCHED_ENV, NO_MATCH_EXIT_CODE, unmatchedIn } = require('../../dist/vendor/devkit/test/scope.js');
const { describe, test, mkTmp, VERB_DEADLINE } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('../runner/_backend-target.js');

describe('test targets that match nothing', () => {
  test('in-a-brand-root-fan-out-the-same-miss-answers-with-its-own-exit-code', { timeout: VERB_DEADLINE }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE });
    const unmatched = path.join(mkTmp('omega-no-match-'), 'unmatched');
    const result = await runVerb(dir, ['test/nope.test.js'], { env: { [FANOUT_ENV]: '1', [UNMATCHED_ENV]: unmatched }, deadline: VERB_DEADLINE });

    assert.strictEqual(result.status, NO_MATCH_EXIT_CODE, result.output);
    assert.deepStrictEqual(unmatchedIn(unmatched), ['test/nope.test.js'], 'the miss is named to the brand');
    // The emulator the test verb starts writes its traffic to dist/emulator.log (docs/backend/logging.md).
    assert.ok(!fs.existsSync(path.join(dir, 'dist', 'emulator.log')), `no emulator booted\n${result.output}`);
    assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), 'no suite ran');
  });
});
