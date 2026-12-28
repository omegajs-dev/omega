/**
 * Pages that stay open while the account of the person on them changes: the account page's own
 * sections and forms, and the page guard that says who may stay. The first change is the server's
 * account, which comes after the one the browser saved.
 *
 * The REAL page modules over the page a build renders, and Firestore and Auth emulators of the
 * suite's own under the framework's real rules. A change is a write to the person's record there,
 * by the backend or by the page's own save, or another person's sign-in.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const cheerio = require('cheerio');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { startFirebase, handOn, LISTEN } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { describe, test, before, after, needs, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { paymentConfig, paidAccount, refusal, FREE_ACCOUNT, WEEK_FROM_NOW } = require('../../lib/billing-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { claimsOf } = require('../../lib/google-auth.js');
const { shippedPages } = require('../../lib/shipped-page.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const shipped = shippedPages();

const wait = { timeout: SPAWN_TIMEOUT };

const MODULES = {
  theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
  guard: path.join(CORE_DIR, 'js', 'core', 'auth.js'),
  accountPage: path.join(__dirname, '..', '..', 'lib', 'page', 'live-account.js'),
  recorders: path.join(__dirname, '..', '..', 'lib', 'page', 'recorders.js'),
  pixels: path.join(__dirname, '..', '..', 'lib', 'page', 'pixels.js'),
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

// A provider an account can be connected to, and an address that is not the site's
const CONNECTIONS = { twitch: { enabled: true, name: 'Twitch', logo: 'twitch', description: 'Connect your Twitch account' } };
const ELSEWHERE = 'https://provider.test/page';

// Notifications on, as a brand has them by default: only then does the page hold their card. No question comes by itself
const PUSH = { enabled: true, config: { autoRequest: 0 } };

/** The body of the account page as a build renders it, with no file left that it would load. */
async function renderMarkup() {
  const $ = cheerio.load((await buildWith({ ...miniData, connections: CONNECTIONS, client: { pushNotifications: PUSH } }, {}, 'live-account')).get(ACCOUNT));
  $('script, link, iframe, video, source').remove();
  $('img').not('[src^="data:"]').removeAttr('src').removeAttr('srcset');

  return $('body').html();
}

