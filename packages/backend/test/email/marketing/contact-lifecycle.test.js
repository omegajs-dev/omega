/**
 * Test: Marketing lifecycle (add → sync → remove)
 * End-to-end suite testing the full marketing contact flow via routes
 *
 * Requires TEST_EXTENDED_MODE=true and SENDGRID_API_KEY / BEEHIIV_API_KEY env vars.
 * These tests hit real external APIs.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Marketing lifecycle (add → sync → remove)', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set' : false }, () => {
  const state = {};
  const step = steps();

  // Step 0: Pre-clean test contacts from providers (in case a previous run left them)
  test('pre-clean-test-contacts', step(async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const testEmail = `lifecycle.test+bem@${config.domain}`;
    state.testEmail = testEmail;

    // Delete from all providers: handles "not found" gracefully
    await http.delete('omega/marketing/contacts', { email: testEmail }).catch(() => {});
  }));

  // Step 1: Add a contact via POST /marketing/contacts
  test('add-contact', step(async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/marketing/contacts', {
      email: state.testEmail,
      firstName: 'Lifecycle',
      lastName: 'Test',
      source: 'backend-test-lifecycle',
      // skipValidation bypasses the mailbox verification check: the lifecycle
      // address has no real mailbox so the provider (correctly) marks it
      // undeliverable. This suite tests add → sync → remove against the real
      // providers, not deliverability (covered by email/validation + contact tests).
      skipValidation: true,
    });

    assertSuccess(response, 'Add contact should succeed');
    assert.strictEqual(response.data.success, true, 'success should be true');

    if (process.env.SENDGRID_API_KEY) {
      assert.notStrictEqual(response.data.providers.campaigns, undefined, 'Should have SendGrid result');
      assert.strictEqual(response.data.providers.campaigns.success, true, 'SendGrid add should succeed');
    }

    if (process.env.BEEHIIV_API_KEY && config.marketing?.newsletter?.providers?.beehiiv?.publicationId) {
      assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
      assert.strictEqual(response.data.providers.newsletter.success, true, 'Beehiiv add should succeed');
    }
  }));

  // Step 2: Sync by UID via PUT /marketing/contacts
  // Tests the full sync pipeline: UID resolution → buildFields → upsert with custom fields
  test('sync-contact-by-uid', step(async () => {
    const { accounts, omega, config } = await emulator();
    const http = (await emulator()).http.as('admin');
    // Dedicated journey account: its _test.allow_* prefix bypasses validation, and the
    // cleanup step's DELETE revokes its doc consent, so it must not be a shared sentinel
    // (consent-granted is used by the signup + consent-lifecycle suites).
    const grantedUid = accounts['journey-marketing-sync'].uid;
    const admin = omega.firebase.admin;
    await admin.firestore().doc(`users/${grantedUid}`).set({
      consent: { marketing: { status: 'granted' } },
    }, { merge: true });

    const response = await http.put('omega/marketing/contacts', {
      uid: grantedUid,
    });

    assertSuccess(response, 'Sync contact should succeed');
    assert.strictEqual(response.data.success, true, 'success should be true');

    if (process.env.SENDGRID_API_KEY) {
      assert.notStrictEqual(response.data.providers.campaigns, undefined, 'Should have SendGrid result');
      assert.strictEqual(response.data.providers.campaigns.success, true, 'SendGrid sync should succeed');
    }

    if (process.env.BEEHIIV_API_KEY && config.marketing?.newsletter?.providers?.beehiiv?.publicationId) {
      assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
      assert.strictEqual(response.data.providers.newsletter.success, true, 'Beehiiv sync should succeed');
    }
  }));

  // Step 3: Remove the contact via DELETE /marketing/contacts
  test('remove-contact', step(async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.delete('omega/marketing/contacts', {
      email: state.testEmail,
    });

    assertSuccess(response, 'Remove contact should succeed');
    assert.strictEqual(response.data.success, true, 'success should be true');

    if (process.env.SENDGRID_API_KEY) {
      assert.notStrictEqual(response.data.providers.campaigns, undefined, 'Should have SendGrid result');
      assert.strictEqual(response.data.providers.campaigns.success, true, 'SendGrid remove should succeed');
    }

    if (process.env.BEEHIIV_API_KEY && config.marketing?.newsletter?.providers?.beehiiv?.publicationId) {
      assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
      assert.strictEqual(response.data.providers.newsletter.success, true, 'Beehiiv remove should succeed');
    }
  }));

  // Step 4: Clean up the contact the sync step added to the live providers.
  // DELETE also mirrors revoked consent to the matching user doc: which is why this
  // targets the dedicated journey account (step 2 re-seeds granted before syncing, so
  // the suite is self-healing across runs).
  test('cleanup-synced-contact', step(async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('admin');
    await http.delete('omega/marketing/contacts', {
      email: accounts['journey-marketing-sync'].email,
    }).catch(() => {});
  }));
});
