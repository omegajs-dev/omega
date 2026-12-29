/**
 * An account that is turned off: each way to sign in on `/signin` tells its person the one
 * sentence the backend has for it, never Firebase's own words. So does a sign-up with its
 * address on `/signup`, which signs the person in where the password is theirs.
 *
 * A case presses the button on the site a build makes, over the real client and the real
 * Firebase SDK, with Google's refusal on the routes (lib/auth-site.js).
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite } = require('../lib/auth-site.js');
const { AUTH } = require('../lib/google-auth.js');

// What Google's servers answer the sign-in of an account that is turned off
const REFUSED = { status: 400, json: { error: { code: 400, message: 'USER_DISABLED' } } };
// And what they answer a sign-up with an address that has an account, turned off or not
const TAKEN = { status: 400, json: { error: { code: 400, message: 'EMAIL_EXISTS' } } };

const WAYS = {
  'with its password': { at: '/signin', signIn: (tab) => tab.signIn() },
  'back from Google': { at: '/signin', signIn: (tab) => tab.pressGoogle() },
  'with Google in a popup': { at: '/signin?authPopup=true', signIn: (tab) => tab.pressGoogle() },
  'signing up with its address and password': { at: '/signup', signIn: (tab) => tab.signUp() },
};

describe('sign-in page, an account that is turned off', () => {
  for (const [way, { at, signIn }] of Object.entries(WAYS)) {
    test(`${way} its person is told so, and to contact support`, async (t) => {
      const { tab } = await authSite(t, { routes: { [AUTH.password]: REFUSED, [AUTH.idp]: REFUSED, [AUTH.signUp]: TAKEN } });
      await tab.open(at);

      await signIn(tab);

      // The first message box there is: it goes by itself after a while
      let shown = [];
      await t.waitFor(async () => {
        shown = await tab.messages();
        assert.notDeepStrictEqual(shown, []);
      }, { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(shown, ['This account has been disabled. Please contact support.']);
    });
  }
});
