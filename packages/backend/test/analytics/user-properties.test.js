/**
 * Test: the GA4 user properties the Measurement Protocol helper sends, read in UTC.
 *
 * The authenticated user is a REAL resolved account doc (`User` is the production
 * resolver). The machine's zone is set far from UTC, at an instant where the two
 * disagree on the day and the year, so a local read gives a different answer.
 */
const Analytics = require('../../dist/omega/services/analytics.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, applyEnv } = require('@omega.js/backend/test');
const { User } = require('../../dist/omega/helpers/account.js');
const Context = require('../../dist/omega/context.js');

// New Year's Day in UTC, still New Year's Eve in Los Angeles
const NOW = '2026-01-01T03:00:00.000Z';
const BIRTHDAY = '2000-06-15T12:00:00.000Z';

/** The user properties for an account with these settings, built at NOW. */
function userPropertiesFor(omega, settings) {
  const ctx = new Context(omega, {}, { functionName: 'analytics-user-properties' });

  ctx.usage.user = new User(settings).toJSON();

  return new Analytics(ctx).userProperties;
}

/** A `$timestamp` field holding this instant. */
function stamp(iso) {
  return { timestamp: iso, timestampUNIX: Date.parse(iso) / 1000 };
}

describe('analytics(): the GA4 user properties read dates in UTC', () => {
  test('the age and the created day are the UTC ones, wherever the machine sits', async (t) => {
    const { omega } = await emulator();

    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

    const properties = userPropertiesFor(omega, {
      auth: { uid: '_test-ga4-user-properties-uid', email: 'buyer@example.com' },
      personal: { birthday: stamp(BIRTHDAY) },
      metadata: { created: stamp(NOW) },
    });

    assert.strictEqual(properties.age.value, 26, 'born in 2000, and it is 2026 in UTC though 2025 in Los Angeles');
    assert.strictEqual(properties.activity_created.value, '2026-01-01', 'the account was created on the UTC day, not the local December 31st');
  });
});
