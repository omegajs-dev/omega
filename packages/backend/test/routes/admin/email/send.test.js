/**
 * Test: POST /admin/emails
 * Route-level tests: auth, permissions, HTTP status codes, basic send/queue (sent
 * for real, TEST_EXTENDED_MODE), and the schema's refusals and defaults (normal mode)
 *
 * Library-level tests (validation, dedup, recipients, features) are in test/email/
 */

const { validate } = require('../../../../dist/omega/helpers/schema.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const schema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/emails/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Admin send email (route)', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping email tests)' : false }, () => {
  // --- Auth / Permissions ---
  test('unauthenticated-rejected', async () => {
    const { http, config } = await emulator();
    const response = await http.post('omega/admin/emails', {
      subject: 'Test Email',
      to: [{ email: `_test-receiver@${config.domain}` }],
    });

    assertError(response, 401, 'Send email should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/emails', {
      subject: 'Test Email',
      to: [{ email: `_test-receiver@${config.domain}` }],
    });

    assertError(response, 403, 'Send email should fail for non-admin user');
  });

  // --- Basic Validation ---
  test('missing-subject-rejected', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      to: [{ email: `_test-receiver@${config.domain}` }],
      copy: false,
    });

    assertError(response, 400, 'Missing subject should return 400');
  });

  // --- Happy Path ---
  test('status-sent', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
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

    const response = await http.post('omega/admin/emails', {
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

// The schema answers before anything is sent, so these run in normal mode
describe('Admin send email (schema)', () => {
  test('missing-to-is-refused-naming-the-field', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: 'No recipient',
      copy: false,
    });

    assertError(response, 400, 'a send with no recipient is refused');
    assert.match(String(response.error || ''), /Required key \{to\} is missing in settings/);
  });

  test('a-send-that-names-no-copy-copies-the-brand', () => {
    const { data, error } = validate(schema(), { to: 'someone@acme.example', subject: 'Hi' });

    assert.strictEqual(error, undefined);
    assert.strictEqual(data.copy, true);
  });

  test('copy-false-copies-nobody', () => {
    const { data, error } = validate(schema(), { to: 'someone@acme.example', subject: 'Hi', copy: false });

    assert.strictEqual(error, undefined);
    assert.strictEqual(data.copy, false);
  });
});
