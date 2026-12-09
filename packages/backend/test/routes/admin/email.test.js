/**
 * Test: POST /admin/email
 * Route-level tests: auth, permissions, HTTP status codes, basic send/queue
 *
 * Library-level tests (validation, dedup, recipients, features) are in test/helpers/email.js
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Admin send email (route)', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping email tests)' : false }, () => {
  // --- Auth / Permissions ---
  test('unauthenticated-rejected', async () => {
    const { http, config } = await emulator();
    const response = await http.post('omega/admin/email', {
      subject: 'Test Email',
      to: [{ email: `_test-receiver@${config.domain}` }],
    });

    assertError(response, 401, 'Send email should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/email', {
      subject: 'Test Email',
      to: [{ email: `_test-receiver@${config.domain}` }],
    });

    assertError(response, 403, 'Send email should fail for non-admin user');
  });

  // --- Basic Validation ---
  test('missing-subject-rejected', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/email', {
      to: [{ email: `_test-receiver@${config.domain}` }],
      copy: false,
    });

    assertError(response, 400, 'Missing subject should return 400');
  });

  // --- Happy Path ---
  test('status-sent', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/email', {
      subject: '@omega.js/backend Test Email - Status Sent',
      to: [{ email: `_test-receiver@${config.domain}`, name: 'Test Receiver' }],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Status Sent',
          body: 'This is a test email from @omega.js/backend tests (status: sent).',
        },
      },
    });

    assertSuccess(response, 'Admin should be able to send email');
    assert.notStrictEqual(response.data.status, undefined, 'Response should have status');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('status-queued', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const sendAt = Math.floor(Date.now() / 1000) + (72 * 60 * 60);

    const response = await http.post('omega/admin/email', {
      subject: '@omega.js/backend Test Email - Status Queued',
      to: [{ email: `_test-receiver@${config.domain}`, name: 'Test Receiver' }],
      copy: false,
      sendAt: sendAt,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Status Queued',
          body: 'This is a test email scheduled for later (status: queued).',
        },
      },
    });

    assertSuccess(response, 'Admin should be able to queue email');
    assert.notStrictEqual(response.data.status, undefined, 'Response should have status');
    assert.strictEqual(response.data.status, 'queued', 'Status should be queued when sendAt is beyond 71 hours');
  });
});
