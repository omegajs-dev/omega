/**
 * Test: POST /admin/email: the request log line carries metadata only
 *
 * The line carries non-content metadata (recipient count, template id, subject),
 * never a recipient address or the body, matching the rejection line beside it,
 * which logs field names only.
 *
 * The handler runs on a real instance; the one stand-in is `ctx.email.send()`, which
 * would hit SendGrid.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/admin/email/post.js'));
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

applyEnv({ SENDGRID_API_KEY: 'test-key' });

const ADMIN = { authenticated: true, roles: { admin: true } };

// Run the handler on a real request and return every log line of it. The mailer, whose own
// lines are email/send-log-privacy.test.js's, answers without sending.
async function logLinesFor(settings) {
  const omega = ownOmega();
  const req = { method: 'POST', headers: {}, query: {}, body: {} };
  const { ctx, logs } = ownContext(omega, { req, res: recordingResponse() });

  ctx.email.send = async () => ({ status: 'sent' });
  await handler({ ctx, omega, user: ADMIN, data: settings });

  return logs;
}

const SETTINGS = {
  to: [{ email: 'first@private.dev' }, { email: 'second@private.dev' }],
  bcc: 'third@private.dev',
  subject: 'Your receipt',
  template: 'card',
  data: { content: { message: 'Account number 4111 1111 1111 1111 is now active.' } },
};

describe('Admin send email — the request log carries no addresses and no body', () => {
  test('request-log-omits-recipient-addresses-and-body', async () => {
    const lines = await logLinesFor(SETTINGS);
    const joined = lines.join('\n');

    assert.strictEqual(joined.includes('first@private.dev'), false, `A recipient address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('second@private.dev'), false, `A recipient address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('third@private.dev'), false, `A bcc address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('4111'), false, `The body content reached the log: ${joined}`);
  });

  test('request-log-keeps-the-metadata', async () => {
    const lines = await logLinesFor(SETTINGS);
    const request = lines.find((line) => line.startsWith('Request:'));

    assert.ok(request, `No request log line was emitted: ${lines.join('\n')}`);

    // Three recipients across to (2) and bcc (1): the count, never the addresses.
    assert.ok(request.includes('recipients=3'), `Recipient count missing or wrong: ${request}`);
    assert.ok(request.includes('template=card'), `Template id missing: ${request}`);
    assert.ok(request.includes('subject=Your receipt'), `Subject missing: ${request}`);
  });
});
