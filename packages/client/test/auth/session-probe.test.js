/**
 * The session probe: a forced token refresh at a moment of doubt, since Firebase
 * only checks at page load and the hourly refresh. Three codes alone say the
 * session is over and sign out (SESSION_OVER_CODES in modules/auth.js); a bad
 * connection, a throttle and any other error keep the user.
 *
 * A real account is signed in on the suite's own Auth emulator, which answers the
 * refresh itself wherever it can; a verdict it never gives is staged on that one call.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('../lib/door.js');
const { handOn, TOKEN } = require('@omega.js/devkit/test/firebase-emulator');
const { startFirebase } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

// The Auth server's refusal, as it writes one.
const refusal = (message, status = 400) => ({ status, json: { error: { code: status, message } } });

// What the probe answers on a page, and what it leaves of the session.
const probe = (call) => call(async ({ omega }) => {
  const answer = await omega.auth.probeSession();
  return { answer, uid: omega.firebaseAuth.currentUser?.uid ?? null };
});

describe('auth-probe', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('session-probe'); });
  after(() => firebase?.stop());

  /** A page with an account of the case's own signed in, its token refresh answered by <token> when named. */
  async function signedIn(token) {
    const account = await firebase.account();
    const opened = await firebase.page({ modules, routes: token && { [TOKEN]: token } });
    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), account);
    return { ...opened, account, refreshes: () => opened.requests(TOKEN).length };
  }

  test('Auth Module: the session probe > should report the session alive when the refresh succeeds, on a FORCED refresh', async () => {
    const { call, account, refreshes } = await signedIn();
    assert.strictEqual(refreshes(), 0, 'the sign-in left a token an hour from its end');
    assert.deepStrictEqual(await probe(call), { answer: 'alive', uid: account.uid });
    assert.strictEqual(refreshes(), 1, 'and the probe asks the server anyway, since a cached token proves nothing');
  });

  // The emulator expires no session and calls a deleted account's token invalid, where Google names the account
  for (const [named, verdict] of [['an expired or revoked token', 'TOKEN_EXPIRED'], ['an account Google no longer finds', 'USER_NOT_FOUND']]) {
    test(`Auth Module: the session probe > should sign out and report the session gone on ${named}`, async (t) => {
      const { call } = await signedIn(refusal(verdict));
      assert.deepStrictEqual(await probe(call), { answer: 'gone', uid: null });
      await t.waitFor(async () => assert.strictEqual(
        await call(({ omega }) => omega.auth.user.authenticated), false, 'the onAuthStateChanged emission is what drives the policy listener',
      ), { timeout: SPAWN_TIMEOUT });
    });
  }

  for (const [named, end] of [['a disabled account', 'disable'], ['a deleted account, its refresh token invalid', 'remove']]) {
    test(`Auth Module: the session probe > should sign out on ${named}`, async () => {
      const { call, account } = await signedIn();
      await firebase[end](account.uid);
      assert.deepStrictEqual(await probe(call), { answer: 'gone', uid: null });
    });
  }

  test('Auth Module: the session probe > should keep somebody who signed in while the verdict on the person before them was on its way', async (t) => {
    const verdict = Promise.withResolvers();
    const { call, refreshes } = await signedIn(() => verdict.promise);
    const next = await firebase.account();
    await call(({ omega }) => { window.probed = omega.auth.probeSession(); });
    await t.waitFor(() => assert.strictEqual(refreshes(), 1, 'the first person is asked about'), { timeout: SPAWN_TIMEOUT });

    await call(({ omega, auth }, given) => auth.signIn(omega, given), next);
    verdict.resolve(refusal('TOKEN_EXPIRED'));
    const uid = await call(async ({ omega }) => {
      await window.probed;
      return omega.firebaseAuth.currentUser?.uid ?? null;
    });

    assert.strictEqual(uid, next.uid);
  });

  for (const [named, answer] of [
    ['a network failure, because a bad connection is not a dead session', { abort: true }],
    ['auth/too-many-requests, a throttle and not a verdict on the session', refusal('TOO_MANY_ATTEMPTS_TRY_LATER')],
    ['auth/internal-error, which is the Auth server failing and not answering', refusal('INTERNAL_ERROR', 500)],
    // The SDK makes a code of whatever text it has no name for, so no list of these is whole
    ['a server fault, its code made from the fault\'s own words', refusal('Internal error encountered.', 500)],
    ['an Auth server that is down', refusal('The service is currently unavailable.', 503)],
    ['a key and a project that do not match, a fault of the page\'s config', refusal('PROJECT_NUMBER_MISMATCH')],
  ]) {
    test(`Auth Module: the session probe > should KEEP the user on ${named}`, async () => {
      const { call, account, refreshes } = await signedIn(answer);
      assert.deepStrictEqual(await probe(call), { answer: 'unknown', uid: account.uid });
      assert.strictEqual(refreshes(), 1);
    });
  }

  test('Auth Module: the session probe > should keep the user on an error carrying no auth code', async () => {
    const { call, account } = await signedIn();
    // The SDK gives every error of its own a code, so this one is put in its place.
    await call(({ omega }) => { omega.auth.getIdToken = async () => { throw new Error('something else broke'); }; });
    assert.deepStrictEqual(await probe(call), { answer: 'unknown', uid: account.uid });
  });

  test('Auth Module: the session probe > should coalesce concurrent probes into ONE refresh', async (t) => {
    let answer;
    const gate = new Promise((resolve) => { answer = resolve; });
    const { call, refreshes } = await signedIn(async (request) => { await gate; return handOn(request); });

    const both = call(({ omega }) => Promise.all([omega.auth.probeSession(), omega.auth.probeSession()]));
    await t.waitFor(() => assert.strictEqual(refreshes(), 1), { timeout: SPAWN_TIMEOUT });
    answer();

    assert.deepStrictEqual(await both, ['alive', 'alive'], 'every caller during it gets the same answer');
    assert.strictEqual(refreshes(), 1, 'one probe in flight per Auth instance');

    // And the slot is cleared, so the NEXT moment of doubt probes again
    assert.strictEqual((await probe(call)).answer, 'alive');
    assert.strictEqual(refreshes(), 2);
  });

  test('Auth Module: the session probe > should no-op on a signed-out client', async () => {
    const { call, requests } = await firebase.page();
    assert.deepStrictEqual(await probe(call), { answer: 'signed-out', uid: null });
    assert.deepStrictEqual(requests(TOKEN), []);
  });
});
