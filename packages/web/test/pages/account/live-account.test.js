/**
 * Pages that stay open while the account of the person on them changes: the account page's own
 * sections and forms, and the page guard that says who may stay.
 *
 * The REAL page modules over the page a build renders, and Firestore and Auth emulators of the
 * suite's own under the framework's real rules. A change is a write to the person's record there,
 * by the backend or by the page's own save, or another person's sign-in.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const cheerio = require('cheerio');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { describe, test, before, after, needs, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { paymentConfig, paidAccount, FREE_ACCOUNT } = require('../../lib/billing-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { claimsOf } = require('../../lib/google-auth.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const MODULES = {
  theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
  guard: path.join(CORE_DIR, 'js', 'core', 'auth.js'),
  accountPage: path.join(__dirname, '..', '..', 'lib', 'page', 'live-account.js'),
};

const ACCOUNT = '/dashboard/account';
const ADMIN = '/dashboard/admin';

const FIRST = '#first-name-input';
const LAST = '#last-name-input';
const PLAN = '#billing-section [data-omega-bind="@text billing.plan.name"]';
const SUBJECT = '#refund-subject';

// Two purchases a person can ask the money back for, as the backend's history answers them
const bought = (id, productName) => ({
  id, productName, type: 'one-time', productId: 'credits', status: 'completed', refunded: false, refundable: true, amount: 9.99, currency: 'USD', date: { timestampUNIX: 1767312000 },
});
const [FIRST_ORDER, SECOND] = [bought('1111-2222-3333', '100 Credits'), bought('4444-5555-6666', 'Launch Kit')];

const named = (first, last) => ({ personal: { name: { first, last } } });

/** The body of the account page as a build renders it, with no file left that it would load. */
async function accountMarkup() {
  const $ = cheerio.load((await buildWith(miniData, {}, 'live-account')).get(ACCOUNT));
  $('script, link, iframe, video, source').remove();
  $('img').not('[src^="data:"]').removeAttr('src').removeAttr('srcset');

  return $('body').html();
}

