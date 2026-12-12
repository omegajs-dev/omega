// Main-layer tests for what every main case is handed: the booted instance,
// the frame's waitFor, and a runtime skip the run reports with its reason.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('main ctx', () => {
  inApp('main', ({ test, waitFor, omega }) => {
    test('case-163 omega is the initialized main instance', () => {
      return omega._initialized;
    }, (value) => assert.strictEqual(value, true));

    test('case-163 waitFor polls until its condition stops throwing and resolves its value', async () => {
      const handed = typeof waitFor;
      let calls = 0;
      const value = await waitFor(() => {
        calls += 1;
        if (calls < 2) throw new Error('not ready');
        return 'ready';
      }, { interval: 1 });
      return { handed, value };
    }, ({ handed, value }) => {
      assert.strictEqual(handed, 'function');
      assert.strictEqual(value, 'ready');
    });

    // Skipped, its reason `why` in the run's output: a skip that did not take reports the
    // value, and the check fails the case.
    test('case-163 a case that calls t.skip reports skipped with its reason', (t) => {
      t.skip('why');
      return 'ran past its skip';
    }, (value) => assert.fail(`the skipped case reported a value, ${value}, and reached its check`));
  });
});
