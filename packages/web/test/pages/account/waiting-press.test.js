/**
 * Presses on the account page that wait before they ask anybody: each form that asks once more lets its
 * button show that it works first. Another person can be there once that wait is over, and nothing may
 * go out as them. "Connect Google" and "Disconnect Google" take the session from Firebase, by the same rule,
 * and "Keep my account" goes out as the person whose account waits, or not at all.
 *
 * The real sections over their own markup, both people signed in through the real client and the real SDK.
 * Google's servers and the backend answer on the case's routes, by whose token they were handed.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountPage, sectionModule, ACCOUNT_URL } = require('../../lib/account-page.js');
const { accountSection, connectionCards, deletionNotice } = require('../../lib/account-markup.js');
const { googleAuth, googleTrip, session, claimsOf, AUTH, CLOUD } = require('../../lib/google-auth.js');

const wait = { timeout: SPAWN_TIMEOUT };
const [ADA, BOB] = ['ada@brand.test', 'bob@brand.test'];

const CONNECTIONS = { google: { enabled: true, name: 'Google', logo: 'google', description: 'Connect your Google account' } };
const LINKED = { type: 'oauth2', token: { access_token: 'a' }, identity: { id: 'sub-alpha', name: 'Alpha Channel' } };

// The record of an account whose person asked for its deletion
const WAITS = { deletion: { asked: { timestamp: '2026-01-05T12:00:00.000Z', timestampUNIX: 1767614400 }, held: null } };

// Where Firebase takes a way to sign in off an account
const UNLINK = AUTH.lookup.replace(':lookup', ':update');

const PAGE_LIB = path.join(__dirname, '..', '..', 'lib', 'page');

// Whose token a request carried, the backend's or Google's
const askedAs = ({ headers, body }) => claimsOf(headers.authorization ?? body.idToken).email;

/**
 * One section of Ada's account page, started, with a button of it to press.
 * @param {object} t - The case.
 * @param {object} options - `section`, its name, `form`, the form with the button, `button`, which one, `ticks`, the boxes to
 *   tick before, `isGoogleLinked`, whether each account signs in with Google too, `query`, what stands behind the address,
 *   `waits`, whether each account waits to be deleted, and `routes`, answers over the suite's.
 * @returns {Promise<object>} The page, with `press()`, `notices()`, `bobSignsIn({ isHeld })`, over her, up to the moment the
 *   page holds him, or with `isHeld` Firebase alone, and `pressAsHeArrives()`, whose wait his held record comes in.
 */
async function adasPage(t, { section, form, button = 'button[type="submit"]', ticks = [], isGoogleLinked = true, query = '', waits = false, routes = {} }) {
  const markup = section === 'connections' ? await connectionCards(CONNECTIONS) : await accountSection(section);
  const opened = await accountPage({
    url: `${ACCOUNT_URL}${query}`,
    html: waits ? `<main>${await deletionNotice()}${markup}</main>` : markup,
    modules: { section: sectionModule(section), recorders: path.join(PAGE_LIB, 'recorders.js') },
    routes: {
      ...googleAuth(),
      ...googleTrip(),
      [AUTH.lookup]: ({ body }) => {
        const { sub, email } = claimsOf(body.idToken);
        const ways = [{ providerId: 'password', rawId: email, email }, ...(isGoogleLinked ? [{ providerId: 'google.com', rawId: `google-${email}`, email }] : [])];
        return { json: { users: [{ localId: sub, email, emailVerified: true, providerUserInfo: ways }] } };
      },
      [UNLINK]: ({ body }) => {
        const { email } = claimsOf(body.idToken);
        return { json: { ...session({ uid: email, email }).json, localId: email, providerUserInfo: [{ providerId: 'password' }] } };
      },
      'GET /omega/user/sessions': { json: {} },
      // The picture of an account that has none of its own, and the page a sign-out leads to
      'https://ui-avatars.com/api/': { body: '' },
      'GET /': { abort: true },
      ...routes,
    },
    config: { environment: 'production', brand: { id: 'test', url: 'https://brand.test' }, cloud: CLOUD },
  });
  const { call, page } = opened;
  page.on('dialog', (dialog) => dialog.accept('DELETE'));

  await call(async ({ omega, section: own, recorders }, email, connections, stored) => {
    window.held = null;
    recorders.answerAccount(async () => {
      await window.held?.promise;
      return stored;
    });
    await omega.auth.signInWithEmailAndPassword(email, 'a-password');
    await omega.auth.getUser();
    await own.init();
    omega.auth.listen(({ user, saved, stale }, last) => { own.loadData?.(user, last, connections, saved, stale); });
  }, ADA, CONNECTIONS, { connections: { google: { 'sub-alpha': LINKED } }, ...(waits && WAITS) });
  await page.waitForSelector(`${form}[data-form-state="ready"]`, wait);
  for (const box of ticks) await page.$eval(box, ($box) => $box.click());
  const holds = () => call(({ omega }) => ({ page: omega.auth.user.email, session: omega.firebaseAuth.currentUser.email }));

  return {
    ...opened,
    press: () => page.$eval(`${form} ${button}`, ($button) => $button.click()),
    // No timer runs between two steps of this function, so he is there before the form's own wait is over
    pressAsHeArrives: () => call(async ({ omega }, target, pressed) => {
      document.querySelector(`${target} ${pressed}`).click();
      const { dataset } = document.querySelector(target);
      for (let step = 0; step < 100 && dataset.formState !== 'submitting'; step += 1) await null;
      window.held.resolve();
      await omega.auth.getUser();
      return { form: dataset.formState, page: omega.auth.user.email };
    }, form, button),
    async bobSignsIn({ isHeld = false } = {}) {
      await call(async ({ omega }, email, stays) => {
        window.held = stays ? Promise.withResolvers() : null;
        await omega.auth.signInWithEmailAndPassword(email, 'a-password');
      }, BOB, isHeld);
      await t.waitFor(async () => assert.deepStrictEqual(await holds(), { page: isHeld ? ADA : BOB, session: BOB }), wait);
    },
    notices: () => page.$$eval('body > .alert', ($all) => $all.map(($one) => $one.textContent.trim())),
  };
}

