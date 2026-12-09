/**
 * Test: POST /admin/email: the request log line carries metadata only
 *
 * The line carries non-content metadata (recipient count, template id, subject),
 * never a recipient address or the body, matching the rejection line beside it,
 * which logs field names only.
 *
 * The handler runs for real; the only stand-ins are the ctx it is handed (a recorder)
 * and `ctx.email`, whose `send()` would hit SendGrid.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/admin/email/post.js'));
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');

const ADMIN = { authenticated: true, roles: { admin: true } };

// Run the handler against a recording ctx and return every log line it emitted.
async function logLinesFor(settings) {
  const lines = [];
  const ctx = {
    log: (...args) => lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')),
    respond: (body) => body,
    email: { send: async () => ({ status: 'sent' }) },
  };

  await withEnv({ SENDGRID_API_KEY: 'test-key' }, () => handler({ ctx, user: ADMIN, data: settings }));

  return lines;
}

const SETTINGS = {
  to: [{ email: 'first@private.dev' }, { email: 'second@private.dev' }],
  bcc: 'third@private.dev',
  subject: 'Your receipt',
  template: 'card',
  data: { content: { message: 'Account number 4111 1111 1111 1111 is now active.' } },
};

describe('Admin send email — the request log carries no addresses and no body (#127)', () => {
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
