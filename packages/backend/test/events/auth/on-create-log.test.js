/**
 * Test: auth:on-create logs ONE headline line, `onCreate: <uid>` and nothing
 * else, the one way all four auth triggers spell it; the whole UserRecord and
 * the event context stay one level down, at debug: silent on a normal run, one
 * `OMEGA_DEBUG=1` away.
 *
 * Real everything: a seeded persona's REAL UserRecord from the emulator's Auth,
 * the real omega and ctx, the real handler. The persona already has a user doc,
 * so the handler logs its headline and returns at the "already exists" branch:
 * no writes, nothing to clean up. The only stand-in is `console`, the sink.
 */

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onCreate = loadHandler(require.resolve('../../../dist/omega/events/auth/on-create.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');
const { omegaOn } = require('../../lib/_staged-omega.js');

// A call as one string, the way it lands in Cloud Logging: an address hides just
// as well inside a payload ARGUMENT as in the message, so a scan that only reads
// string args cannot see it. Same rendering email/marketing/remove-log-privacy
// scans with.
function render(args) {
  return args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ');
}

// The handler forwards the event context straight to the debug line and to the
// consumer hook: this is the 1st-gen EventContext shape for a user creation.
const EVENT_CONTEXT = {
  eventType: 'providers/firebase.auth/eventTypes/user.create',
  resource: { service: 'firebaseauth.googleapis.com' },
};

// The persona's user doc must already exist: that is what sends the handler down
// its read-only "already exists" branch. Checked before every call so a missing doc
// fails the test instead of quietly rewriting a shared account.
async function assertDocExists({ firestore, user }) {
  const doc = await firestore.get(`users/${user.uid}`);

  assert.strictEqual(!!doc?.auth?.uid, true, `precondition: users/${user.uid} should already exist`);
}

// The handler on an instance of the case's own, its debug switch at `debug`.
async function runHandler(t, { omega, user, debug }) {
  const own = omegaOn(omega, ownEnv({ OMEGA_DEBUG: debug }));
  const ctx = new Context(own, {}, { functionName: 'omega_authOnCreate' });

  const calls = captureConsole(t, ['log', 'debug', 'error'], { raw: true });
  await onCreate({
    omega: own,
    ctx: ctx,
    user: user,
    context: EVENT_CONTEXT,
  });

  return { calls: calls, headlines: calls.log.filter((args) => args[1] === `onCreate: ${user.uid}`) };
}

describe('auth:on-create logs one headline line, full record at debug', () => {
  test('headline-is-the-uid-alone', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const user = await omega.firebase.admin.auth().getUser(accounts.basic.uid);

    await assertDocExists({ firestore: firestore, user: user });

    const { calls, headlines } = await runHandler(t, { omega: omega, user: user, debug: undefined });

    assert.strictEqual(headlines.length, 1, `expected one headline line, got ${headlines.length}`);
    assert.strictEqual(headlines[0][1], `onCreate: ${user.uid}`, headlines[0][1]);

    // Prefix + message and nothing else: the record is off this line.
    assert.strictEqual(headlines[0].length, 2, `the headline carries a payload: ${JSON.stringify(headlines[0].slice(2)).slice(0, 200)}`);

    // And the address is off every line, not just moved along the headline.
    const leaked = calls.log.filter((args) => render(args).includes(user.email));

    assert.strictEqual(leaked.length, 0, `the email must not ride any log line: ${leaked.map(render).join(' | ').slice(0, 200)}`);
  });

  test('the-record-does-not-print-on-a-normal-run', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const user = await omega.firebase.admin.auth().getUser(accounts.basic.uid);

    await assertDocExists({ firestore: firestore, user: user });

    const { calls } = await runHandler(t, { omega: omega, user: user, debug: undefined });

    assert.strictEqual(calls.debug.length, 0, 'the record must stay behind the debug gate by default');
    assert.strictEqual(calls.log.filter((args) => args.includes(user)).length, 0, 'the record must not ride any log line');
  });

  test('the-full-record-is-reachable-with-omega-debug', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const user = await omega.firebase.admin.auth().getUser(accounts.basic.uid);

    await assertDocExists({ firestore: firestore, user: user });

    const { calls } = await runHandler(t, { omega: omega, user: user, debug: '1' });

    const records = calls.debug.filter((args) => args.includes(user));

    assert.strictEqual(records.length, 1, 'the full UserRecord should log once at debug level');
    assert.strictEqual(records[0].includes(EVENT_CONTEXT), true, 'the event context should ride the debug line too');
  });
});
