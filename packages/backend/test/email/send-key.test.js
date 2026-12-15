/**
 * Test: an email goes out on the SendGrid key of the instance that sends it.
 *
 * The real mailer runs, and the real SendGrid client builds the request. Only its
 * HTTP call is a stand-in, which refuses the send, so nothing is recorded as sent.
 */
const assert = require('node:assert/strict');
const { test, emulator } = require('@omega.js/backend/test');
const { omegaOn } = require('../lib/_staged-omega.js');
const { productionEnv } = require('../lib/_signal-env.js');

const OWN_KEY = 'SG.key-of-the-instance';

test('a delivery carries the key of the instance, not the one the process holds', async (t) => {
  const { omega } = await emulator();
  const own = omegaOn(omega, productionEnv({ SENDGRID_API_KEY: OWN_KEY }));
  const { client } = own.require('@sendgrid/mail');
  const carried = [];

  t.mock.method(client, 'request', async (data) => {
    carried.push(client.createRequest(data).headers.Authorization);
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
});