describe('live-account', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-live-account', prefix: 'omega-web-live-account-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /**
   * A page a person of the case's own is signed in on, its guard and its own module not started.
   * @param {string} at - Its address.
   * @param {object} doc - Their record, over a settled one.
   * @param {object} [options] - `html`, its body, `auth`, what the page says of who may see it, `routes`, answers over
   *   the suite's, and `config`, the brand's over the suite's.
   * @returns {Promise<object>} The page, with `account`, `write(changes)`, which lays them over the record, and
   *   `reads()`, how often the page has started to read it.
   */
  async function signedIn(at, doc, { html = '', auth = { policy: 'authenticated' }, routes = {}, config = {} } = {}) {
    let record = settledDoc(doc);
    const account = await firebase.account({ doc: record });
    const opened = await brandPage({
      url: `https://brand.test${at}`,
      html: `<html data-page-path="${at}"><body>${html}</body></html>`,
      modules: MODULES,
      routes: {
        ...firebase.routes,
        'GET /omega/health': { json: {} },
        'GET /omega/user/sessions': { json: {} },
        'GET /omega/user/orders': { json: { orders: [FIRST_ORDER, SECOND] } },
        // Asked for as another person comes to the page
        'GET /omega/user/data-request': { json: { request: null } },
        // The picture of an account that has none of its own, and the mark of a way to sign in
        'https://ui-avatars.com/api/': { body: '' },
        '/assets/general/images/brands/color/google.svg': { abort: true },
        ...(at === ACCOUNT ? {} : { [`GET ${ACCOUNT}`]: { abort: true } }),
        ...routes,
      },
    });
    await opened.call(async ({ omega }, config, { email, password }) => {
      const { _followAccount: follow, reload } = omega.auth;
      window.reads = 0;
      omega.auth._followAccount = (...args) => { window.reads += 1; return follow.apply(omega.auth, args); };
      omega.auth.reload = (...args) => { window.reads += 1; return reload.apply(omega.auth, args); };

      await omega.initialize(config);
      await omega.auth.signInWithEmailAndPassword(email, password);
      await new Promise((resolve) => { omega.auth.listen({}, ({ user }) => user.authenticated && resolve()); });
    }, {
      ...PAGE_CONFIG,
      ...firebase.config,
      brand: { id: 'test', name: 'Test', url: 'https://brand.test' },
      payment: paymentConfig(),
      auth: { config: { redirects: { authenticated: ACCOUNT, unauthenticated: '/signin' }, ...auth } },
      ...config,
    }, account);

    return {
      ...opened,
      account,
      write(changes) {
        record = { ...record, ...changes };
        return firebase.seed(`users/${account.uid}`, record);
      },
      reads: () => opened.call(() => window.reads),
    };
  }

  /** The account page of such a person, started and drawn; `shows()` is their name in the form, and the plan on the billing card. */
  async function accountPage(t, doc, routes = {}, config = {}) {
    const opened = await signedIn(ACCOUNT, doc, { html: await accountMarkup(), routes, config });
    await opened.call(async ({ omega, guard, accountPage: page }) => {
      guard.default({ omega });
      await page.start();
    });
    await opened.page.waitForSelector('#profile-form[data-form-state="ready"]', wait);

    const shows = () => opened.call((loaded, first, last, plan) => (
      { first: document.querySelector(first).value, last: document.querySelector(last).value, plan: document.querySelector(plan).textContent }
    ), FIRST, LAST, PLAN);
    return { ...opened, shows, until: (expected) => t.waitFor(async () => assert.deepStrictEqual(await shows(), expected), wait) };
  }

  async function type(page, field, text) {
    await page.$eval(field, ($field) => { $field.value = ''; });
    await page.type(field, text);
  }

  test('text a person has typed in the profile form stays when their plan changes, and the billing card shows the new plan', async (t) => {
    const { page, write, until } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    await until({ first: 'Ada', last: 'Lovelace', plan: 'Basic' });
    await type(page, FIRST, 'Grace');

    await write(paidAccount());

    await until({ first: 'Grace', last: 'Lovelace', plan: 'Premium' });
  });

  test('the menu tells a screen reader which section is open', async (t) => {
    const { page, call } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    const opensOn = (section) => t.waitFor(async () => assert.deepStrictEqual(
      await page.$$eval('#account-nav [aria-current="true"]', ($links) => $links.map(($link) => $link.dataset.section)), [section],
    ), wait);

    await opensOn('profile');
    await call(() => { window.location.hash = '#billing'; });
    await opensOn('billing');
  });

  test('a profile that was saved is shown as it was saved, and the page read the account no second time', async (t) => {
    const { page, call, account, reads, until } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    await until({ first: 'Ada', last: 'Lovelace', plan: 'Basic' });
    const before = await reads();
    await type(page, FIRST, 'Grace');
    await type(page, LAST, 'Hopper');

    await page.click('#profile-form button[type="submit"]');

    await t.waitFor(async () => assert.deepStrictEqual(
      await call(({ omega }) => { const { first, last } = omega.auth.user.personal.name; return { first, last }; }), { first: 'Grace', last: 'Hopper' },
    ), wait);
    await t.waitFor(async () => {
      const { personal, subscription } = await firebase.read(`users/${account.uid}`);
      assert.deepStrictEqual([personal.name.first, personal.name.last], ['Grace', 'Hopper'], 'the server has it');
      assert.deepStrictEqual(subscription, FREE_ACCOUNT.subscription, 'and the rest of the record beside it');
    }, wait);
    await page.waitForSelector('#profile-form[data-form-state="ready"]', wait);
    await until({ first: 'Grace', last: 'Hopper', plan: 'Basic' });
    assert.deepStrictEqual([before, await reads()], [1, 1]);
  });

  test('the list of sessions is asked for as the page opens, and not again when the account changes', async (t) => {
    const { requests, write, until } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    const asked = () => requests('GET /omega/user/sessions').length;
    await t.waitFor(() => assert.strictEqual(asked(), 1), wait);

    await write(paidAccount());
    await until({ first: 'Ada', last: 'Lovelace', plan: 'Premium' });

    assert.strictEqual(await happensWithin(t, () => assert.ok(asked() > 1), { timeout: 750, interval: 1 }), false);
  });

  const END_ALL = 'DELETE /omega/user/sessions';

  /** Press "Sign out of all sessions" on such a page, and say yes to the question. */
  async function endAllSessions(page) {
    const form = '#signout-all-sessions-form';
    page.once('dialog', (dialog) => dialog.accept());
    await page.waitForSelector(`${form}[data-form-state="ready"]`, wait);
    // Its section is not the one on screen
    await page.$eval(`${form} button[type="submit"]`, ($button) => $button.click());
  }

  test('the list of sessions is asked for again after an answer that failed, and after "Sign out of all sessions"', async (t) => {
    let answer = { status: 500, body: 'Internal error' };
    const { page, call, account, requests, write } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT }, {
      [SESSIONS]: () => answer,
      [END_ALL]: { json: { sessions: 2 } },
      // Where the page leads whoever is signed out: left unanswered, it stays to be signed in on again
      'GET /signin': { abort: true },
    });
    const asksAgain = (before) => t.waitFor(() => assert.ok(requests(SESSIONS).length > before), wait);
    await asksAgain(0);

    const failed = requests(SESSIONS).length;
    answer = { json: {} };
    await write(paidAccount());
    await asksAgain(failed);

    const listed = requests(SESSIONS).length;
    await endAllSessions(page);
    await t.waitFor(() => assert.strictEqual(requests('GET /signin').length, 1), wait);
    const [{ headers }, ...more] = requests(END_ALL);
    assert.deepStrictEqual([claimsOf(headers.authorization).sub, more.length], [account.uid, 0], 'the backend was asked while the person was still signed in');

    await call(({ omega }, { email, password }) => omega.auth.signInWithEmailAndPassword(email, password).then(() => {}), account);
    await asksAgain(listed);
  });

  test('"Sign out of all sessions" that fails says so, and leaves the person signed in with the button to press again', async (t) => {
    const { page, call, account, requests } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT }, { [END_ALL]: { status: 403, body: 'Not today' } });

    await endAllSessions(page);

    // The page has a warning of its own in the same dress, over the sign-in link
    await t.waitFor(async () => assert.match(await page.$eval('[role="alert"].alert-danger', ($alert) => $alert.textContent), /Not today/), wait);
    await page.waitForSelector('#signout-all-sessions-form[data-form-state="ready"]', wait);
    assert.strictEqual(requests(END_ALL).length, 1);
    assert.strictEqual(await call(({ omega }) => omega.firebaseAuth.currentUser?.uid ?? null), account.uid);
  });

  test('"Sign out of all sessions" on a brand with no backend signs the person out here, and asks nobody', async (t) => {
    const { page, requests } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT }, { 'GET /signin': { abort: true } }, { backend: false });

    await endAllSessions(page);

    await t.waitFor(() => assert.strictEqual(requests('GET /signin').length, 1), wait);
    assert.strictEqual(requests(END_ALL).length, 0);
  });

  test('the purchase a person has picked for a refund stays picked when their account changes', async (t) => {
    const { page, write, until } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    const picked = () => page.$eval(SUBJECT, ($subject) => $subject.value);
    await page.waitForSelector(`${SUBJECT} option[value="${SECOND.id}"]`, wait);
    assert.strictEqual(await picked(), FIRST_ORDER.id, 'the precondition: the form stands on the first of the two');
    await page.select(SUBJECT, SECOND.id);

    // The change offers the subscription as well, ahead of both
    await write(paidAccount({ cancellation: { pending: true } }));
    await until({ first: 'Ada', last: 'Lovelace', plan: 'Premium' });
    await page.waitForSelector(`${SUBJECT} option[value=""]`, wait);

    assert.strictEqual(await picked(), SECOND.id);
  });

  // ---- Another person on the same page ---------------------------------------

  const ORDERS = 'GET /omega/user/orders';
  const SESSIONS = 'GET /omega/user/sessions';

  /**
   * Ada's account page, and Bob, who signs in over her: a sign-in link opened in another tab does
   * that, with nobody signed in between the two.
   * @param {Object<string, (isBob: boolean) => object>} answers - The backend's by route key, each told whether Bob asks.
   * @returns {Promise<object>} Her page, with `bobSignsIn()`, `holds(words)`, which of these stand in its
   *   markup or in a field of it, and `subjects()`, what the refund form can be about.
   */
  async function adasPage(t, answers) {
    const bob = await firebase.account({ doc: settledDoc({ ...named('Bob', 'Stone'), ...FREE_ACCOUNT }) });
    const isBob = ({ headers }) => claimsOf(headers.authorization).sub === bob.uid;
    const opened = await accountPage(
      t,
      { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT },
      Object.fromEntries(Object.entries(answers).map(([key, answer]) => [key, (request) => answer(isBob(request))])),
    );

    return {
      ...opened,
      async bobSignsIn() {
        await opened.call(async ({ omega }, email, password) => { await omega.auth.signInWithEmailAndPassword(email, password); }, bob.email, bob.password);
        await opened.until({ first: 'Bob', last: 'Stone', plan: 'Basic' });
      },
      holds: (words) => opened.call((loaded, wanted) => {
        const held = [document.body.innerHTML, ...[...document.querySelectorAll('input')].map(({ value }) => value)].join('\n');
        return wanted.filter((word) => held.includes(word));
      }, words),
      subjects: () => opened.page.$$eval(`${SUBJECT} option`, ($options) => $options.map(({ value }) => value)),
    };
  }

  test('a person who signs in over another sees none of their purchases, sessions or sign-in link, neither while their own are awaited nor after', async (t) => {
    const [adas, bobs] = [[FIRST_ORDER.id, '203.0.113.7', 'token-of-ada'], [SECOND.id, '198.51.100.9']];
    const session = (ip) => ({ login: { platform: 'mac', ip, timestampUNIX: 1767312000 } });
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { page, bobSignsIn, holds, subjects } = await adasPage(t, {
      [ORDERS]: async (isBob) => { if (isBob) await arrived; return { json: { orders: [isBob ? SECOND : FIRST_ORDER] } }; },
      [SESSIONS]: async (isBob) => { if (isBob) await arrived; return { json: session(isBob ? '198.51.100.9' : '203.0.113.7') }; },
      'POST /omega/user/token': () => ({ json: { token: 'token-of-ada' } }),
    });
    // The dialog that makes the link stands in the page, closed
    await page.$eval('#signin-link-confirm-input', ($input) => {
      $input.value = document.getElementById('signin-link-confirm-phrase').textContent.trim();
      $input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('signin-link-generate-btn').click();
    });
    await t.waitFor(async () => assert.deepStrictEqual(await holds(adas), adas), wait);

    await bobSignsIn();
    assert.deepStrictEqual(await holds([...adas, ...bobs]), []);
    assert.deepStrictEqual(await subjects(), []);

    arrive();
    await t.waitFor(async () => assert.deepStrictEqual(await holds([...adas, ...bobs]), bobs), wait);
    assert.deepStrictEqual(await subjects(), [SECOND.id]);
  });

  test('a person whose own purchases cannot be read is offered none of the person before', async (t) => {
    const { bobSignsIn, holds, subjects } = await adasPage(t, {
      [ORDERS]: (isBob) => (isBob ? { status: 500, body: 'Internal error' } : { json: { orders: [FIRST_ORDER] } }),
    });
    await t.waitFor(async () => assert.deepStrictEqual(await subjects(), [FIRST_ORDER.id]), wait);

    await bobSignsIn();
    await t.waitFor(async () => assert.deepStrictEqual(await holds(['We could not load your purchases right now']), ['We could not load your purchases right now']), wait);

    assert.deepStrictEqual([await holds([FIRST_ORDER.id]), await subjects()], [[], []]);
  });

  test('purchases and sessions that come once another person has signed in are not shown', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { requests, bobSignsIn, holds } = await adasPage(t, {
      [ORDERS]: async (isBob) => { if (!isBob) await arrived; return { json: { orders: isBob ? [] : [FIRST_ORDER] } }; },
      [SESSIONS]: async (isBob) => { if (!isBob) await arrived; return { json: isBob ? {} : { login: { platform: 'mac', ip: '203.0.113.7' } } }; },
    });
    await t.waitFor(() => assert.deepStrictEqual([requests(ORDERS).length, requests(SESSIONS).length], [1, 1], 'precondition: hers are asked for'), wait);
    await bobSignsIn();
    await t.waitFor(async () => assert.deepStrictEqual(await holds(['You have not made any purchases yet']), ['You have not made any purchases yet']), wait);

    arrive();

    const isShown = async () => assert.notDeepStrictEqual(await holds([FIRST_ORDER.id, '203.0.113.7']), []);
    assert.strictEqual(await happensWithin(t, isShown, { timeout: 750, interval: 50 }), false);
  });

  test('"Sign out of all sessions" that is answered once another person has signed in leaves that person signed in', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { page, call, requests, bobSignsIn } = await adasPage(t, {
      [END_ALL]: async () => { await arrived; return { json: { sessions: 2 } }; },
    });
    await endAllSessions(page);
    await t.waitFor(() => assert.strictEqual(requests(END_ALL).length, 1), wait);
    await bobSignsIn();

    arrive();
    await page.waitForSelector('#signout-all-sessions-form[data-form-state="ready"]', wait);

    assert.strictEqual(await call(({ omega }) => omega.firebaseAuth.currentUser !== null), true);
  });

  test('an open data request section turns to the next person\'s own request', async (t) => {
    const request = (status) => ({ json: { request: { id: status, status, metadata: { created: { timestamp: '2026-03-05T12:00:00.000Z' } } } } });
    const { page, call, bobSignsIn } = await adasPage(t, {
      'GET /omega/user/data-request': (isBob) => request(isBob ? 'completed' : 'pending'),
    });
    const says = (title) => t.waitFor(async () => assert.strictEqual(await page.$eval('#data-request-status-title', ($title) => $title.textContent), title), wait);
    await call(() => { window.location.hash = '#data-request'; });
    await says('Request pending');

    await bobSignsIn();

    await says('Your data is ready');
  });

  test('an admin page is left the moment the role is taken away', async (t) => {
    const { call, write, requests } = await signedIn(ADMIN, { roles: { admin: true } }, { auth: { policy: 'authenticated', roles: { admin: true } } });
    const left = () => requests(`GET ${ACCOUNT}`).length;
    // The guard hears the account that landed, and has a turn to act on it
    await call(async ({ omega, guard }) => {
      guard.default({ omega });
      await new Promise((resolve) => { omega.auth.listen({}, () => setTimeout(resolve, 0)); });
    });
    assert.strictEqual(left(), 0, 'an admin stays');

    await write({ roles: { admin: false } });

    await t.waitFor(() => assert.strictEqual(left(), 1), wait);
  });
});