// Built once, for every case's page.
let markup = null;
const accountMarkup = () => {
  markup ||= renderMarkup();
  return markup;
};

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
   * @param {object} [options] - `query`, what stands behind the address, `html`, its body, `auth`, what the page says of who
   *   may see it, `routes`, answers over the suite's, `config`, the brand's over the suite's, and `open`, the `brandPage` it is.
   * @returns {Promise<object>} The page, with `account`, `settings`, its client's config, `write(changes)`, which lays them
   *   over the record, and `reads()`, how often the page has started to read it.
   */
  async function signedIn(at, doc, { query = '', html = '', auth = { policy: 'authenticated' }, routes = {}, config = {}, open = brandPage } = {}) {
    let record = settledDoc(doc);
    const account = await firebase.account({ doc: record });
    const settings = {
      ...PAGE_CONFIG,
      ...firebase.config,
      pushNotifications: PUSH,
      brand: { id: 'test', name: 'Test', url: 'https://brand.test' },
      payment: paymentConfig(),
      auth: { config: { redirects: { authenticated: ACCOUNT, unauthenticated: '/signin' }, ...auth } },
      ...config,
    };
    const opened = await open({
      url: `https://brand.test${at}${query}`,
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
    await opened.call(async ({ omega }, given, { email, password }) => {
      const { _followAccount: follow, reload } = omega.auth;
      window.reads = 0;
      omega.auth._followAccount = (...args) => { window.reads += 1; return follow.apply(omega.auth, args); };
      omega.auth.reload = (...args) => { window.reads += 1; return reload.apply(omega.auth, args); };

      await omega.initialize(given);
      await omega.auth.signInWithEmailAndPassword(email, password);
      await new Promise((resolve) => { omega.auth.listen({}, ({ user }) => user.authenticated && resolve()); });
    }, settings, account);

    return {
      ...opened,
      account,
      settings,
      write(changes) {
        record = { ...record, ...changes };
        return firebase.seed(`users/${account.uid}`, record);
      },
      reads: () => opened.call(() => window.reads),
    };
  }

  /**
   * The account page of such a person, started and drawn; `shows()` is their name in the form, and the plan on the
   * billing card, and `printed()` each line the page's console was given since it started.
   */
  async function accountPage(t, doc, routes = {}, config = {}, open = brandPage) {
    const opened = await signedIn(ACCOUNT, doc, { html: await accountMarkup(), routes, config, open });
    await opened.call(async ({ omega, guard, accountPage: page, recorders }) => {
      window.printed = [];
      recorders.hearConsole(window.printed);
      guard.default({ omega });
      await page.start();
    });
    await opened.page.waitForSelector('#profile-form[data-form-state="ready"]', wait);

    const shows = () => opened.call((loaded, first, last, plan) => (
      { first: document.querySelector(first).value, last: document.querySelector(last).value, plan: document.querySelector(plan).textContent }
    ), FIRST, LAST, PLAN);
    return {
      ...opened,
      shows,
      until: (expected) => t.waitFor(async () => assert.deepStrictEqual(await shows(), expected), wait),
      printed: () => opened.call(() => window.printed),
    };
  }

  async function type(page, field, text) {
    await page.$eval(field, ($field) => { $field.value = ''; });
    await page.type(field, text);
  }

  // Runs in the page: hold the server's answer about each record it asks for from now on, until `window.answer()`.
  const holdsAnswers = ({ omega: { auth } }) => {
    const { _followAccount: follow } = auth;
    let held = [];
    auth._followAccount = (uid, land) => follow.call(auth, uid, (read) => {
      if (held) held.push(() => land(read));
      else land(read);
    });
    window.isAnswerHeld = () => held.length > 0;
    window.answer = () => {
      const lands = held;
      held = null;
      lands.forEach((land) => land());
    };
  };

  // ---- The account the browser saved ------------------------------------------

  const KEY = 'key-of-ada';
  const ADAS = {
    ...paidAccount(), personal: { name: { first: 'Ada', last: 'Lovelace' }, location: { city: 'London' } }, api: { clientId: 'client-1', privateKey: KEY },
  };

  /**
   * The account page such a person comes back to, their session and their account kept by the browser. The guard is not
   * started: what it does meanwhile is auth/policy.test.js's.
   * @param {object} t - The case.
   * @param {object} doc - Their record, as it was when the browser saved it.
   * @param {object} [options] - `changes`, made to the record since, `query`, what stands behind the address, and
   *   `isConnected`: false for no way to the database, whose answer about the record is held back else.
   * @returns {Promise<object>} The page, with `shows()`, what stands in the profile, on the plan's line and in the field of
   *   the API key, `reachable()`, whether a person can get at `none`, `some` or `all` buttons and fields of the sections,
   *   `synced()`, how often the browser's push subscription was looked at, and `arrive()`, which lets the server answer.
   */
  async function comingBack(t, doc, { changes = {}, query, isConnected = true } = {}) {
    let isDown = false;
    const opened = await signedIn(ACCOUNT, doc, {
      query, html: await accountMarkup(), routes: { [LISTEN]: (request) => (isDown ? { abort: true } : handOn(request)) },
    });
    const { call, page, load, settings } = opened;
    await page.reload();
    // Once no page of theirs is open that would save it
    await opened.write(changes);
    isDown = !isConnected;
    await load(MODULES);
    if (isConnected) await call(holdsAnswers);
    await call(async ({ omega, accountPage: own }, given) => {
      const { notifications } = omega;
      const { syncSubscription } = notifications;
      window.syncs = 0;
      notifications.syncSubscription = (...args) => { window.syncs += 1; return syncSubscription.apply(notifications, args); };
      await omega.initialize(given);
      await own.start();
    }, settings);
    if (isConnected) await t.waitFor(async () => assert.ok(await call(() => window.isAnswerHeld())), wait);

    return {
      ...opened,
      shows: () => call((loaded, first, plan) => ({
        first: document.querySelector(first).value,
        city: document.getElementById('city-input').value,
        plan: document.querySelector(plan).textContent,
        key: document.getElementById('api-key-input').value,
      }), FIRST, PLAN),
      reachable: () => page.$$eval('.account-section :is(button, input, select, textarea)', ($all) => {
        const open = $all.filter(($one) => !$one.closest('[inert]')).length;
        return { 0: 'none', [$all.length]: 'all' }[open] ?? 'some';
      }),
      synced: () => call(() => window.syncs),
      async arrive() {
        if (isConnected) {
          await call(() => window.answer());
          return;
        }
        // The network that comes back is what has the database asked again at once
        isDown = false;
        await page.setOfflineMode(true);
        await page.setOfflineMode(false);
      },
    };
  }

  const SAVED = { first: 'Ada', city: 'London', plan: 'Premium', key: 'Loading...' };

  test('the page opens with the saved account: the name, the city and the plan stand there, the menu works, and no button can be pressed and no field typed in', async (t) => {
    const { page, shows, reachable } = await comingBack(t, ADAS);
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), SAVED), wait);

    await page.type(FIRST, 'Grace');
    assert.deepStrictEqual([await shows(), await reachable()], [SAVED, 'none']);

    await page.$eval('#account-nav [data-section="billing"]', ($link) => $link.click());
    await page.waitForSelector('#billing-section:not(.d-none)', wait);
    assert.strictEqual(await reachable(), 'none');
  });

  test('once the record has been read the sections open with what it says: the new name, and the API key in its field', async (t) => {
    const { page, shows, reachable, arrive } = await comingBack(t, ADAS, { changes: { personal: { ...ADAS.personal, name: { first: 'Augusta', last: 'King' } } } });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), SAVED), wait);

    await arrive();

    await t.waitFor(async () => assert.deepStrictEqual(await shows(), { ...SAVED, first: 'Augusta', key: KEY }), wait);
    assert.strictEqual(await reachable(), 'all');
    await type(page, FIRST, 'Grace');
    assert.strictEqual((await shows()).first, 'Grace');
  });

  // The copy holds no key, which is no word of the server's that the person has none
  test('with no connection from the start the sections open on the last known account, and the field of the API key says "Loading..." until the record has been read', async (t) => {
    const { call, shows, reachable, arrive } = await comingBack(t, ADAS, { isConnected: false });
    await t.waitFor(async () => assert.strictEqual(await call(({ omega }) => omega.auth.state?.stale ?? null), true), wait);

    await t.waitFor(async () => assert.strictEqual(await reachable(), 'all'), wait);
    assert.deepStrictEqual(await shows(), SAVED);

    await arrive();

    await t.waitFor(async () => assert.deepStrictEqual(await shows(), { ...SAVED, key: KEY }), wait);
  });

  test('a plan switch asked for on /pricing opens no dialog over a saved account on Basic, and its dialog once the record says that the person has a plan', async (t) => {
    const { page, arrive } = await comingBack(t, { ...ADAS, ...FREE_ACCOUNT }, { changes: paidAccount(), query: '?product=pro&frequency=monthly#billing' });
    const isOpen = () => page.$eval('#change-plan-modal', ($modal) => $modal.classList.contains('show'));

    assert.strictEqual(await happensWithin(t, async () => assert.ok(await isOpen()), { timeout: 750, interval: 50 }), false);

    await arrive();
    await t.waitFor(async () => assert.ok(await isOpen()), wait);
    assert.strictEqual(await page.$eval('#change-plan-options input:checked', ($picked) => $picked.value), 'pro');
  });

  test('the push subscription of this browser is looked at once the record has been read, one time, and not for the saved account', async (t) => {
    const { page, write, synced, arrive } = await comingBack(t, { ...ADAS, ...FREE_ACCOUNT });
    assert.strictEqual(await happensWithin(t, async () => assert.notStrictEqual(await synced(), 0), { timeout: 750, interval: 50 }), false);

    await arrive();
    await t.waitFor(async () => assert.strictEqual(await synced(), 1), wait);

    await write(paidAccount());
    await t.waitFor(async () => assert.strictEqual(await page.$eval(PLAN, ($plan) => $plan.textContent), 'Premium'), wait);
    assert.strictEqual(await synced(), 1);
  });

  // The profile is the first section, so whatever stops with it takes the others along
  const BROKEN = {
    'cannot draw the account': {
      // A birthday that is no date has none the form could show
      doc: { ...ADAS, personal: { birthday: { timestamp: 'no date', timestampUNIX: 1 } } },
      reported: ['Failed to draw the account section: profile'],
    },
    'cannot start, as a brand\'s own page has no form for it,': {
      doc: ADAS,
      without: '#profile-form',
      reported: ['Failed to start the account section: profile', 'Failed to draw the account section: profile'],
    },
  };
  for (const [what, { doc, without, reported }] of Object.entries(BROKEN)) {
    test(`a section that ${what} is reported, and the page opens with the others drawn`, async (t) => {
      const { page, call } = await signedIn(ACCOUNT, doc, { html: await accountMarkup() });

      await call(async ({ accountPage: own, recorders }, missing) => {
        if (missing) document.querySelector(missing).remove();
        window.reported = [];
        recorders.hearCaptures((error) => window.reported.push(error.message));
        await own.start();
      }, without);

      await page.waitForSelector('#loading-section.d-none', wait);
      await page.waitForSelector('#profile-section:not(.d-none)', wait);
      await t.waitFor(async () => assert.deepStrictEqual(await call((loaded, plan) => ({
        plan: document.querySelector(plan).textContent,
        key: document.getElementById('api-key-input').value,
        orders: document.getElementById('orders-list').textContent.includes('100 Credits'),
      }), PLAN), { plan: 'Premium', key: KEY, orders: true }), wait);
      assert.deepStrictEqual(await call(() => window.reported), reported);
    });
  }

  test('text a person has typed in the profile form stays when their plan changes, and the billing card shows the new plan', async (t) => {
    const { page, write, until } = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    await until({ first: 'Ada', last: 'Lovelace', plan: 'Basic' });
    await type(page, FIRST, 'Grace');

    await write(paidAccount());

    await until({ first: 'Grace', last: 'Lovelace', plan: 'Premium' });
  });

  /**
   * The account page of a person whose views are counted, with `opensOnce(expected)`: `views`, the sections opened so far,
   * and `asked`, how often one of them asked for a data request, come to that and stay so.
   */
  async function countedPage(t) {
    const page = await accountPage(t, { ...named('Ada', 'Lovelace'), ...FREE_ACCOUNT });
    const { call, requests } = page;
    await call(({ omega, pixels }) => {
      omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
      pixels.install(['gtag']);
    });
    const opened = async () => ({
      views: await call(({ pixels }) => pixels.told.filter(([, , name]) => name === 'user_section_view').map(([, , , { section_name: section }]) => section)),
      asked: requests(DATA_REQUEST).length,
    });

    return {
      ...page,
      async opensOnce(expected) {
        await t.waitFor(async () => assert.deepStrictEqual(await opened(), expected), wait);
        const opensAgain = await happensWithin(t, async () => assert.notDeepStrictEqual(await opened(), expected), { timeout: 750, interval: 50 });
        assert.strictEqual(opensAgain, false, JSON.stringify(await opened()));
      },
    };
  }

  test('one click on the menu, and one choice in the list a phone has, opens a section once: one view is counted for it, and it asks once for what it shows', async (t) => {
    const { page, opensOnce } = await countedPage(t);

    await page.$eval('#account-nav [data-section="data-request"]', ($link) => $link.click());
    await opensOnce({ views: ['data-request'], asked: 1 });

    await page.select('#mobile-nav-select', 'billing');
    await page.waitForSelector('#billing-section:not(.d-none)', wait);
    await opensOnce({ views: ['data-request', 'billing'], asked: 1 });
  });

  test('an address that names no section opens the profile once: one view is counted for it', async (t) => {
    const { page, call, opensOnce } = await countedPage(t);
    await page.$eval('#account-nav [data-section="billing"]', ($link) => $link.click());
    await opensOnce({ views: ['billing'], asked: 0 });

    await call(() => { window.location.hash = '#nowhere'; });

    await page.waitForSelector('#profile-section:not(.d-none)', wait);
    await opensOnce({ views: ['billing', 'profile'], asked: 0 });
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

  test('a page that is opened and saved leaves neither the account nor what was typed in the console', async (t) => {
    const { page, account, until, printed } = await accountPage(t, { ...named('Quentin', 'Featherstone'), ...FREE_ACCOUNT }, {}, {}, shipped.brandPage);
    await until({ first: 'Quentin', last: 'Featherstone', plan: 'Basic' });
    await type(page, FIRST, 'Ottoline');
    await type(page, LAST, 'Byrd');

    await page.click('#profile-form button[type="submit"]');
    await t.waitFor(async () => assert.strictEqual((await firebase.read(`users/${account.uid}`)).personal.name.last, 'Byrd'), wait);
    await page.waitForSelector('#profile-form[data-form-state="ready"]', wait);

    const words = [account.email, 'Quentin', 'Featherstone', 'Ottoline', 'Byrd'];
    assert.deepStrictEqual((await printed()).filter((line) => words.some((word) => line.includes(word))), []);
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
   * @param {Object<string, (isBob: boolean, request: object) => object>} answers - The backend's by route key, each told whether
   *   Bob asks.
   * @param {object} [options] - `adas` and `bobs`, the subscription in the record of each, free unless told, and `config`,
   *   the brand's over the suite's.
   * @returns {Promise<object>} Her page, with `bobSignsIn()`, `savedBobSignsIn()`, whose own account the browser has saved
   *   and the server's answer about him waits for `answersForBob()`, `bobWrites(changes)`, which lays them over his record,
   *   `holds(words)`, which of these stand in its markup or in a field of it, and `subjects()`, what the refund form can be about.
   */
  async function adasPage(t, answers = {}, { adas = FREE_ACCOUNT, bobs = FREE_ACCOUNT, config } = {}) {
    const record = settledDoc({ ...named('Bob', 'Stone'), ...bobs });
    const bob = await firebase.account({ doc: record });
    const isBob = ({ headers }) => headers.authorization !== undefined && claimsOf(headers.authorization).sub === bob.uid;
    const opened = await accountPage(
      t,
      { ...named('Ada', 'Lovelace'), ...adas },
      {
        ...Object.fromEntries(Object.entries(answers).map(([key, answer]) => [key, (request) => answer(isBob(request), request)])),
        [`GET ${ELSEWHERE}`]: { abort: true },
      },
      config,
    );
    const bobSignsIn = async () => {
      await opened.call(async ({ omega }, email, password) => { await omega.auth.signInWithEmailAndPassword(email, password); }, bob.email, bob.password);
      await opened.until({ first: 'Bob', last: 'Stone', plan: bobs.subscription.product.name });
    };

    return {
      ...opened,
      bobSignsIn,
      async savedBobSignsIn() {
        await opened.call(holdsAnswers);
        // Another tab of this browser had him signed in
        await opened.call(({ omega }, saved) => { omega.storage.set('auth', saved); }, savedAccount(new User(record, bob)));
        await bobSignsIn();
      },
      answersForBob: () => opened.call(() => window.answer()),
      bobWrites: (changes) => firebase.seed(`users/${bob.uid}`, { ...record, ...changes }),
      holds: (words) => opened.call((loaded, wanted) => {
        const held = [document.body.innerHTML, ...[...document.querySelectorAll('input')].map(({ value }) => value)].join('\n');
        return wanted.filter((word) => held.includes(word));
      }, words),
      subjects: () => opened.page.$$eval(`${SUBJECT} option`, ($options) => $options.map(({ value }) => value)),
    };
  }

  const session = (ip) => ({ login: { platform: 'mac', ip, timestampUNIX: 1767312000 } });

  /** Have the page make the sign-in link of whoever is on it: the dialog with its form stands there, closed. */
  const asksForLink = (page) => page.$eval('#signin-link-confirm-input', ($input) => {
    $input.value = document.getElementById('signin-link-confirm-phrase').textContent.trim();
    $input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('signin-link-generate-btn').click();
  });

  test('a person who signs in over another sees none of their purchases, sessions or sign-in link, neither while their own are awaited nor after', async (t) => {
    const [adas, bobs] = [[FIRST_ORDER.id, '203.0.113.7', 'token-of-ada'], [SECOND.id, '198.51.100.9']];
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { page, bobSignsIn, holds, subjects } = await adasPage(t, {
      [ORDERS]: async (isBob) => { if (isBob) await arrived; return { json: { orders: [isBob ? SECOND : FIRST_ORDER] } }; },
      [SESSIONS]: async (isBob) => { if (isBob) await arrived; return { json: session(isBob ? '198.51.100.9' : '203.0.113.7') }; },
      'POST /omega/user/token': () => ({ json: { token: 'token-of-ada' } }),
    });
    await asksForLink(page);
    await t.waitFor(async () => assert.deepStrictEqual(await holds(adas), adas), wait);

    await bobSignsIn();
    assert.deepStrictEqual(await holds([...adas, ...bobs]), []);
    assert.deepStrictEqual(await subjects(), []);

    arrive();
    await t.waitFor(async () => assert.deepStrictEqual(await holds([...adas, ...bobs]), bobs), wait);
    assert.deepStrictEqual(await subjects(), [SECOND.id]);
  });

  // His saved account is drawn at once, while hers is still the last one the server has answered
  test('what was asked for one person and comes while the saved account of the next stands on the page is not shown: no purchase, session, sign-in link, refund or new API key, nor once his record has been read', async (t) => {
    const LINK = 'POST /omega/user/token';
    const NEW_KEY = 'POST /omega/user/api-keys';
    const adas = [FIRST_ORDER.id, '203.0.113.7', 'token-of-ada', 'new-key-of-ada'];
    const bobs = [SECOND.id, '198.51.100.9', 'key-of-bob'];
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    const answers = (hers, his) => async (isBob) => { if (!isBob) await arrived; return { json: isBob ? his : hers }; };
    const { page, requests, savedBobSignsIn, answersForBob, holds, subjects } = await adasPage(t, {
      [ORDERS]: answers({ orders: [FIRST_ORDER] }, { orders: [SECOND] }),
      [SESSIONS]: answers(session('203.0.113.7'), session('198.51.100.9')),
      [LINK]: answers({ token: 'token-of-ada' }),
      [NEW_KEY]: answers({ privateKey: 'new-key-of-ada' }),
    }, { bobs: { ...FREE_ACCOUNT, api: { clientId: 'client-2', privateKey: 'key-of-bob' } } });
    await asksForLink(page);
    page.once('dialog', (dialog) => dialog.accept());
    await page.waitForSelector('#reset-api-key-form[data-form-state="ready"]', wait);
    await page.$eval('#reset-api-key-form button[type="submit"]', ($button) => $button.click());
    await t.waitFor(() => assert.deepStrictEqual([ORDERS, SESSIONS, LINK, NEW_KEY].map((key) => requests(key).length), [1, 1, 1, 1], 'the premise: each is asked for her'), wait);
    await savedBobSignsIn();
    const hers = async () => ({ page: await holds(adas), refund: (await subjects()).filter((id) => id === FIRST_ORDER.id) });
    const showsNoneOfHers = async () => {
      const isShown = await happensWithin(t, async () => assert.notDeepStrictEqual(await hers(), { page: [], refund: [] }), { timeout: 750, interval: 50 });
      assert.strictEqual(isShown, false, JSON.stringify(await hers()));
    };

    arrive();
    await showsNoneOfHers();

    await answersForBob();
    await t.waitFor(async () => assert.deepStrictEqual([await holds([...adas, ...bobs]), await subjects()], [bobs, [SECOND.id]]), wait);
    await showsNoneOfHers();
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

  const DATA_REQUEST = 'GET /omega/user/data-request';

  test('an open data request section turns to the next person\'s own request, and is asked for no earlier than it opens', async (t) => {
    const request = (status) => ({ json: { request: { id: status, status, metadata: { created: { timestamp: '2026-03-05T12:00:00.000Z' } } } } });
    const { page, call, requests, bobSignsIn } = await adasPage(t, {
      [DATA_REQUEST]: (isBob) => request(isBob ? 'completed' : 'pending'),
    });
    const says = (title) => t.waitFor(async () => assert.strictEqual(await page.$eval('#data-request-status-title', ($title) => $title.textContent), title), wait);
    assert.deepStrictEqual(requests(DATA_REQUEST), [], 'the first person on the page asks for nothing by coming');
    await call(() => { window.location.hash = '#data-request'; });
    await says('Request pending');

    await bobSignsIn();

    await says('Your data is ready');
  });

  // ---- The billing card of the next person -----------------------------------

  const UNDO = 'POST /omega/payments/uncancel';
  const SWITCH = 'POST /omega/payments/plan';
  const OFFER = 'POST /omega/payments/winback';
  const CANCEL = 'POST /omega/payments/cancel';

  const GOES_ON = paidAccount();
  const ENDS_SOON = paidAccount({ cancellation: { pending: true, date: { timestampUNIX: WEEK_FROM_NOW } } });

  const REFUSED = refusal('not-supported-by-provider', 'Your payment provider cannot do that.');
  const TAKEN = { json: { success: true, discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'once' } } };
  const DONE = { json: { success: true } };

  // Press a button that opens a dialog, and wait until it stands: Bootstrap takes no press before. Runs in the page.
  const opens = async (loaded, button, dialog) => {
    const stands = new Promise((resolve) => { document.getElementById(dialog).addEventListener('shown.bs.modal', resolve, { once: true }); });
    document.getElementById(button).click();
    await stands;
  };
  const opensPlans = ({ call }) => call(opens, 'change-plan-btn', 'change-plan-modal');
  const opensOffer = ({ call }) => call(opens, 'cancel-subscription-trigger-btn', 'cancel-winback-modal');

  // What a person does on the card, up to the press that asks the backend.
  const PRESSES = {
    undo: ({ call }) => call(() => { document.getElementById('uncancel-confirm-btn').click(); }),
    async plan(opened) {
      await opensPlans(opened);
      await opened.call(() => {
        document.querySelector('#change-plan-options input[value="pro"]').click();
        document.getElementById('change-plan-confirm-btn').click();
      });
    },
    async offer(opened) {
      await opensOffer(opened);
      await opened.call(() => { document.getElementById('cancel-winback-accept-btn').click(); });
    },
    cancel: ({ call }) => call(() => {
      document.querySelector('#cancel-reasons-container input').click();
      document.getElementById('cancel-confirm-checkbox').click();
      document.getElementById('cancel-subscription-btn').click();
    }),
  };

  /** Put the billing section on screen, as a person does who goes on to press something in it. */
  async function openBilling({ call, page }) {
    await call(() => { window.location.hash = '#billing'; });
    await page.waitForSelector('#billing-section:not(.d-none)', wait);
  }

  // The dialogs and the folds of the card that are open, by id. Runs in the page.
  const openParts = () => [...document.querySelectorAll('#billing-section .modal.show, #billing-section .collapse.show')].map(({ id }) => id);

  // Which of the card's plan buttons a person has. Runs in the page.
  const planButtons = () => [...document.querySelectorAll('.plan-action-btn')].filter(($button) => !$button.hidden).map(({ id }) => id);

  test('a person has their own buttons and discount offer, whatever the one before was refused or took', async (t) => {
    const opened = await adasPage(t, { [SWITCH]: () => REFUSED, [OFFER]: () => TAKEN, [UNDO]: () => REFUSED }, { adas: GOES_ON, bobs: ENDS_SOON });
    const { call, write, bobSignsIn, bobWrites } = opened;
    const has = (...ids) => t.waitFor(async () => assert.deepStrictEqual(await call(planButtons), ids), wait);
    await openBilling(opened);
    await has('change-plan-btn', 'manage-billing-btn');
    await PRESSES.plan(opened);
    await has('manage-billing-btn');
    await PRESSES.offer(opened);
    await t.waitFor(async () => assert.strictEqual(await call(({ omega }) => omega.bindings.getContext().billing.discount.show), true, 'the premise: she took it'), wait);
    await write(ENDS_SOON);
    await has('uncancel-plan-btn', 'manage-billing-btn');
    await PRESSES.undo(opened);
    await has('manage-billing-btn');

    await bobSignsIn();
    assert.deepStrictEqual(await call(planButtons), ['uncancel-plan-btn', 'manage-billing-btn']);

    await bobWrites(GOES_ON);
    await has('change-plan-btn', 'manage-billing-btn');
    await opensOffer(opened);
  });

  test('a dialog and a fold the last person left open are closed for the next', async (t) => {
    const opened = await adasPage(t, {}, { adas: GOES_ON, bobs: GOES_ON });
    const { call, page, bobSignsIn } = opened;
    await openBilling(opened);
    await opensOffer(opened);
    await call(() => { document.getElementById('cancel-winback-decline-btn').click(); });
    await page.waitForSelector('#cancel-subscription-accordion.show', wait);
    await opensPlans(opened);
    assert.deepStrictEqual((await call(openParts)).sort(), ['cancel-subscription-accordion', 'change-plan-modal']);

    await bobSignsIn();

    assert.deepStrictEqual(await call(openParts), []);
    // The dark behind a dialog goes once it has faded
    await t.waitFor(async () => assert.strictEqual(await page.$('.modal-backdrop'), null), wait);
  });

  for (const [what, press, key, bobs, answer] of [
    ['an undo', PRESSES.undo, UNDO, ENDS_SOON, DONE],
    ['a refused undo', PRESSES.undo, UNDO, ENDS_SOON, REFUSED],
    ['a new plan', PRESSES.plan, SWITCH, GOES_ON, DONE],
    ['a refused plan', PRESSES.plan, SWITCH, GOES_ON, REFUSED],
    ['the discount offer', PRESSES.offer, OFFER, GOES_ON, TAKEN],
    ['a refused offer', PRESSES.offer, OFFER, GOES_ON, REFUSED],
    ['a cancel', PRESSES.cancel, CANCEL, GOES_ON, DONE],
  ]) {
    test(`the answer to ${what} that comes once another person has signed in leaves their card as it is`, async (t) => {
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      const opened = await adasPage(t, { [key]: async () => { await arrived; return answer; } }, { adas: bobs, bobs });
      const { call, page, requests, bobSignsIn } = opened;
      const billing = () => call(({ omega }) => omega.bindings.getContext().billing);
      await openBilling(opened);
      await press(opened);
      await t.waitFor(() => assert.strictEqual(requests(key).length, 1), wait);
      await bobSignsIn();
      const his = await billing();

      arrive();
      // The notice that answers the press still shows
      await page.waitForSelector('body > .alert', wait);

      assert.deepStrictEqual(await billing(), his);
      assert.deepStrictEqual(await call(openParts), []);
    });
  }

  // ---- The forms of the next person ------------------------------------------

  test('what the last person typed and ticked in the refund, cancel, delete and data request forms is gone', async (t) => {
    const TYPED = ['#refund-feedback', '#cancel-feedback', '#delete-reason', '#data-request-reason'];
    const TICKED = ['#refund-confirm-checkbox', '#cancel-confirm-checkbox', '#delete-confirm-checkbox', '#data-request-confirm-checkbox'];
    const { call, bobSignsIn } = await adasPage(t);
    const held = () => call((loaded, typed, ticked) => [
      ...typed.filter((field) => document.querySelector(field).value !== ''),
      ...ticked.filter((field) => document.querySelector(field).checked),
    ], TYPED, TICKED);
    await call((loaded, typed, ticked) => {
      typed.forEach((field) => {
        document.querySelector(field).value = 'Words of Ada';
        document.querySelector(field).dispatchEvent(new Event('input', { bubbles: true }));
      });
      ticked.forEach((field) => document.querySelector(field).click());
    }, TYPED, TICKED);
    assert.deepStrictEqual(await held(), [...TYPED, ...TICKED]);

    await bobSignsIn();

    assert.deepStrictEqual(await held(), []);
  });

  // The database itself never tells a page of a save once somebody else is signed in, so what is
  // late here is its word on the way back to the page.
  test('a profile that is saved once another person has signed in leaves that person\'s fields their own', async (t) => {
    const { page, call, shows, bobSignsIn } = await adasPage(t);
    await call(({ omega }) => {
      const { doc } = omega.firestore;
      omega.firestore.doc = (...at) => {
        const ref = doc.apply(omega.firestore, at);
        return {
          ...ref,
          async set(...given) {
            await ref.set(...given);
            await new Promise((resolve) => { window.tellSaved = resolve; });
          },
        };
      };
    });
    await type(page, FIRST, 'Grace');
    await page.$eval('#profile-form button[type="submit"]', ($button) => $button.click());
    await page.waitForFunction(() => window.tellSaved, wait);
    await bobSignsIn();

    await call(() => { window.tellSaved(); });
    await page.waitForSelector('body > .alert', wait);

    assert.deepStrictEqual(await shows(), { first: 'Bob', last: 'Stone', plan: 'Basic' });
  });

  test('an account that is deleted once another person has signed in leaves that person signed in, and tells them nothing of it', async (t) => {
    const DELETE = 'DELETE /omega/user';
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { call, page, requests, bobSignsIn } = await adasPage(t, {
      [DELETE]: async () => { await arrived; return { json: { success: true } }; },
      // Where the page leads whoever is signed out
      'GET /signin': () => ({ abort: true }),
    });
    page.once('dialog', (dialog) => dialog.accept('DELETE'));
    await call(() => {
      ['delete-confirm-checkbox', 'delete-data-request-checkbox', 'delete-account-btn'].forEach((id) => document.getElementById(id).click());
    });
    await t.waitFor(() => assert.strictEqual(requests(DELETE).length, 1), wait);
    await bobSignsIn();
    const seen = () => call(({ omega }) => ({
      uid: omega.firebaseAuth.currentUser?.uid ?? null, lines: [...document.querySelectorAll('body > .alert')].map(($alert) => $alert.textContent),
    }));
    const his = await seen();

    arrive();

    assert.deepStrictEqual(his.lines, []);
    assert.strictEqual(await happensWithin(t, async () => assert.notDeepStrictEqual(await seen(), his), { timeout: 750, interval: 50 }), false);
  });

  for (const [what, { press, key, isIt = () => true, answer, ...options }] of Object.entries({
    '"Manage billing"': { press: '#manage-billing-btn', key: 'POST /omega/payments/portal', answer: { json: { url: ELSEWHERE } }, adas: GOES_ON },
    '"Connect"': {
      press: '#connection-form-twitch button[data-action="connect"]', key: 'GET /omega/user/connections', answer: { json: { url: ELSEWHERE } }, config: { connections: CONNECTIONS },
    },
    '"Download"': {
      press: '#data-request-download-btn', key: DATA_REQUEST, isIt: ({ query }) => query.action === 'download', answer: { json: { data: { name: 'Ada' } } },
    },
  })) {
    test(`the answer to ${what} that comes once another person has signed in opens no page and saves no file`, async (t) => {
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      const { call, page, requests, bobSignsIn } = await adasPage(t, {
        [key]: async (isBob, request) => {
          if (!isIt(request)) return { json: { request: null } };
          await arrived;
          return answer;
        },
      }, options);
      // What the browser would do next, noted in its place: the page it would open and the file it would save
      await call(() => {
        window.left = [];
        window.open = (address) => { window.left.push(address); };
        HTMLAnchorElement.prototype.click = function click() { window.left.push(this.download); };
      });
      await page.waitForSelector(`${press}:not([disabled])`, wait);
      await page.$eval(press, ($button) => $button.click());
      await t.waitFor(() => assert.strictEqual(requests(key).filter(isIt).length, 1), wait);
      await bobSignsIn();

      arrive();

      const leaves = async () => assert.notDeepStrictEqual([...await call(() => window.left), ...requests(`GET ${ELSEWHERE}`)], []);
      assert.strictEqual(await happensWithin(t, leaves, { timeout: 750, interval: 50 }), false);
    });
  }

  test('the answer to "Disconnect" that comes once another person has signed in takes none of their connections away', async (t) => {
    const DISCONNECT = 'DELETE /omega/user/connections';
    const FORM = '#connection-form-twitch-77';
    // Each has connected the one account their team shares
    const team = { type: 'oauth2', token: { access_token: 'access-77' }, identity: { id: '77', name: 'The team' } };
    const shared = { ...FREE_ACCOUNT, connections: { twitch: { 77: team } } };
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { call, page, requests, bobSignsIn } = await adasPage(t, {
      [DISCONNECT]: async () => { await arrived; return { json: { success: true } }; },
    }, { adas: shared, bobs: shared, config: { connections: CONNECTIONS } });
    const his = () => call(({ omega }, form) => ({
      connected: Object.keys(omega.auth.user.connections.twitch), form: document.querySelector(form)?.dataset.formState ?? null,
    }), FORM);
    page.once('dialog', (dialog) => dialog.accept());
    await page.waitForSelector(`${FORM}[data-form-state="ready"]`, wait);
    await page.$eval(`${FORM} button[data-action="disconnect"]`, ($button) => $button.click());
    await t.waitFor(() => assert.strictEqual(requests(DISCONNECT).length, 1), wait);
    await bobSignsIn();

    arrive();
    await t.waitFor(async () => assert.notStrictEqual((await his()).form, 'submitting'), wait);

    assert.deepStrictEqual(await his(), { connected: ['77'], form: 'ready' });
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
