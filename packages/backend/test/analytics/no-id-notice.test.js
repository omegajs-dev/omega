/**
 * Test: the "missing analyticsId" notice is a debug-level line.
 *
 * A brand with no GA4 id constructs Analytics() on every request (and on every
 * seeded user), and the answer never changes, so the notice sits at debug: silent
 * on a normal run, one `OMEGA_DEBUG=1` away when you are hunting a missing id. The
 * SKIP itself is untouched: every construction still returns un-initialized. A brand with
 * an id and no secret is told so once a run.
 *
 * The only stand-in here is `console` (the sink the logger writes to); the Omega instance
 * and ctx are real ones of the case's own, and the module under test is the real one.
 */

const Analytics = require('../../dist/omega/services/analytics.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { omegaOn } = require('../lib/_staged-omega.js');

// The console methods a case records, by their raw arguments.
const RECORDED = ['log', 'debug', 'error'];

/** The ctx of an instance of the case's own: its brand has no GA4 id, its debug switch is `debug`. */
async function ctxWithoutAnalyticsId(debug) {
  const { omega } = await emulator();
  const own = omegaOn(omega, ownEnv({ OMEGA_DEBUG: debug }));
  const google = own.config.analytics?.providers?.google;

  if (google) {
    google.id = undefined;
  }

  return new Context(own, {}, { functionName: 'analytics-gate' });
}

const NOTICE = 'analytics(): Not initializing because missing analyticsId';

describe('analytics(): the missing-analyticsId notice is debug-level', () => {
  test('the-notice-is-silent-on-a-normal-run', async (t) => {
    const ctx = await ctxWithoutAnalyticsId(undefined);
    const calls = captureConsole(t, RECORDED, { raw: true });

    new Analytics(ctx);
    new Analytics(ctx);

    const notices = [...calls.log, ...calls.debug].filter((args) => args[1] === NOTICE);

    assert.strictEqual(notices.length, 0, `the notice should be quiet by default, got ${notices.length}`);
  });

  test('the-notice-is-there-with-omega-debug', async (t) => {
    const ctx = await ctxWithoutAnalyticsId('1');
    const calls = captureConsole(t, RECORDED, { raw: true });

    new Analytics(ctx);
    new Analytics(ctx);

    // No latch: with the gate open you asked for every occurrence.
    const notices = calls.debug.filter((args) => args[1] === NOTICE);

    assert.strictEqual(notices.length, 2, `each construction should report under OMEGA_DEBUG, got ${notices.length}`);
    assert.strictEqual(calls.log.filter((args) => args[1] === NOTICE).length, 0, 'the notice must not ride the log level');
  });

  test('the-quiet-construction-still-skips-analytics', async (t) => {
    const ctx = await ctxWithoutAnalyticsId(undefined);

    captureConsole(t, RECORDED, { raw: true });

    assert.strictEqual(new Analytics(ctx).initialized, false, 'a missing analyticsId must still skip initialization');
  });
});

describe('analytics(): the missing-analyticsSecret notice is one line a run', () => {
  test('a-job-over-two-people-writes-it-once-and-the-next-run-once-more', async (t) => {
    const { omega } = await emulator();
    // Empty, not absent: the boot's .env cascade fills an absent name
    const own = omegaOn(omega, ownEnv({ GOOGLE_ANALYTICS_SECRET: '' }));
    own.config.analytics = { providers: { google: { id: 'G-TEST' } } };
    const calls = captureConsole(t, RECORDED, { raw: true });
    const notices = () => calls.log.filter((args) => args[1] === 'analytics(): Not initializing because missing analyticsSecret').length;

    for (const written of [1, 2]) {
      const job = new Context(own, {}, { functionName: 'analytics-gate' });
      const people = [job.forUser('ada'), job.forUser('grace'), job];

      assert.deepStrictEqual(people.map((ctx) => ctx.analytics.initialized), [false, false, false], 'nothing is sent for any of them');
      assert.strictEqual(notices(), written);
    }
  });
});
