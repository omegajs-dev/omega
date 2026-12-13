// Tests for src/lib/run-gates.js, the standardized run-mode gates:
// canPrompt (TTY + not-dry-run compound), dryRunPlan (canonical ⊘ line +
// pass-through), needsInteractiveSkip (the warned step-aside).

const assert = require('node:assert/strict');
const { describe, test, withEnv, captureConsole } = require('@omega.js/devkit/test');
const { withStreams } = require('@omega.js/devkit/test/prompt-streams');
const { canPrompt, dryRunPlan, needsInteractiveSkip } = require('../../../src/lib/run-gates.js');

describe('run-gates', () => {
  test('canPrompt: true on a TTY without dryRun, false with dryRun, false off-TTY', () => {
    withStreams(true, () => {
      assert.strictEqual(canPrompt({}), true);
      assert.strictEqual(canPrompt(undefined), true);
      assert.strictEqual(canPrompt({ dryRun: true }), false);
    });
    withStreams(false, () => {
      assert.strictEqual(canPrompt({}), false);
      assert.strictEqual(canPrompt({ dryRun: true }), false);
    });
  });

  test('canPrompt: OMEGA_NON_INTERACTIVE=1 forces false on a TTY — the one headless switch', () => {
    withStreams(true, () => {
      assert.strictEqual(canPrompt({}), true, 'TTY baseline');
      withEnv({ OMEGA_NON_INTERACTIVE: '1' }, () => assert.strictEqual(canPrompt({}), false));
      assert.strictEqual(canPrompt({}), true, 'restored after env cleared');
    });
  });

  test('dryRunPlan: prints the canonical line and passes the result through', (t) => {
    const planned = { output: { list: { planned: 'create' } } };
    const lines = captureConsole(t);
    assert.strictEqual(dryRunPlan('create list "News"', planned), planned);
    assert.match(lines.splice(0).join('\n'), /⊘ Dry run \S would create list "News"/);

    assert.strictEqual(dryRunPlan('enable email routing'), undefined);
    assert.match(lines.splice(0).join('\n'), /⊘ Dry run \S would enable email routing/);
  });

  test('needsInteractiveSkip: warned return with the needsInteractive marker under the operation key', () => {
    const withNote = needsInteractiveSkip('billing', 'pick a billing account', 'nothing configured');
    assert.deepStrictEqual(withNote, {
      status: 'warned',
      reason: 'needs an interactive run',
      output: {
        billing: {
          note: 'nothing configured',
          needsInteractive: 'pick a billing account',
        },
      },
    });

    const withoutNote = needsInteractiveSkip('cloudMessaging', 'paste the VAPID keys');
    assert.deepStrictEqual(withoutNote, {
      status: 'warned',
      reason: 'needs an interactive run',
      output: {
        cloudMessaging: {
          needsInteractive: 'paste the VAPID keys',
        },
      },
    });
  });
});
