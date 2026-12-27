/**
 * A second way to sign in: Google beside a password on one account, connected on the account
 * page or by pressing Google on the sign-in page. It is one account and stays one.
 *
 * The real pages over the real Firebase SDK. Google's Auth servers are a real Auth emulator of
 * the suite's own, which joins the two ways by Google's rules; the trip to Google or GitHub itself
 * is stood in for (lib/google-auth.js), and answers with the person's account there.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { startFirebase } = require('../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountPage, sectionModule, ACCOUNT_URL } = require('../lib/account-page.js');
const { accountSection } = require('../lib/account-markup.js');
const { authSite } = require('../lib/auth-site.js');
const { googleAuth, googleTrip, AUTH, CLOUD } = require('../lib/google-auth.js');

const wait = { timeout: SPAWN_TIMEOUT };

const GOOGLE = 'google.com';
const GITHUB = 'github.com';

const PASSWORD = 'a-password';
const CONFIG = { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD };

describe('auth-connect-provider', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  // The suite asks its Auth alone: nobody reads or writes a record there
  const NOBODY = 'rules_version = \'2\';\nservice cloud.firestore { match /{document=**} { allow read, write: if false; } }';
  before(async () => { firebase = await startFirebase({ projectId: 'demo-omega-web-connect', prefix: 'omega-web-connect-', rules: NOBODY }); });
  after(() => firebase?.stop());

  /** One call to the Auth emulator, as a browser makes it. */
  async function ask(call, body) {
    const response = await fetch(`http://127.0.0.1:${firebase.ports.auth}/identitytoolkit.googleapis.com/v1/accounts:${call}?key=test-key`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  }

  /** What a provider says of the person who picked their account there: a work address is not Google's to vouch for. `profile` is over and beside it. */
  const says = (providerId, email, vouched, profile) => `id_token=${encodeURIComponent(JSON.stringify({ sub: `${providerId}-${email}`, email, email_verified: vouched, ...profile }))}&providerId=${providerId}`;

  /** The provider's answer about that person, traded for a session as the sign-in page trades it. */
  const signInAt = (providerId, email) => ask('signInWithIdp', { requestUri: 'http://localhost', postBody: says(providerId, email, true), returnSecureToken: true });

  /** Google's servers and the whole trip to a provider, for the person of this address. */
  function google(email, { vouched = true, profile } = {}) {
    const handOn = (call, change = (body) => body) => ({ body }) => ask(call, change(body));
    const trip = googleTrip({ email });
    // The provider the tab was sent to last. GitHub vouches for no address
    let sentTo = GOOGLE;

    return {
      ...trip,
      // Which domains the brand may sign in on, asked before each trip
      [AUTH.project]: googleAuth()[AUTH.project],
      [AUTH.handler]: (request) => {
        sentTo = request.query.providerId;
        return trip[AUTH.handler](request);
      },
      [AUTH.password]: handOn('signInWithPassword'),
      [AUTH.lookup]: handOn('lookup'),
      [AUTH.customToken]: handOn('signInWithCustomToken'),
      [AUTH.password.replace('signInWithPassword', 'update')]: handOn('update'),
      [AUTH.password.replace('signInWithPassword', 'createAuthUri')]: handOn('createAuthUri'),
      // A credential the page holds itself goes as it is; the trip's own answer is the provider's. The SDK asks for the
      // credential only after a trip: asked for it always, a refusal holds the whole sign-in here
      [AUTH.idp]: handOn('signInWithIdp', (body) => ({ ...body, returnIdpCredential: true, requestUri: 'http://localhost', postBody: body.postBody || says(sentTo, email, sentTo === GOOGLE && vouched, profile) })),
      [AUTH.refresh]: async ({ body }) => {
        const response = await fetch(`http://127.0.0.1:${firebase.ports.auth}/securetoken.googleapis.com/v1/token?key=test-key`, {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body,
        });
        return { status: response.status, json: await response.json() };
      },
    };
  }

  /** Who each of the two ways signs in to that account, by uid; null for one it does not have. */
  async function waysIn(uid, email) {
    const answered = await fetch(`http://127.0.0.1:${firebase.ports.auth}/identitytoolkit.googleapis.com/v1/projects/${firebase.projectId}/accounts:lookup`, {
      method: 'POST', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ localId: [uid] }),
    });
    const { users: [{ providerUserInfo }] } = await answered.json();
    const signedIn = ({ json }) => (json.idToken ? json.localId : null);

    return {
      password: signedIn(await ask('signInWithPassword', { email, password: PASSWORD, returnSecureToken: true })),
      // Asked only once it is connected, since the question alone may connect it
      google: providerUserInfo.some(({ providerId }) => providerId === GOOGLE)
        ? signedIn(await signInAt(GOOGLE, email))
        : null,
    };
  }

  /** An account with a password, its address confirmed or not. */
  const passwordAccount = (email, confirmed) => firebase.account({ email, password: PASSWORD, emailVerified: confirmed });

  /** The account page's security section, that person signed in on it. */
  async function securitySection(uid, routes) {
    const modules = { security: sectionModule('security'), visit: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };
    const opened = await accountPage({
      html: await accountSection('security'),
      modules,
      routes: {
        ...routes,
        // The emulator takes the uid itself as a token for it
        [AUTH.customToken]: () => ask('signInWithCustomToken', { token: JSON.stringify({ uid }), returnSecureToken: true }),
        'GET /omega/user/sessions': { json: {} },
        '/assets/general/images/brands/color/google.svg': { abort: true },
      },
      config: CONFIG,
    });
    const start = (visitor) => opened.call(async ({ omega, visit, security }, config, who) => {
      window.isStarted = true;
      await visit.boot(config, who);
      await omega.auth.settled;
      security.init();
      security.loadData(omega.auth.user);
    }, CONFIG, visitor);
    await start({ account: {} });

    return {
      ...opened,
      /** The same page once a trip to a provider has led back to it, the person still signed in from before. */
      async startAgain() {
        await opened.page.waitForFunction((at) => (
          window.location.href === at && document.readyState === 'complete' && !window.isStarted
        ), wait, ACCOUNT_URL);
        await opened.load(modules);
        await start({});
      },
    };
  }

  /** What the page says of one way to sign in, by its name there. */
  const rowOf = ({ call }, name) => call((loaded, heading) => {
    const $heading = [...document.querySelectorAll('#signin-methods-list h6')].find(({ textContent }) => textContent.trim() === heading);
    return $heading.closest('#signin-methods-list > *').innerText.replace(/\s+/g, ' ').trim();
  }, name);

  test('connect: Google connected on the account page of an address nobody confirmed: both ways sign in the same account', async (t) => {
    const email = 'connects@brand.test';
    const { uid } = await passwordAccount(email, false);
    const opened = await securitySection(uid, google(email));
    const connect = '#signin-method-google-form[data-form-state="ready"] button[data-action="connect"]';

    await opened.page.waitForSelector(connect, { visible: true, ...wait });
    await opened.page.click(connect);
    await opened.startAgain();
    await t.waitFor(() => assert.strictEqual(opened.requests(AUTH.idp).length, 1), wait);

    await t.waitFor(async () => assert.deepStrictEqual(await waysIn(uid, email), { password: uid, google: uid }), wait);
  });

  test('connect: Google pressed on the sign-in page by a person whose address is confirmed: both ways sign in the same account', async (t) => {
    const email = 'confirmed@brand.test';
    const { uid } = await passwordAccount(email, true);
    const { tab } = await authSite(t, { routes: google(email) });

    await tab.open('/signin?returnUrl=/pricing');
    await tab.pressGoogle();
    await tab.lands('/pricing');

    assert.strictEqual(await tab.who(), email);
    assert.deepStrictEqual(await waysIn(uid, email), { password: uid, google: uid });
  });

  test('connect: Google pressed there by a person whose address nobody confirmed: the same account, its password gone, which the account page says', async (t) => {
    const email = 'unconfirmed@brand.test';
    const { uid } = await passwordAccount(email, false);
    const { tab } = await authSite(t, { routes: google(email) });

    await tab.open('/signin?returnUrl=/pricing');
    await tab.pressGoogle();
    await tab.lands('/pricing');

    assert.deepStrictEqual(await waysIn(uid, email), { password: null, google: uid });
    const opened = await securitySection(uid, google(email));
    await t.waitFor(async () => assert.match(await rowOf(opened, 'Password'), /\bNot set\b/), wait);
  });

  /** The sign-in page as it asks for the password of an address whose Google account Firebase has just refused, and `typePassword(text)` there. */
  async function refusedPage(t, email, profile) {
    const { tab } = await authSite(t, { routes: google(email, { vouched: false, profile }) });
    await tab.open('/signin?returnUrl=/pricing');
    await tab.pressGoogle();
    await t.waitFor(async () => assert.match(await tab.page.evaluate(() => document.body.innerText), /if it has a password, enter it once/), wait);

    return {
      tab,
      async typePassword(text) {
        const $password = await tab.page.waitForSelector('input[type="password"]:not([disabled])', { visible: true, ...wait });
        await $password.evaluate(($field) => { $field.value = ''; });
        await $password.type(text);
        await tab.page.keyboard.press('Enter');
      },
    };
  }

  test('connect: a Google account Firebase refuses for its address is connected once the password is given, and a wrong one connects nothing', async (t) => {
    const email = 'person@work.test';
    const { uid } = await passwordAccount(email, true);
    const { tab, typePassword } = await refusedPage(t, email);

    await typePassword('not-it');
    await t.waitFor(async () => assert.strictEqual(await tab.shows('.is-invalid, .invalid-feedback'), true, 'the field says so'), wait);
    assert.deepStrictEqual(await waysIn(uid, email), { password: uid, google: null }, 'and nothing is connected');

    await typePassword(PASSWORD);
    await tab.lands('/pricing');
    assert.strictEqual(await tab.who(), email);
    assert.deepStrictEqual(await waysIn(uid, email), { password: uid, google: uid });
  });

  test('connect: a Google account somebody else has connected by the time the password is given is reported by the refusal\'s code alone', async (t) => {
    const [email, other] = ['late@work.test', 'other@work.test'];
    const profile = { name: 'Ada Byron', picture: 'https://pictures.test/ada.png' };
    await passwordAccount(email, true);
    await passwordAccount(other, true);
    const { tab, typePassword } = await refusedPage(t, email, profile);
    const { json: { idToken } } = await ask('signInWithPassword', { email: other, password: PASSWORD, returnSecureToken: true });
    // Google knows an account by its `sub`, whatever address it has
    await ask('signInWithIdp', { idToken, requestUri: 'http://localhost', postBody: says(GOOGLE, other, true, { sub: `${GOOGLE}-${email}` }) });

    await typePassword(PASSWORD);
    await tab.lands('/pricing');

    const captured = await tab.captured();
    assert.deepStrictEqual(captured.map((report) => /auth\/credential-already-in-use/.test(report)), [true]);
    assert.deepStrictEqual([email, ...Object.values(profile)].filter((held) => captured[0].includes(held)), []);
  });

  test('connect: GitHub refused for the address of an account made with Google alone: the page names the way they signed in before, and Google signs them in', async (t) => {
    const email = 'google-alone@brand.test';
    const { json: { localId: uid } } = await signInAt(GOOGLE, email);
    const { tab } = await authSite(t, { brand: { auth: { providers: { github: { enabled: true } } } }, routes: google(email) });

    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    await tab.press(`#auth-form button[data-provider="${GITHUB}"]`);
    await t.waitFor(async () => assert.match(
      await tab.page.evaluate(() => document.body.innerText),
      /Sign in the way you did before, or, if it has a password, enter it once and we connect GitHub to it\./,
    ), wait);

    await tab.pressGoogle();
    await tab.lands('/pricing');
    assert.strictEqual(await tab.who(), email);
    assert.deepStrictEqual(await waysIn(uid, email), { password: null, google: uid });
  });
});
