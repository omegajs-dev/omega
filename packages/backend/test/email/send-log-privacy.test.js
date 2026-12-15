/**
 * Email.send() log-privacy test — a log line names its recipient, never the document.
 *
 * A caller may hand `to` a whole user document (the order and welcome senders do),
 * and that document carries api.privateKey, consent, IP and attribution. Cloud
 * Logging keeps a line for the whole retention window, so the `Email.send():` line
 * never JSON.stringifies what it was handed.
 *
 * The whole send runs on a real instance, its users in a project of the case's own on
 * the emulator, up to the capture that stands in for SendGrid; the assertions read
 * every line it wrote.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownMailer } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');

// The leak fixture: a user document shaped the way a sender hands it to Email.send().
const LEAKED_KEY = 'sk_test_fake_leak';
const USER_DOC = {
  auth: { uid: 'user-632', email: 'recipient@test.dev' },
  personal: { name: { first: 'Rec' } },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { marketing: { status: 'granted', ip: '203.0.113.7' } },
  attribution: { source: 'newsletter' },
};

async function captureSend(to) {
  const { admin } = await ownFirestore({ docs: { [`users/${USER_DOC.auth.uid}`]: USER_DOC } });
  const { ctx, logs: captured } = ownMailer({ admin });

  const { status } = await ctx.email.send({ to, subject: 'Your order', template: 'order' });

  assert.strictEqual(status, 'captured', 'the send ran whole, so every line of it is among these');

  return captured;
}

let userDocSend;
const sendWithUserDoc = () => (userDocSend = userDocSend || captureSend(USER_DOC));

describe('Email.send() log privacy (recipient named by address/uid, never serialized)', () => {
  test('send() line names the recipient by address', async () => {
    const captured = await sendWithUserDoc();
    const line = captured.find((l) => l.includes('Email.send():'));

    assert.ok(line, `no Email.send() line was logged: ${JSON.stringify(captured)}`);
    assert.ok(line.includes('recipient@test.dev'), `line does not name the recipient: ${line}`);
    assert.ok(line.includes('subject=Your order'), `line lost the subject: ${line}`);
    assert.ok(line.includes('template=order'), `line lost the template: ${line}`);
  });

  test('send() line never serializes the user document it was handed', async () => {
    const captured = await sendWithUserDoc();
    const line = captured.find((l) => l.includes('Email.send():'));

    assert.ok(!line.includes('privateKey'), `user document serialized into the log line: ${line}`);
    assert.ok(!line.includes(LEAKED_KEY), `private key written to the log line: ${line}`);
  });

  test('no line of the whole send carries the private key', async () => {
    const captured = await sendWithUserDoc();
    const leaking = captured.filter((l) => l.includes(LEAKED_KEY) || l.includes('privateKey'));

    assert.deepStrictEqual(leaking, [], `private key reached the log: ${JSON.stringify(leaking)}`);
  });

  test('a uid-only recipient is named by uid', async () => {
    const captured = await captureSend('user-632');
    const line = captured.find((l) => l.includes('Email.send():'));

    assert.ok(line.includes('uid:user-632'), `line does not name the uid: ${line}`);
  });
});
