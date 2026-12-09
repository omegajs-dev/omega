/**
 * Test: POST /marketing/contact and DELETE /marketing/contact
 * Tests the marketing contact endpoints for adding/removing users to SendGrid/Beehiiv
 *
 * Set TEST_EXTENDED_MODE=true to run tests against real SendGrid/Beehiiv APIs
 * (requires SENDGRID_API_KEY and BEEHIIV_API_KEY env vars)
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { MARKETING_RATE_LIMIT } = require('../../../dist/omega/libraries/rate-limits.js');

// Test email patterns: real-looking addresses whose +bem suffix marks them for
// cleanup, on one fixed domain we control, so the AI's name inference and the
// mailbox verdicts are the same in every brand. `valid` uses a name the AI does
// not read as fictional; `invalid` passes every earlier check to reach mailbox verification.
const TEST_DOMAIN = 'itwcreativeworks.com';
const TEST_EMAILS = {
  valid: () => `sarah.martinez+bem@${TEST_DOMAIN}`,         // Should infer: Sarah Martinez
  invalid: () => `nonexistent.user+bem@${TEST_DOMAIN}`,     // No such mailbox: mailbox verification should flag as invalid
};

describe('Marketing contact (POST add + DELETE remove)', () => {
  const state = {};

  // --- POST /marketing/contact tests ---
  // Test 1: Admin can add valid email (with real provider calls if TEST_EXTENDED_MODE is set)
  test('add-admin-valid-email-succeeds', async (t) => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      // Only cleanup if TEST_EXTENDED_MODE is set and contacts were added
      if (!process.env.TEST_EXTENDED_MODE || !state.testEmail) {
        return;
      }

      console.log(`Cleaning up test contact: ${state.testEmail}`);

      const result = await http.delete('omega/marketing/contact', {
        email: state.testEmail,
      });
      console.log('Cleanup result:', result.data);
    });

    const testEmail = TEST_EMAILS.valid();
    state.testEmail = testEmail;

    const response = await http.post('omega/marketing/contact', {
      email: testEmail,
      source: 'backend-test',
      // skipValidation bypasses the mailbox verification check: the test email
      // doesn't have a real mailbox so the provider (correctly) marks it as not
      // deliverable. We're testing the route flow, not the deliverability check itself.
      skipValidation: true,
      // No firstName/lastName - should be inferred as "Rachel Greene"
    });

    assertSuccess(response, 'Add marketing contact should succeed for admin');
    assert.notStrictEqual(response.data.success, undefined, 'Response should contain success');
    assert.strictEqual(response.data.success, true, 'success should be true');

    // Admin gets detailed response
    assert.notStrictEqual(response.data.providers, undefined, 'Admin response should contain providers');

    // If TEST_EXTENDED_MODE is set, verify provider results
    if (process.env.TEST_EXTENDED_MODE) {
      const providers = response.data.providers || {};

      if (process.env.SENDGRID_API_KEY) {
        assert.notStrictEqual(response.data.providers.campaigns, undefined, 'Should have SendGrid result');
        if (providers.campaigns?.success) {
          state.sendgridAdded = true;
        } else {
          // Log error for debugging but don't fail - could be list matching issue
          console.log('SendGrid result:', providers.campaigns);
        }
      }

      if (process.env.BEEHIIV_API_KEY && config.marketing?.newsletter?.providers?.beehiiv?.publicationId) {
        assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
        if (providers.newsletter?.success) {
          state.beehiivAdded = true;
        } else {
          console.log('Beehiiv result:', providers.newsletter);
        }
      }
    }
  });

  // Test 2: Invalid email format rejected
  test('add-invalid-email-format-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/marketing/contact', {
      email: 'not-a-valid-email',
      source: 'backend-test',
    });

    assertError(response, 400, 'Invalid email format should return 400');
  });

  // Test 3: Missing email rejected
  test('add-missing-email-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/marketing/contact', {
      firstName: 'Test',
      source: 'backend-test',
    });

    assertError(response, 400, 'Missing email should return 400');
  });

  // Test 4: Disposable email rejected
  test('add-disposable-email-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/marketing/contact', {
      email: 'test@mailinator.com',
      source: 'backend-test',
    });

    assertError(response, 400, 'Disposable email should return 400');
  });

  // Test 5: Name inferred from email (AI only: requires extended mode)
  test('add-name-inferred-from-email', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set (AI inference requires OPENAI_API_KEY)' : false }, async (t) => {
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      if (!process.env.TEST_EXTENDED_MODE || !state.testEmail) {
        return;
      }

      await http.delete('omega/marketing/contact', { email: state.testEmail });
    });

    // Use valid email without providing name - should infer "Rachel Greene"
    const testEmail = TEST_EMAILS.valid();
    state.testEmail = testEmail;

    const response = await http.post('omega/marketing/contact', {
      email: testEmail,
      source: 'backend-test',
      // No firstName/lastName - should be inferred
      // skipValidation bypasses the mailbox verification check: this test's concern
      // is AI name inference (which runs after validation); without it the mailbox
      // check 400s the fabricated address before the inference asserts run.
      skipValidation: true,
    });

    assertSuccess(response, 'Add marketing contact should succeed');

    // Check name was inferred
    assert.notStrictEqual(response.data.nameInferred, undefined, 'Should have nameInferred');
    assert.ok(response.data.nameInferred.firstName || response.data.nameInferred.lastName, 'Name should be inferred from email');
    assert.ok('method' in response.data.nameInferred, 'Should include inference method');

    // Track if providers were called
    if (process.env.TEST_EXTENDED_MODE) {
      state.sendgridAdded = response.data?.providers?.campaigns?.success;
      state.beehiivAdded = response.data?.providers?.newsletter?.success;
    }
  });

  // Test 6: Admin can skip validation (use disposable domain but skip check)
  test('add-admin-skip-validation', async (t) => {
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      if (!process.env.TEST_EXTENDED_MODE || !state.testEmail) {
        return;
      }

      await http.delete('omega/marketing/contact', { email: state.testEmail });
    });

    // Use disposable domain - normally blocked, but skipValidation bypasses
    const testEmail = 'rachel.greene+bem@mailinator.com';
    state.testEmail = testEmail;

    const response = await http.post('omega/marketing/contact', {
      email: testEmail,
      source: 'backend-test',
      skipValidation: true,
    });

    // Should succeed because validation was skipped
    assertSuccess(response, 'Add marketing contact with skipValidation should succeed');

    if (process.env.TEST_EXTENDED_MODE) {
      state.sendgridAdded = response.data?.providers?.campaigns?.success;
      state.beehiivAdded = response.data?.providers?.newsletter?.success;
    }
  });

  // Test 7: Mailbox verification (only runs if TEST_EXTENDED_MODE and a mailbox API key are set)
  test('add-mailbox-validation', { skip: !process.env.TEST_EXTENDED_MODE || !(process.env.NEVERBOUNCE_API_KEY || process.env.ZEROBOUNCE_API_KEY)
    ? 'TEST_EXTENDED_MODE or mailbox API key not set'
    : false }, async (t) => {
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      if (!state.testEmail) {
        return;
      }

      await http.delete('omega/marketing/contact', { email: state.testEmail });
    });

    const testEmail = TEST_EMAILS.valid();
    state.testEmail = testEmail;

    const response = await http.post('omega/marketing/contact', {
      email: testEmail,
      source: 'backend-test',
    });

    // Outcome A: the provider rejected the fabricated mailbox → admin 400. Every
    // earlier check passes for this address, so the generic validation-failed 400
    // proves the paid mailbox pipeline ran and rejected; nothing was added.
    if (response.status === 400) {
      assert.ok(response.error?.includes('Email validation failed'), `400 should be the validation-failed branch, got: ${response.error}`);

      if (response.error.includes('(dns)')) {
        return t.skip('Transient DNS failure: mailbox check never ran');
      }

      assert.ok(response.error.includes('(mailbox)'), `Failed check should be mailbox, got: ${response.error}`);
      return;
    }

    // Outcome B: provider accepted (valid/catch-all/unknown) or failed open.
    assertSuccess(response, 'Add marketing contact should succeed');

    // Check that validation info is included
    assert.notStrictEqual(response.data.validation, undefined, 'Response should contain validation');
    assert.notStrictEqual(response.data.validation.checks, undefined, 'Validation should contain checks');

    // Mailbox check should be in checks when key is set
    assert.notStrictEqual(response.data.validation.checks.mailbox, undefined, 'Should have mailbox check');

    const mbResult = response.data.validation.checks.mailbox;

    // Provider errors fail open as { valid: true, error, provider } with NO status
    // field: out of credits, bad key, timeouts. Nothing assertable; skip.
    if (mbResult.error) {
      return t.skip(`Mailbox verification unavailable: ${mbResult.error}`);
    }

    assert.ok('status' in mbResult, 'Mailbox check should return status');

    state.sendgridAdded = response.data?.providers?.campaigns?.success;
    state.beehiivAdded = response.data?.providers?.newsletter?.success;
  });

  // Test 9: Mailbox verification rejects invalid email (only runs if TEST_EXTENDED_MODE and a mailbox API key are set)
  test('add-mailbox-rejects-invalid', { skip: !process.env.TEST_EXTENDED_MODE || !(process.env.NEVERBOUNCE_API_KEY || process.env.ZEROBOUNCE_API_KEY)
    ? 'TEST_EXTENDED_MODE or mailbox API key not set'
    : false }, async (t) => {
    const http = (await emulator()).http.as('admin');
    // Email that should reach the mailbox provider and be flagged as undeliverable.
    // Must NOT trip earlier checks (localPart blocklist, disposable, corporate).
    const testEmail = TEST_EMAILS.invalid();

    const response = await http.post('omega/marketing/contact', {
      email: testEmail,
      source: 'backend-test',
    });

    // With no ZeroBounce credits the route fails-open and returns 200; with credits
    // the route should EITHER succeed (200) and report invalid in checks, OR error
    // (400) with "Email validation failed". Either is correct behavior: what we
    // verify here is that mailbox check ran and didn't mark the email as `valid`.
    const mbResult = response.data?.validation?.checks?.mailbox;

    // Provider errors fail open with no status: the test can't exercise rejection; skip.
    if (mbResult?.error) {
      return t.skip(`Mailbox verification unavailable: ${mbResult.error}`);
    }

    // If the response was a 400, that's the legitimate rejection path: done.
    if (response.status === 400) {
      if (response.error?.includes('(dns)')) {
        return t.skip('Transient DNS failure: mailbox check never ran');
      }

      assert.ok(response.error?.includes('(mailbox)'), `Failed check should be mailbox, got: ${response.error}`);
      return;
    }

    // Otherwise expect a 200 with a non-"valid" mailbox status.
    assertSuccess(response, 'Request should succeed (fail-open) or error 400');
    if (mbResult) {
      assert.ok('status' in mbResult, 'Should have status');
      assert.notStrictEqual(mbResult.status, 'valid', 'Fake email should not be marked valid');
    }
  });

  // --- Anonymous anti-abuse gate ---
  test('add-unauthenticated-rate-limited-after-the-gate', async () => {
    const { http } = await emulator();
    // The public lane's gate is an explicit per-IP counter, not a plan feature:
    // `MARKETING_RATE_LIMIT` subscribes from one caller go through, the next is
    // a 429. In production reCAPTCHA answers first (a 403); the emulator skips
    // it (OMEGA_ENVIRONMENT=testing), leaving the rate limit visible here.
    const send = () => http.post('omega/marketing/contact', {
      email: TEST_EMAILS.valid(),
      source: 'backend-test',
    });

    for (let i = 1; i <= MARKETING_RATE_LIMIT; i++) {
      const response = await send();

      assertSuccess(response, `Anonymous subscribe ${i} of ${MARKETING_RATE_LIMIT} should be inside the gate`);
    }

    const refused = await send();

    assert.ok(!refused.success, `Anonymous subscribe ${MARKETING_RATE_LIMIT + 1} should be refused`);
    assert.strictEqual(refused.status, 429, `Expected 429 past the gate but got ${refused.status}`);
  });

  // --- DELETE /marketing/contact tests ---
  // Test: Final cleanup (runs last to clean up test contacts from providers)
  test('delete-cleanup-test-contacts', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set' : false }, async () => {
    const http = (await emulator()).http.as('admin');
    // Clean up the rachel.greene+bem test contact from marketing providers
    const testEmail = TEST_EMAILS.valid();

    const response = await http.delete('omega/marketing/contact', {
      email: testEmail,
    });

    assertSuccess(response, 'Remove marketing contact should succeed');
  });
});
