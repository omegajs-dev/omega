/**
 * Three real sign-ups on the running stack, each through the gate Google waits for, the event
 * of the new account and the browser's request: by email, with Google, and with Google added
 * to the email account, which is one more way in and no new account.
 *
 * The calls are the ones the browser's SDK makes, to the run's Auth emulator, so every
 * function of the backend is started by Firebase itself. Two accounts are made from this
 * machine's address, which the default daily cap allows.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, steps, assertSuccess, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { TICKS, ACTIVITY } = require('../../lib/_signup-lane.js');

const EMAIL = '_test.real-signup@example.com';
const GOOGLE_EMAIL = '_test.real-signup-google@example.com';

// The address the Auth emulator gives every sign-up.
const GATE = 'usage/127.0.0.1';

/** One call of the browser's SDK to the Auth emulator. */
async function ask(call, body) {
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:${call}?key=fake-api-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, returnSecureToken: true }),
  });
  const answer = await response.json();
  assert.strictEqual(response.status, 200, JSON.stringify(answer));

  return answer;
}

/** A sign-in with Google, on top of the account of `idToken` when there is one. */
const withGoogle = ({ sub, email, name, idToken }) => ask('signInWithIdp', {
  requestUri: 'http://localhost',
  postBody: `id_token=${encodeURIComponent(JSON.stringify({ sub, email, email_verified: true, name }))}&providerId=google.com`,
  ...(idToken && { idToken }),
});

/** What the page after a sign-up does; the record once the sign-up's work is done. */
async function finish(t, { idToken, localId }) {
  const { http, firestore } = await emulator();
  const response = await http.withPrivateKey(idToken).post(ACTIVITY, { consent: TICKS });
  assertSuccess(response);
  assert.strictEqual(response.data.agreed, true);

  await t.waitFor(async () => assert.strictEqual((await firestore.get(`users-signups/${localId}`))?.status, 'completed'), { timeout: SPAWN_TIMEOUT, interval: 250 });

  return firestore.get(`users/${localId}`);
}

function assertWhole(record, { localId, email }) {
  assert.deepStrictEqual([record.auth.uid, record.auth.email], [localId, email]);
  assert.ok(record.api.privateKey && record.affiliate.code && record.metadata.created.timestampUNIX);
  assert.deepStrictEqual([record.consent.legal.status, record.consent.legal.grantedAt.source], ['granted', 'signup']);
  assert.strictEqual(record.flags.signupProcessed, true);
}

describe('three real sign-ups', () => {
  const step = steps();
  let made;
  let counted;

  const signups = async () => (await (await emulator()).firestore.get(GATE))?.signups?.daily ?? 0;

  test('by email', step(async (t) => {
    counted = await signups();

    made = await ask('signUp', { email: EMAIL, password: 'a-long-password' });

    assertWhole(await finish(t, made), { ...made, email: EMAIL });
    assert.strictEqual(await signups(), counted + 1, 'the gate let it through, and counted it');
  }));

  test('with Google', step(async (t) => {
    const google = await withGoogle({ sub: 'real-signup-google', email: GOOGLE_EMAIL, name: 'Grace Hopper' });

    const record = await finish(t, google);

    assertWhole(record, { ...google, email: GOOGLE_EMAIL });
    assert.deepStrictEqual([record.personal.name.first, record.personal.name.last], ['Grace', 'Hopper']);
    assert.strictEqual(await signups(), counted + 2);
  }));

  test('Google added to the email account makes no new one, and its record stays', step(async () => {
    const { admin, firestore } = await emulator();
    const before = await firestore.get(`users/${made.localId}`);

    const linked = await withGoogle({ sub: 'real-signup-added', email: EMAIL, name: 'Somebody Else', idToken: made.idToken });
    const again = await withGoogle({ sub: 'real-signup-added', email: EMAIL, name: 'Somebody Else' });
    const byPassword = await ask('signInWithPassword', { email: EMAIL, password: 'a-long-password' });

    assert.deepStrictEqual([linked.localId, again.localId, byPassword.localId], [made.localId, made.localId, made.localId], 'both ways sign in the one account');
    const { docs } = await admin.firestore().collection('users').where('auth.email', '==', EMAIL).get();
    assert.deepStrictEqual(docs.map(({ id }) => id), [made.localId]);
    assert.deepStrictEqual(await firestore.get(`users/${made.localId}`), before);
    assert.strictEqual(await signups(), counted + 2, 'nor was it a sign-up');
  }));
});
