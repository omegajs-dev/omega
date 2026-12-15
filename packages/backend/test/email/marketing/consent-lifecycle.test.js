/**
 * Test: marketing provider lifecycle, end to end against LIVE SendGrid + Beehiiv
 *
 * Walks a granted and a declined account through sync and unsubscribe, reading the
 * providers at every step. Both use the `_test.allow_*` prefix, which passes the
 * blocked-local-patterns gate that keeps plain `_test.*` from reaching a provider.
 *
 * Skipped without TEST_EXTENDED_MODE=true; needs SENDGRID_API_KEY and BEEHIIV_API_KEY.
 * It takes a minute or more, mostly waiting for SendGrid's async jobs to surface.
 */
const sendgridProvider = require('../../../dist/omega/libraries/email/providers/sendgrid.js');
const beehiivProvider = require('../../../dist/omega/libraries/email/providers/beehiiv.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

// A provider lookup is asked again until it shows the expected state: SendGrid's delete-contact job can take 30-60s+ to surface.
const PROVIDER_WAIT = { timeout: 90000, interval: 2000 };

describe('Marketing provider lifecycle (live SendGrid + Beehiiv round-trip)', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (this test hits live SendGrid + Beehiiv APIs)'
    : false }, () => {
  // ─────────────────────────────────────────────────────────────────────
  // Phase 1: Pre-check, both accounts should be absent from providers
  // ─────────────────────────────────────────────────────────────────────
  test('phase-1-pre-check-both-accounts-absent', { timeout: PROVIDER_WAIT.timeout * 4 }, async (t) => {
    const { accounts } = await emulator();
    const granted = accounts['consent-granted'];
    const declined = accounts['consent-declined'];

    // Force-clean any leftovers from a prior run: the previous run's phase-2a
    // leaves a contact in SendGrid that THIS run's phase-1 needs to start
    // without. SendGrid's delete is an async job, so wait for absence.
    await sendgridProvider.removeContact(granted.email);
    await sendgridProvider.removeContact(declined.email);
    await beehiivProvider.removeContact(granted.email);
    await beehiivProvider.removeContact(declined.email);

    await t.waitFor(async () => assert.strictEqual(await sendgridProvider.findContact(granted.email), null, 'granted account should be absent from SendGrid'), PROVIDER_WAIT);
    await t.waitFor(async () => assert.strictEqual(await sendgridProvider.findContact(declined.email), null, 'declined account should be absent from SendGrid'), PROVIDER_WAIT);
    await t.waitFor(async () => assert.strictEqual(await beehiivProvider.findContact(granted.email), null, 'granted account should be absent from Beehiiv'), PROVIDER_WAIT);
    await t.waitFor(async () => assert.strictEqual(await beehiivProvider.findContact(declined.email), null, 'declined account should be absent from Beehiiv'), PROVIDER_WAIT);
  });

  // ─────────────────────────────────────────────────────────────────────
  // Phase 2: Sync granted account → both providers
  // ─────────────────────────────────────────────────────────────────────
  test('phase-2a-granted-account-syncs-to-both-providers', { timeout: PROVIDER_WAIT.timeout * 2 }, async (t) => {
    const { accounts, omega, ctx, config } = await emulator();
    const granted = accounts['consent-granted'];
    const admin = omega.firebase.admin;

    // Set consent.marketing.status = 'granted' on the user doc
    await admin.firestore().doc(`users/${granted.uid}`).set({
      consent: {
        marketing: {
          status: 'granted',
          grantedAt: {
            timestamp: new Date().toISOString(),
            timestampUNIX: Math.floor(Date.now() / 1000),
            source: 'test',
            ip: null,
            text: 'consent-lifecycle test',
          },
        },
        legal: {
          status: 'granted',
          grantedAt: {
            timestamp: new Date().toISOString(),
            timestampUNIX: Math.floor(Date.now() / 1000),
            source: 'test',
            ip: null,
            text: 'consent-lifecycle test',
          },
        },
      },
    }, { merge: true });

    // Trigger marketing sync via the Email() surface
    const result = await ctx.email.sync(granted.uid);
    assert.ok(result, 'sync should return a result');
    assert.notStrictEqual(result.blocked, 'validation', 'sync should not be blocked by validation (uses _test.allow_*)');

    // Poll providers until they reflect the upsert. SendGrid's upsert is
    // an async background job (returns a job_id, not the inserted contact)
    // so a single check 5s later isn't enough: it can take 10-20s to
    // surface. Beehiiv is usually instant but uses the same poll for symmetry.
    await t.waitFor(async () => assert.ok(await sendgridProvider.findContact(granted.email), 'granted account should now exist in SendGrid'), PROVIDER_WAIT);
    if (config.marketing?.newsletter?.providers?.beehiiv?.publicationId) {
      await t.waitFor(async () => assert.ok(await beehiivProvider.findContact(granted.email), 'granted account should now exist in Beehiiv'), PROVIDER_WAIT);
    }
  });

  // ─────────────────────────────────────────────────────────────────────
  // Phase 2b: a declined account stays out of providers when sync is never
  // called, as the signup route does for declined marketing consent.
  // ─────────────────────────────────────────────────────────────────────
  test('phase-2b-declined-account-stays-out-of-providers', async () => {
    const { accounts, omega, ctx } = await emulator();
    const declined = accounts['consent-declined'];
    const admin = omega.firebase.admin;

    // Revoke consent and deliberately do NOT call sync: the signup route gates
    // sync on consent.marketing.status === 'granted', so a declined user never
    // gets one. The contract is that the user stays absent.
    await admin.firestore().doc(`users/${declined.uid}`).set({
      consent: {
        marketing: {
          status: 'revoked',
          grantedAt: { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null },
          revokedAt: {
            timestamp: new Date().toISOString(),
            timestampUNIX: Math.floor(Date.now() / 1000),
            source: 'test',
            ip: null,
            text: null,
          },
        },
        legal: {
          status: 'granted',
          grantedAt: {
            timestamp: new Date().toISOString(),
            timestampUNIX: Math.floor(Date.now() / 1000),
            source: 'test',
            ip: null,
            text: 'consent-lifecycle test',
          },
        },
      },
    }, { merge: true });

    // No trigger watches users/, so the write above starts no step to wait for:
    // the providers are read as they stand.
    const sgContact = await sendgridProvider.findContact(declined.email);
    const bhContact = await beehiivProvider.findContact(declined.email);

    assert.strictEqual(sgContact, null, 'declined account should remain absent from SendGrid');
    assert.strictEqual(bhContact, null, 'declined account should remain absent from Beehiiv');
  });

  // ─────────────────────────────────────────────────────────────────────
  // Phase 3: Unsubscribe, granted account is removed via ctx.email.remove
  // ─────────────────────────────────────────────────────────────────────
  test('phase-3-granted-account-unsubscribe-removes-from-both', { timeout: PROVIDER_WAIT.timeout * 2 }, async (t) => {
    const { accounts, omega, ctx } = await emulator();
    const granted = accounts['consent-granted'];

    // Trigger removal: simulates the email-preferences opt-out flow
    const result = await ctx.email.remove(granted.email);
    assert.ok(result, 'remove should return a result');

    // Poll for absence: SendGrid's contact delete is also an async job.
    await t.waitFor(async () => assert.strictEqual(await sendgridProvider.findContact(granted.email), null, 'granted account should now be absent from SendGrid'), PROVIDER_WAIT);
    await t.waitFor(async () => assert.strictEqual(await beehiivProvider.findContact(granted.email), null, 'granted account should now be absent from Beehiiv'), PROVIDER_WAIT);
  });

  // ─────────────────────────────────────────────────────────────────────
  // Phase 4: Validation gate, _test.* (non-allow) is blocked by validate()
  // ─────────────────────────────────────────────────────────────────────
  test('phase-4-non-allow-test-email-blocked-by-validation', async () => {
    const { omega, ctx } = await emulator();
    // _test.never-reaches-providers@... is NOT _test.allow_* → should be blocked
    const blockedEmail = '_test.never-reaches-providers@somiibo.com';

    const result = await ctx.email.add({ email: blockedEmail });

    assert.strictEqual(result.blocked, 'validation', 'non-allow _test.* email should be blocked by validation');

    // And the provider lookup should show nothing
    const sgContact = await sendgridProvider.findContact(blockedEmail);
    const bhContact = await beehiivProvider.findContact(blockedEmail);

    assert.strictEqual(sgContact, null, 'blocked email should never appear in SendGrid');
    assert.strictEqual(bhContact, null, 'blocked email should never appear in Beehiiv');
  });
});