const says = (notices) => assert.ok(notices.some((notice) => notice.includes('nothing was sent')), `the page says why: ${JSON.stringify(notices)}`);

const DISCONNECT = 'button[data-action="disconnect"]';
const CONNECT = 'button[data-action="connect"]';
const GOOGLE_FORM = { section: 'security', form: '#signin-method-google-form' };

describe('account-waiting-press', () => {
  for (const [what, { key, answer = {}, ...form }] of Object.entries({
    'the deletion of the account': {
      section: 'delete', form: '#delete-account-form', ticks: ['#delete-confirm-checkbox', '#delete-data-request-checkbox'], key: 'DELETE /omega/user', answer: { success: true },
    },
    'the end of all sessions': { section: 'security', form: '#signout-all-sessions-form', key: 'DELETE /omega/user/sessions', answer: { sessions: 2 } },
    'a new API key': { section: 'api-keys', form: '#reset-api-key-form', key: 'POST /omega/user/api-keys', answer: { privateKey: 'a-new-key' } },
    'the end of a connection': {
      section: 'connections', form: '#connection-form-google-sub-alpha', button: DISCONNECT, key: 'DELETE /omega/user/connections', answer: { success: true },
    },
    '"Disconnect Google"': { ...GOOGLE_FORM, button: DISCONNECT, key: UNLINK },
  })) {
    const routes = key === UNLINK ? {} : { [key]: { json: answer } };

    test(`${what}, pressed by one person and confirmed once the next one is there, is asked of nobody, and the page says why`, async (t) => {
      const { call, requests, pressAsHeArrives, bobSignsIn, notices } = await adasPage(t, { ...form, routes });
      await bobSignsIn({ isHeld: true });

      assert.deepStrictEqual(await pressAsHeArrives(), { form: 'submitting', page: BOB }, 'the premise: he is there while her press waits');

      await t.waitFor(async () => {
        assert.deepStrictEqual(requests(key).map(askedAs), []);
        says(await notices());
      }, wait);
      assert.strictEqual(await call(({ omega }) => omega.firebaseAuth.currentUser.email), BOB, 'he stays signed in');
    });

    test(`${what}, pressed and confirmed by the person who is there, is asked as them`, async (t) => {
      const { requests, press } = await adasPage(t, { ...form, routes });

      await press();

      await t.waitFor(() => assert.deepStrictEqual(requests(key).map(askedAs), [ADA]), wait);
    });
  }

  for (const [what, { key, ...form }] of Object.entries({
    '"Connect Google"': { ...GOOGLE_FORM, button: CONNECT, isGoogleLinked: false, key: AUTH.handler },
    '"Disconnect Google"': { ...GOOGLE_FORM, button: DISCONNECT, key: UNLINK },
    '"Keep my account"': { section: 'delete', waits: true, form: '#keep-account-form', button: 'button', key: 'DELETE /omega/user/deletion' },
  })) {
    test(`${what}, pressed once somebody else has signed in over the person on the page, changes no account, and the page says why before the next one is there`, async (t) => {
      const { requests, press, bobSignsIn, notices } = await adasPage(t, form);
      await bobSignsIn({ isHeld: true });

      await press();

      await t.waitFor(async () => {
        assert.deepStrictEqual(requests(key).map(({ url }) => url), []);
        says(await notices());
      }, wait);
    });
  }

  test('"Connect Google" leads the person who is there to Google', async (t) => {
    const { requests, press } = await adasPage(t, { ...GOOGLE_FORM, button: CONNECT, isGoogleLinked: false, routes: { [AUTH.handler]: { abort: true } } });

    await press();

    await t.waitFor(() => assert.deepStrictEqual(requests(AUTH.handler).map(({ query }) => query.authType), ['linkViaRedirect']), wait);
  });

  // A popup can stand open for minutes, and one that is closed has the page go to Google itself
  test('"Connect Google" whose popup is closed once the next person is there leads them nowhere, and the page says why', async (t) => {
    const { promise: closed, resolve: close } = Promise.withResolvers();
    t.after(close);
    const trip = googleTrip({}, () => 'auth/popup-closed-by-user');
    const { requests, press, bobSignsIn, notices } = await adasPage(t, {
      ...GOOGLE_FORM,
      button: CONNECT,
      isGoogleLinked: false,
      query: '?authPopup=true',
      routes: { [AUTH.handler]: async (request) => { await closed; return trip[AUTH.handler](request); } },
    });
    await press();
    await t.waitFor(() => assert.strictEqual(requests(AUTH.handler).length, 1), wait);
    await bobSignsIn();

    close();

    await t.waitFor(async () => {
      assert.deepStrictEqual(requests(AUTH.handler).map(({ query }) => query.authType), ['linkViaPopup']);
      says(await notices());
    }, wait);
  });
});
