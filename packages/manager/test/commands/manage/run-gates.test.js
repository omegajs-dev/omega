// Tests for src/lib/run-gates.js, the standardized run-mode gates:
// canPrompt (TTY + not-dry-run compound), canWait (every run but a dry one and one
// told not to), dryRunPlan (canonical ⊘ line + pass-through), needsInteractiveSkip
// (the warned step-aside).

const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const { withStreams } = require('@omega.js/devkit/test/prompt-streams');
const { canPrompt, canWait, dryRunPlan, needsInteractiveSkip } = require('../../../src/lib/run-gates.js');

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
      assert.strictEqual(canPrompt({ env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) }), false);
      assert.strictEqual(canPrompt({ env: ownEnv(['OMEGA_NON_INTERACTIVE']) }), true, 'TTY baseline');
    });
  });

  test('canWait: a dry run and a run told `wait: false` never wait, and any other does, headless or not', () => {
    for (const terminal of [true, false]) {
      withStreams(terminal, () => {
        assert.strictEqual(canWait(undefined), true);
        assert.strictEqual(canWait({ env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) }), true);
        assert.strictEqual(canWait({ dryRun: true }), false);
        assert.strictEqual(canWait({ wait: false }), false);
      });
    }
  });

  test('dryRunPlan: prints the canonical line and passes the result through', (t) => {
    const planned = { output: { list: { planned: 'create' } } };
    const lines = captureConsole(t);
    assert.strictEqual(dryRunPlan('create list "News"', planned), planned);
    assert.ok(stripVTControlCharacters(lines.splice(0).join('\n')).includes('⊘ Dry run: would create list "News"'));

    assert.strictEqual(dryRunPlan('enable email routing'), undefined);
    assert.ok(stripVTControlCharacters(lines.splice(0).join('\n')).includes('⊘ Dry run: would enable email routing'));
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
