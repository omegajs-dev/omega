/**
 * Test: the "missing analyticsId" notice is a debug-level line
 * ([#230](https://github.com/Omega-JS-Stack/omega/issues/230)).
 *
 * A brand with no GA4 id constructs Analytics() on every request (and on every
 * seeded user), and the answer never changes — so the notice sits at debug: silent
 * on a normal run, one `OMEGA_DEBUG=1` away when you are hunting a missing id. The
 * SKIP itself is untouched — every construction still returns un-initialized.
 *
 * The only stand-in here is `console` (the sink the logger writes to); the Omega instance
 * and ctx are the real booted ones, and the module under test is the real one.
 */

const Analytics = require('../../dist/omega/services/analytics.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, withEnv, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');

// The console methods a case records, by their raw arguments.
const RECORDED = ['log', 'debug', 'error'];

// Run the thunk with the debug switch in a known state — the logger reads it live.
const withDebug = (value, fn) => withEnv({ OMEGA_DEBUG: value }, fn);

// Run the thunk with the brand's GA4 id off — the real config object, restored
// after, the same way the logging suite swaps the real environment.
function withoutAnalyticsId(omega, fn) {
  const google = omega.config?.analytics?.providers?.google;
  const saved = google?.id;

  if (google) {
    google.id = undefined;
  }

  try {
    return fn();
  } finally {
    if (google) {
      google.id = saved;
    }
  }
}

const NOTICE = 'analytics(): Not initializing because missing analyticsId';

describe('analytics(): the missing-analyticsId notice is debug-level', () => {
  test('the-notice-is-silent-on-a-normal-run', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'analytics-gate' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    withDebug(undefined, () => {
      withoutAnalyticsId(omega, () => {
        new Analytics(ctx);
        new Analytics(ctx);
      });
    });

    const notices = [...calls.log, ...calls.debug].filter((args) => args[1] === NOTICE);

    assert.strictEqual(notices.length, 0, `the notice should be quiet by default, got ${notices.length}`);
  });

  test('the-notice-is-there-with-omega-debug', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'analytics-gate' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    withDebug('1', () => {
      withoutAnalyticsId(omega, () => {
        new Analytics(ctx);
        new Analytics(ctx);
      });
    });

    // No latch: with the gate open you asked for every occurrence.
    const notices = calls.debug.filter((args) => args[1] === NOTICE);

    assert.strictEqual(notices.length, 2, `each construction should report under OMEGA_DEBUG, got ${notices.length}`);
    assert.strictEqual(calls.log.filter((args) => args[1] === NOTICE).length, 0, 'the notice must not ride the log level');
  });

  test('the-quiet-construction-still-skips-analytics', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'analytics-gate' });

    let analytics;

    captureConsole(t, RECORDED, { raw: true });
    withDebug(undefined, () => {
      withoutAnalyticsId(omega, () => {
        analytics = new Analytics(ctx);
      });
    });

    assert.strictEqual(analytics.initialized, false, 'a missing analyticsId must still skip initialization');
  });
});
