/**
 * Usage log-privacy test: a usage line names the counter it moved, never the document.
 *
 * `Usage` holds the WHOLE user document (`self.user`) so it can read and write the
 * counters on it. The document carries `api.privateKey`, consent, the request IP and
 * attribution, and a backend line lands in Cloud Logging for the whole retention window,
 * so the resolve line and the count line name the account and the counter and nothing else.
 *
 * The counter runs on a real request, signed in with the key on the document under test,
 * which a project of the run's own on the emulator holds. The assertions read every line
 * the request wrote, the sign-in's included.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

// The leak fixture: a user document shaped the way ctx.authenticate() resolves one.
const LEAKED_KEY = 'sk_test_fake_leak';
const UID = 'user-632';
const USER_DOC = {
  auth: { uid: UID, email: 'user@test.dev' },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { marketing: { status: 'granted', ip: '203.0.113.7' } },
  attribution: { source: 'newsletter' },
  subscription: { product: { id: 'basic' }, status: 'active' },
  usage: { requests: { total: 10, monthly: 4, daily: 2 } },
};

/** One counter lifecycle: attach, consume, and every line it wrote. */
async function captureUsage() {
  const { admin, read } = await ownFirestore({ docs: { [`users/${UID}`]: USER_DOC } });
  const omega = ownOmega({
    admin,
    config: {
      features: { requests: { name: 'API Requests', usage: { pace: false } } },
      payment: { products: [{ id: 'basic', features: { requests: 100 } }] },
    },
  });
  const req = { method: 'POST', headers: { authorization: `Bearer ${LEAKED_KEY}` }, query: {}, body: {} };
  const { ctx, logs: captured } = ownContext(omega, { req });

  const usage = ctx.usage.configure({ log: true });

  await usage.consume('requests', 1);

  assert.strictEqual((await read(`users/${UID}`)).usage.requests.monthly, 5, 'the count reached Firestore, so the write\'s own line is among these');

  return { captured, usage };
}

let run;
const usageRun = () => (run = run || captureUsage());

describe('Usage log privacy (counters named, the user document never serialized)', () => {
  test('resolve() line names the user and its usage, not the document', async () => {
    const { captured } = await usageRun();
    const line = captured.find((l) => l.includes('Usage.resolve(): Resolved'));

    assert.ok(line, `no Usage.resolve() line was logged: ${JSON.stringify(captured)}`);
    assert.ok(line.includes(UID), `line does not name the user: ${line}`);
    assert.ok(line.includes('"monthly":4'), `line lost the usage it is about: ${line}`);
    assert.ok(!line.includes('privateKey'), `user document serialized into the log line: ${line}`);
  });

  test('count() line names the feature and its new value', async () => {
    const { captured } = await usageRun();
    const line = captured.find((l) => l.includes('Counted 1 requests'));

    assert.ok(line, `no count line was logged: ${JSON.stringify(captured)}`);
    assert.ok(line.includes('"monthly":5'), `line lost the counted value: ${line}`);
    assert.ok(!line.includes('privateKey'), `user document serialized into the log line: ${line}`);
  });

  test('no line of the whole lifecycle carries the private key', async () => {
    const { captured } = await usageRun();
    const leaking = captured.filter((l) => l.includes(LEAKED_KEY) || l.includes('privateKey'));

    assert.deepStrictEqual(leaking, [], `private key reached the log: ${JSON.stringify(leaking)}`);
  });
});
