/**
 * Test: POST /admin/emails: the request log line carries metadata only
 *
 * The line carries non-content metadata (recipient count, template id), never a
 * recipient address, the subject or the body, matching the rejection line beside it,
 * which logs field names only. The subject is on the `debug` line.
 *
 * The handler runs on a real instance; the one stand-in is `ctx.email.send()`, which
 * would hit SendGrid. The last case is a whole request (_request-lines.js), its mail captured.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/admin/emails/post.js'));
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');
const { ADMIN: SENDER, ownBackend, assertNoneHolds, assertRequestLineHolds } = require('../../../lib/_request-lines.js');

applyEnv({ SENDGRID_API_KEY: 'test-key' });

const ADMIN = { authenticated: true, roles: { admin: true } };

// Run the handler on a real request and return every log line of it, and its debug lines
// apart. The mailer, whose own lines are email/send-log-privacy.test.js's, answers without sending.
async function logLinesFor(settings) {
  const omega = ownOmega();
  const req = { method: 'POST', headers: {}, query: {}, body: {} };
  const { ctx, logs, calls } = ownContext(omega, { req, res: recordingResponse() });

  ctx.email.send = async () => ({ status: 'sent' });
  await handler({ ctx, omega, user: ADMIN, data: settings });

  return { lines: logs, debugLines: calls.filter(({ level }) => level === 'debug').map(({ line }) => line) };
}

const SETTINGS = {
  to: [{ email: 'first@private.dev' }, { email: 'second@private.dev' }],
  bcc: 'third@private.dev',
  subject: 'Your receipt',
  template: 'card',
  data: { content: { message: 'Account number 4111 1111 1111 1111 is now active.' } },
};

describe('Admin send email: the request log carries no addresses and no body', () => {
  test('request-log-omits-recipient-addresses-and-body', async () => {
    const { lines } = await logLinesFor(SETTINGS);
    const joined = lines.join('\n');

    assert.strictEqual(joined.includes('first@private.dev'), false, `A recipient address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('second@private.dev'), false, `A recipient address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('third@private.dev'), false, `A bcc address reached the log: ${joined}`);
    assert.strictEqual(joined.includes('4111'), false, `The body content reached the log: ${joined}`);
  });

  test('request-log-keeps-the-metadata', async () => {
    const { lines, debugLines } = await logLinesFor(SETTINGS);
    const request = lines.find((line) => line.startsWith('Request:'));

    assert.ok(request, `No request log line was emitted: ${lines.join('\n')}`);

    // Three recipients across to (2) and bcc (1): the count, never the addresses.
    assert.ok(request.includes('recipients=3'), `Recipient count missing or wrong: ${request}`);
    assert.ok(request.includes('template=card'), `Template id missing: ${request}`);
    assert.strictEqual(lines.join('\n').includes('Your receipt'), false, `The subject reached the log: ${lines.join('\n')}`);
    assert.ok(debugLines.some((line) => line.includes('subject=Your receipt')), `No debug line holds the subject: ${debugLines.join('\n')}`);
  });

  test('the-whole-request-names-the-fields-it-was-sent-and-no-line-holds-a-word-of-the-mail', async (t) => {
    const { ask } = await ownBackend(t, { docs: SENDER.docs });

    const { status, text, lines } = await ask({
      path: '/omega/admin/emails',
      method: 'POST',
      key: SENDER.key,
      body: {
        to: { email: 'quentin.featherstone@example.com', name: 'Quentin' },
        subject: 'Quentin, your receipt',
        template: 'card',
        copy: false,
        data: { content: { message: 'Hey Quentin Featherstone, thank you.' } },
      },
    });

    assert.strictEqual(status, 200, text);
    assertRequestLineHolds(lines, ['to, subject, template, copy, data']);
    assertNoneHolds(lines, ['quentin', 'featherstone', 'receipt', ...SENDER.named]);
  });
});
