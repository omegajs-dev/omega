/**
 * Test: an email goes out on the SendGrid key of the instance that sends it, with a limit on
 * how long SendGrid may take, since whoever sends it waits.
 *
 * The real mailer runs, and the real SendGrid client builds the request. Only its
 * HTTP call is a stand-in, which refuses the send, so nothing is recorded as sent.
 */
const assert = require('node:assert/strict');
const { test, emulator } = require('@omega.js/backend/test');
const { omegaOn } = require('../../lib/_staged-omega.js');
const { productionEnv } = require('../../lib/_signal-env.js');

const OWN_KEY = 'SG.key-of-the-instance';

test('a delivery carries the key of the instance, not the one the process holds, and a limit of a minute', async (t) => {
  const { omega } = await emulator();
  const own = omegaOn(omega, productionEnv({ SENDGRID_API_KEY: OWN_KEY }));
  const { client } = own.require('@sendgrid/mail');
  const carried = [];
  const limits = [];

  t.mock.method(client, 'request', async (data) => {
    const { headers, timeout } = client.createRequest(data);
    carried.push(headers.Authorization);
    limits.push(timeout);
    throw new Error('refused here');
  });

  await assert.rejects(own.email.send({
    sender: 'account',
    to: '_test.send-key@test.dev',
    subject: 'Sent on a key of its own',
    template: 'card',
    copy: false,
    data: { content: { title: 'Key', message: 'This email is refused.' } },
  }), { message: /refused here/ }, 'the refusal comes from the stand-in');

  // Compared as booleans, since a failed compare would print a key
  assert.strictEqual(carried.length, 1, 'the mailer asked SendGrid once');
  assert.strictEqual(carried[0] === `Bearer ${OWN_KEY}`, true, 'with its own key');
  assert.deepStrictEqual(limits, [60000]);
});
