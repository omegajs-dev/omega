/**
 * Email.send() log-privacy test: a log line names a user by id, never by address and never
 * with the document, and counts the addresses that are no user's.
 *
 * A caller may hand `to` a whole user document (the order and welcome senders do),
 * and that document carries api.privateKey, consent, IP and attribution. Cloud
 * Logging keeps a line for the whole retention window, so the `Email.send():` line
 * never JSON.stringifies what it was handed. The whole send runs on a real instance,
 * its users in a project of the case's own on the emulator, up to the capture that
 * stands in for SendGrid; the assertions read every line it wrote. What SendGrid says of a
 * mail it refuses can quote the address, so its words are held to the same.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext, ownMailer } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { assertNoneHolds } = require('../lib/_request-lines.js');

// The leak fixture: a user document shaped the way a sender hands it to Email.send().
const LEAKED_KEY = 'sk_test_fake_leak';
const USER_DOC = {
  auth: { uid: 'user-632', email: 'recipient@test.dev' },
  personal: { name: { first: 'Quentin' } },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { marketing: { status: 'granted', ip: '203.0.113.7' } },
  attribution: { source: 'newsletter' },
};

// Each way a caller names whom a mail goes to, and how its line names them
const RECIPIENTS = [
  { what: 'a user\'s record', to: USER_DOC, named: 'uid:user-632' },
  { what: 'a user id', to: 'user-632', named: 'uid:user-632' },
  { what: 'a plain address', to: 'somebody.else@test.dev', named: '1 address' },
];

/** One send, and every line it wrote: `logs` as a normal run prints them, `calls` the debug ones too. */
async function captureSend(to) {
  const { admin } = await ownFirestore({ docs: { [`users/${USER_DOC.auth.uid}`]: USER_DOC } });
  const { ctx, logs, calls } = ownMailer({ admin });

  const { status } = await ctx.email.send({ to, subject: 'Your order', template: 'order' });

  assert.strictEqual(status, 'captured', 'the send ran whole, so every line of it is among these');

  return { logs, calls };
}

describe('Email.send() log privacy (a user named by id, an address counted, a document never serialized)', () => {
  for (const { what, to, named } of RECIPIENTS) {
    // A subject may open with the name of whom the mail is for
    test(`a mail to ${what}: its line reads ${named}, and no line holds an address, a name or the subject`, async () => {
      const { logs } = await captureSend(to);
      const line = logs.find((entry) => entry.includes('Email.send():'));

      assert.ok(line, `no Email.send() line was logged: ${JSON.stringify(logs)}`);
      assert.ok(line.includes(`to=${named},`), `line does not name the recipient: ${line}`);
      assert.ok(line.includes('template=order'), `line lost the template: ${line}`);
      assertNoneHolds(logs, ['recipient@test.dev', 'somebody.else@test.dev', 'quentin', 'Your order']);
    });
  }

  test('a mail to a plain address: the debug lines hold the address and the subject', async () => {
    const { calls } = await captureSend('somebody.else@test.dev');
    const debug = calls.filter(({ level }) => level === 'debug').map(({ line }) => line).join('\n');

    assert.ok(debug.includes('somebody.else@test.dev'), `the address is there: ${debug}`);
    assert.ok(debug.includes('Your order'), `and the subject: ${debug}`);
  });

  test('no line of the whole send carries the private key', async () => {
    const { logs } = await captureSend(USER_DOC);

    assertNoneHolds(logs, [LEAKED_KEY, 'privateKey']);
  });

  // Production alone delivers. SendGrid is a cloud, so its one HTTP call is answered here
  test('a mail SendGrid refuses: its words are in the log and in the error, the address they quote in neither', async (t) => {
    const { admin } = await ownFirestore();
    const omega = ownOmega({ admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
    const { ctx, logs } = ownContext(omega);
    t.mock.method(omega.require('@sendgrid/mail').client, 'request', async () => {
      throw Object.assign(new Error('Bad Request'), { response: { body: { errors: [{ message: `The address ${USER_DOC.auth.email} does not exist.`, field: 'personalizations.0.to.0.email' }] } } });
    });

    await assert.rejects(ctx.email.send({ to: USER_DOC, subject: 'Your order', template: 'order' }), {
      message: 'Failed to send email: [{"message":"The address *** does not exist.","field":"personalizations.0.to.0.email"}]',
      code: 500,
    });

    assert.ok(logs.some((line) => line.includes('The address *** does not exist.')), logs.join('\n'));
    assertNoneHolds(logs, [USER_DOC.auth.email]);
  });
});
