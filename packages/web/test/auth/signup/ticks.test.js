/**
 * The ticks of the sign-up page belong to one sign-up: the page keeps them for its tab,
 * moves them under the account the moment there is one, and the next page sends them. Someone
 * who only signs in there is no sign-up.
 *
 * A case walks the built pages as a person does, over the real client and the real Firebase
 * SDK. What the request does with them is client's (test/auth/activity.test.js).
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, ACTIVITY } = require('../../lib/auth-site.js');
const { googleTrip, AUTH } = require('../../lib/google-auth.js');
const { NOT_AGREED } = require('../../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };

const NEW = 'new@brand.test';
const OLD = 'old@brand.test';

/** Tick the terms on the sign-up page, and press Google. */
async function signUpWithGoogle(tab) {
  await tab.form('/signup');
  await tab.press('#consent-legal');
  await tab.press('#auth-form button[data-provider="google.com"]');
}

// Each way of signing up.
const WAYS = {
  'an email sign-up': (tab) => tab.signUp(NEW),
  'a Google sign-up': (tab) => signUpWithGoogle(tab),
};

describe('signup-ticks', () => {
  for (const [named, signUp] of Object.entries(WAYS)) {
    test(`ticks: ${named} sends nothing from its own page, and the next page sends one request with them`, async (t) => {
      const { tab, requests } = await authSite(t, {
        account: () => NOT_AGREED,
        routes: { ...googleTrip({ email: NEW, isNewUser: true }), [ACTIVITY]: { json: { agreed: true } } },
      });

      await tab.open('/signup?returnUrl=/pricing');
      await signUp(tab);
      await tab.lands('/pricing');
      await t.waitFor(() => assert.strictEqual(requests(ACTIVITY).length, 1), wait);

      const order = requests().map(({ path }) => path).filter((at) => ['/pricing', '/omega/user/activity'].includes(at));
      assert.deepStrictEqual(order, ['/pricing', '/omega/user/activity'], 'after the page it is sent from');
      const [{ body: { consent } }] = requests(ACTIVITY);
      assert.strictEqual(consent.source, 'signup');
      assert.strictEqual(consent.legal.granted, true);
      assert.ok(consent.legal.text, 'the words the person agreed to');
      assert.strictEqual(consent.marketing.granted, false);
    });
  }

  // The server's half of the sign-up is sent by this answer, so it is the one in effect, asked for or not.
  for (const [region, timeZone, both] of [['an opt-in', 'Europe/Berlin', false], ['an opt-out', 'America/New_York', true]]) {
    test(`ticks: a visitor in ${region} region who never answered the banner sends ${both ? 'yes' : 'no'} to both kinds of tracking beside them`, async (t) => {
      const { tab, requests } = await authSite(t, { account: () => NOT_AGREED, routes: { [ACTIVITY]: { json: { agreed: true } } }, timeZone });

      await tab.open('/signup?returnUrl=/pricing');
      await tab.signUp(NEW);
      await tab.lands('/pricing');
      await t.waitFor(() => assert.strictEqual(requests(ACTIVITY).length, 1), wait);

      const { analytics, marketing } = requests(ACTIVITY)[0].body.trackingConsent;
      assert.deepStrictEqual({ analytics, marketing }, { analytics: both, marketing: both });
    });
  }

  test('ticks: those of a sign-up that failed are not sent for the next person who signs in in that tab', async (t) => {
    const { tab, requests } = await authSite(t, {
      account: () => NOT_AGREED,
      routes: {
        [AUTH.signUp]: { status: 400, json: { error: { code: 400, message: 'OPERATION_NOT_ALLOWED' } } },
        [ACTIVITY]: () => new Promise(() => {}),
      },
    });
    await tab.open('/signup');
    await tab.signUp(NEW);
    await t.waitFor(() => assert.strictEqual(requests(AUTH.signUp).length, 1), wait);

    await tab.open('/signin?returnUrl=/pricing');
    await tab.signIn(OLD);
    await tab.lands('/pricing');
    await t.waitFor(() => assert.strictEqual(requests(ACTIVITY).length, 1), wait);

    assert.strictEqual(requests(ACTIVITY)[0].body.consent?.legal, undefined);
  });

  test('ticks: a person who already has an account and presses Google there is signing in: no sign-up is counted', async (t) => {
    const { tab, requests } = await authSite(t, { routes: googleTrip({ email: OLD, isNewUser: false }) });

    await tab.open('/signup?returnUrl=/pricing');
    await signUpWithGoogle(tab);
    await tab.lands('/pricing');
    assert.strictEqual(await tab.who(), OLD);

    assert.deepStrictEqual(await tab.counted('sign_up'), []);
    assert.deepStrictEqual(requests(ACTIVITY).filter(({ body }) => body.consent), [], 'nor an agreement sent for an account that has one');
  });

  test('ticks: a new person who presses Google there is counted once', async (t) => {
    const { tab } = await authSite(t, { routes: googleTrip({ email: NEW, isNewUser: true }) });

    await tab.open('/signup?returnUrl=/pricing');
    await signUpWithGoogle(tab);
    await tab.lands('/pricing');

    assert.deepStrictEqual(await tab.counted('sign_up'), [{ method: 'google.com' }]);
  });
});
