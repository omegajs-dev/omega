/**
 * Where a person lands after signing in: the address a page names in `returnUrl`,
 * kept for the tab from one auth page to the next, honored by every way of signing
 * in, and forgotten once followed (docs/web/libs.md, the auth cluster).
 *
 * A case walks the built pages as a person does, over the real client and the real
 * Firebase SDK, and reads the page the tab ends on.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, signinWith, addressOf, tokenFor, TOKEN, ORIGIN, SHORT_LINKS } = require('../lib/auth-site.js');
const { CART_ROUTES, WALLET_ROUTES } = require('../lib/checkout-boot.js');
const { googleTrip, session, claimsOf, AUTH } = require('../lib/google-auth.js');
const { NOT_AGREED } = require('../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };

// Where the backend deletes the account a sign-in made by accident.
const DELETE = 'DELETE /omega/user';

// The links between the auth pages, and the one a plain page of a case holds.
const SIGN_UP = 'main a[href="/signup"]';
const SIGN_IN = 'main a[href="/signin"]';
const FORGOT = 'main a[href="/reset"]';
const LINK = '#link';
const linkTo = (address, attributes = '') => `<a id="link" href="${address}" ${attributes}>Go</a>`;

// Each way of signing in on `/signin`: what its address holds, and what the person does there.
const WAYS = {
  'an email sign-in': { query: {}, act: (tab) => tab.signIn() },
  'Google by redirect': { query: {}, act: (tab) => tab.pressGoogle() },
  'Google by popup': { query: { authPopup: 'true' }, act: (tab) => tab.pressGoogle() },
  'a custom token': { query: { authCustomToken: tokenFor('a@brand.test') }, act: () => {} },
  'a private key': { query: { authPrivateKey: 'pk-a@brand.test' }, act: () => {} },
};

const AUTH_PAGES = ['/signin', '/signup', '/reset'];

/** The `href` of each link to an auth page, as the page's markup holds it. */
const authLinks = (tab) => tab.page.evaluate((pages) => [...document.querySelectorAll('main a')]
  .filter(({ pathname }) => pages.includes(pathname))
  .map(($link) => $link.getAttribute('href')), AUTH_PAGES);

/** Put an address in the tab's storage, where an auth page keeps one. */
async function keepInTab(tab, address) {
  await tab.open('/blog');
  await tab.who();
  await tab.page.evaluate((kept) => { window.__omega.storage.session.set('returnUrl', kept); }, address);
}

describe('auth-return-url', () => {
  // ---- Keeping it --------------------------------------------------------

  test('return url: a sign-up reached from the sign-in page lands on the address that page was opened with, and no link carries it', async (t) => {
    const { tab } = await authSite(t);

    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    assert.deepStrictEqual(await authLinks(tab), ['/reset', '/signup']);

    await tab.press(SIGN_UP);
    await tab.form('/signup');
    assert.strictEqual(tab.page.url(), `${ORIGIN}/signup`);
    assert.deepStrictEqual(await authLinks(tab), ['/signin']);

    await tab.signUp();
    await tab.lands('/pricing');
  });

  // Google makes an account at any sign-in, one on the sign-in page included, by either way to it
  for (const way of ['Google by redirect', 'Google by popup']) {
    const { query, act } = WAYS[way];
    const NEW = 'new@brand.test';
    const made = googleTrip({ email: NEW, isNewUser: true });

    test(`return url: an account ${way} makes at a sign-in is deleted by the backend alone, and the sign-up after it still lands on the address`, async (t) => {
      const { tab, requests } = await authSite(t, { routes: { ...made, [DELETE]: { json: { success: true } } } });

      await tab.open(signinWith({ ...query, returnUrl: '/pricing' }));
      await act(tab);
      await t.waitFor(() => assert.deepStrictEqual(
        requests(DELETE).map(({ headers }) => claimsOf(headers.authorization).email), [NEW], 'the account they never agreed to the terms for goes',
      ), wait);
      await t.waitFor(async () => assert.strictEqual(await tab.who(), null, 'and its session with it'), wait);
      await t.waitFor(async () => assert.notStrictEqual((await tab.messages()).length, 0, 'the person is told to sign up'), wait);
      assert.deepStrictEqual(requests(AUTH.delete), []);

      await tab.press(SIGN_UP);
      await tab.signUp(NEW);
      await tab.lands('/pricing');
    });

    test(`return url: on a website with no backend an account ${way} makes at a sign-in stays, and its person lands on the address signed in`, async (t) => {
      const { tab, requests } = await authSite(t, { brand: { targets: { web: { type: 'web' } } }, account: () => NOT_AGREED, routes: made });

      await tab.open(signinWith({ ...query, returnUrl: '/pricing' }));
      await act(tab);

      await tab.lands('/pricing');
      assert.strictEqual(await tab.who(), NEW);
      assert.deepStrictEqual(requests(AUTH.delete), []);
    });
  }

  test('return url: somebody another tab signs in while the account a sign-in made is deleted is led to the address as who they are, and told nothing of that account', async (t) => {
    const OTHER = 'other@brand.test';
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    const { tab, requests } = await authSite(t, {
      routes: {
        ...googleTrip({ email: 'new@brand.test', isNewUser: true }),
        [DELETE]: async () => { await arrived; return { json: { success: true } }; },
        // The page never comes, so what the sign-in page says can still be read
        'GET /pricing': { abort: true },
      },
    });
    await tab.open('/signin?returnUrl=/pricing');
    await tab.pressGoogle();
    await t.waitFor(() => assert.strictEqual(requests(DELETE).length, 1, 'the delete is on its way'), wait);
    await tab.signInOver(OTHER);

    arrive();

    await t.waitFor(async () => assert.ok((await tab.seen()).sentTo.includes(`${ORIGIN}/pricing`)), wait);
    const isTold = async () => assert.ok((await tab.messages()).some((message) => message.includes('This account doesn\'t exist')));
    assert.strictEqual(await happensWithin(t, isTold, { timeout: 750, interval: 50 }), false);
    assert.strictEqual(await tab.who(), OTHER);
  });

  test('return url: a link that names its own page leads there, not back to the page it sits on', async (t) => {
    const { tab } = await authSite(t, { pages: { '/blog': linkTo('/signin?returnUrl=/pricing') } });

    await tab.open('/blog');
    await tab.who();
    await tab.press(LINK);
    await tab.signIn();
    await tab.lands('/pricing');
  });

  test('return url: a sign-in link that has come to lead to a file opens that file, its address untouched', async (t) => {
    const { tab, requests } = await authSite(t, {
      pages: { '/blog': linkTo('/signin') }, routes: { 'GET /files/theme.zip': { body: 'The file' } },
    });

    await tab.open('/blog');
    await tab.who();
    await tab.page.$eval(LINK, ($link) => { $link.href = '/files/theme.zip'; });
    await tab.press(LINK);

    await t.waitFor(() => assert.deepStrictEqual(requests('GET /files/theme.zip').map(({ url }) => url), [`${ORIGIN}/files/theme.zip`]), wait);
  });

  test('return url: the newest address a tab was given wins', async (t) => {
    const { tab } = await authSite(t);

    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    await tab.open('/signin?returnUrl=/dashboard/stream');
    await tab.form('/signin');
    // By way of the sign-up page, so it is the tab's own copy that is read.
    await tab.press(SIGN_UP);
    await tab.form('/signup');
    await tab.press(SIGN_IN);

    await tab.signIn();
    await tab.lands('/dashboard/stream');
  });

  test('return url: two tabs keep an address each', async (t) => {
    const { tab, newTab } = await authSite(t);
    const other = await newTab();

    for (const [one, address] of [[tab, '/pricing'], [other, '/dashboard/stream']]) {
      await one.open(`/signin?returnUrl=${address}`);
      await one.form('/signin');
      await one.press(SIGN_UP);
      await one.form('/signup');
    }
    await other.signUp();

    await other.lands('/dashboard/stream');
    await tab.lands('/pricing');
  });

  test('return url: a reload of the sign-up page keeps the address', async (t) => {
    const { tab } = await authSite(t);

    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    await tab.press(SIGN_UP);
    await tab.form('/signup');
    await tab.page.reload();

    await tab.signUp();
    await tab.lands('/pricing');
  });

  test('return url: a browser that refuses session storage still follows the address bar', async (t) => {
    const { tab } = await authSite(t);
    await tab.page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Access is denied', 'SecurityError'); } });
    });

    await tab.open('/signin?returnUrl=/pricing');
    await tab.signIn();
    await tab.lands('/pricing');
  });

  // ---- A link that names nothing -------------------------------------------

  test('return url: a plain sign-in link leads back to the page it was pressed on, its query included', async (t) => {
    const { tab } = await authSite(t, { pages: { '/blog': linkTo('/signin') } });

    await tab.open('/blog?chat=7');
    await tab.press(LINK);
    await tab.signIn();
    await tab.lands('/blog?chat=7');
  });

  test('return url: a person already signed in who presses that link goes to the default page, or to the address the tab still holds', async (t) => {
    const { tab } = await authSite(t, { pages: { '/blog': linkTo('/signin') } });
    await tab.open('/signin');
    await tab.signIn();
    await tab.lands('/');

    await tab.open('/blog');
    await tab.who();
    await tab.press(LINK);
    await tab.lands('/');

    await keepInTab(tab, '/pricing');
    await tab.press(LINK);
    await tab.lands('/pricing');
  });

  test('return url: a brand\'s own auth page on the way is never led back to, and keeps the page before it', async (t) => {
    const { tab } = await authSite(t, {
      pages: { '/blog': linkTo('/welcome'), '/welcome': { body: linkTo('/signin'), policy: 'unauthenticated' } },
    });

    await tab.open('/blog');
    await tab.press(LINK);
    await t.waitFor(() => assert.strictEqual(tab.page.url(), `${ORIGIN}/welcome`), wait);
    assert.strictEqual(await tab.who(), null, 'precondition: the page has heard that nobody is signed in');
    await tab.press(LINK);

    await tab.signIn();
    await tab.lands('/blog');
  });

  test('return url: "Sign up" opened in a new tab takes the address of the sign-in page it was pressed on', async (t) => {
    const { tab, tabOpenedBy } = await authSite(t);
    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');

    const opened = await tabOpenedBy(() => tab.page.click(SIGN_UP, { button: 'middle' }));
    await opened.signUp();
    await opened.lands('/pricing');
  });

  // The pages a sign-in link can be pressed on that are none to come back to, each with that link.
  const ELSEWHERE = {
    'https://other.test/page': linkTo(`${ORIGIN}/signin`),
    '/__/auth/action': linkTo('/signin'),
    '/unnamed': linkTo('/signin', 'rel="noreferrer"'),
  };
  const elsewhere = () => Object.fromEntries(Object.entries(ELSEWHERE).map(([at, body]) => [`GET ${at}`, { body }]));

  test('return url: a page before on another site, of Firebase\'s own or unnamed is never led back to', async (t) => {
    for (const at of Object.keys(ELSEWHERE)) {
      const { tab } = await authSite(t, { routes: elsewhere() });
      await tab.open(at);
      await tab.press(LINK);
      await tab.signIn();
      await tab.lands('/');
    }
  });

  test('return url: and it leaves the address the tab already had', async (t) => {
    for (const at of Object.keys(ELSEWHERE)) {
      const { tab } = await authSite(t, { routes: elsewhere() });
      await tab.open('/signin?returnUrl=/pricing');
      await tab.form('/signin');

      await tab.open(at);
      await tab.press(LINK);
      await tab.signIn();
      await tab.lands('/pricing');
    }
  });

  // Every short link the framework ships, so one added later is held to it too.
  for (const link of SHORT_LINKS) {
    test(`return url: a link to ${link} that names nothing ends on the default page, and asks for ${link} once`, async (t) => {
      const { tab, requests } = await authSite(t, { pages: { '/blog': linkTo(link) } });
      await tab.open('/blog');
      await tab.press(LINK);

      const arrived = await t.waitFor(() => {
        const { pathname } = new URL(tab.page.url());
        assert.ok(AUTH_PAGES.includes(pathname), `${link} leads to an auth page (the tab is on ${pathname})`);
        return pathname;
      }, wait);
      if (arrived !== '/signin') {
        await tab.form(arrived);
        await tab.press(SIGN_IN);
      }
      await tab.signIn();
      await tab.lands('/');

      assert.strictEqual(requests(`GET ${link}`).length, 1);
    });
  }

  // ---- A page that starts the sign-in itself ----------------------------------

  const callsSignIn = (tab) => tab.page.evaluate(() => { window.__omega.auth.signIn(); });

  for (const [named, prefix, start] of [
    ['omega.auth.signIn() on a page', '', callsSignIn],
    ['a press on an `.omega-signin` of a page', '', (tab) => tab.press('.omega-signin')],
    ['omega.auth.signIn() on a site under a base path', '/shop', callsSignIn],
  ]) {
    test(`return url: ${named} opens the site's sign-in page, and leads back to the whole address`, async (t) => {
      const { tab } = await authSite(t, { prefix, pages: { '/blog': '<button class="omega-signin">Sign in</button>' } });
      await tab.open(`${prefix}/blog?tag=news`);
      assert.strictEqual(await tab.who(), null, 'the premise: nobody is signed in');

      await start(tab);
      await tab.signIn();

      await tab.lands(`${prefix}/blog?tag=news`);
      assert.strictEqual(await tab.who(), 'a@brand.test');
    });
  }

  // ---- Leaving -------------------------------------------------------------

  for (const [way, { query, act }] of Object.entries(WAYS)) {
    test(`return url: ${way} lands on the address`, async (t) => {
      const { tab } = await authSite(t);
      await tab.open(signinWith({ ...query, returnUrl: '/pricing' }));
      await act(tab);
      await tab.lands('/pricing');
    });

    test(`return url: ${way} with no address lands on the page's own default`, async (t) => {
      const { tab } = await authSite(t);
      await tab.open(signinWith(query));
      await act(tab);
      await tab.lands('/');
    });
  }

  test('return url: an address only the tab holds is followed each time the account state is heard', async (t) => {
    // The page never comes, so the auth page is still there when the state is heard again.
    const { tab } = await authSite(t, { routes: { 'GET /pricing': { abort: true } } });
    const sentTo = async () => (await tab.seen()).sentTo;

    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    await tab.press(SIGN_UP);
    await tab.signUp();
    const first = await t.waitFor(async () => {
      const sent = await sentTo();
      assert.notStrictEqual(sent.length, 0);
      return sent.length;
    }, wait);

    await tab.page.evaluate(() => { window.__omega.auth.reload(); });
    await t.waitFor(async () => assert.ok((await sentTo()).length > first, 'the second state sends the page too'), wait);

    assert.deepStrictEqual([...new Set(await sentTo())], [`${ORIGIN}/pricing`]);
  });

  test('return url: an address once followed is not used again', async (t) => {
    const { tab } = await authSite(t);
    await tab.open('/signin?returnUrl=/pricing');
    await tab.signIn();
    await tab.lands('/pricing');

    await tab.open('/signin');
    await tab.lands('/');
  });

  test('return url: on a site under a base path, a route of the site lands under it and a whole address is left as it is', async (t) => {
    for (const [address, landing] of [['/pricing', '/shop/pricing'], [`${ORIGIN}/elsewhere`, '/elsewhere']]) {
      const { tab } = await authSite(t, { prefix: '/shop', routes: { 'GET /elsewhere': { body: 'Elsewhere' } } });
      await tab.open(`/shop/signin?returnUrl=${address}`);
      await tab.signIn();
      await tab.lands(landing);
    }
  });

  test('return url: Back from the landing page skips the sign-in form', async (t) => {
    const { tab } = await authSite(t, { pages: { '/pricing': linkTo('/signin?returnUrl=/dashboard/stream') } });

    await tab.open('/pricing');
    await tab.press(LINK);
    await tab.signIn();
    await tab.lands('/dashboard/stream');

    await tab.page.goBack();
    await tab.lands('/pricing');
  });

  // Google by redirect leaves its first visit to the sign-in page in the history, as the person left it.
  test('return url: Back to the sign-in page a Google sign-in left behind sends the signed-in person on', async (t) => {
    const { tab } = await authSite(t);
    await tab.open('/signin?returnUrl=/pricing');
    await tab.pressGoogle();
    await tab.lands('/pricing');

    await tab.backFromCache();
    await tab.lands('/pricing');
  });

  test('return url: Back from Google with no sign-in loads the page again, and the form takes input', async (t) => {
    const { tab } = await authSite(t, { routes: { [AUTH.handler]: { body: 'Choose an account' } } });
    await tab.open('/signin');
    await tab.form('/signin');
    await tab.page.evaluate(() => { window.__asLeft = true; });
    await tab.pressGoogle();
    await t.waitFor(() => assert.strictEqual(new URL(tab.page.url()).pathname, '/__/auth/handler'), wait);

    await tab.backFromCache();
    await tab.page.waitForFunction(() => !window.__asLeft, wait);
    await tab.form('/signin');
    assert.strictEqual(await tab.shows('#auth-form'), true);
    assert.strictEqual(await tab.who(), null);
  });

  test('return url: a sign-in page hears a sign-in in another tab, and follows its own address', async (t) => {
    const { tab, newTab } = await authSite(t);
    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');

    const other = await newTab();
    await other.open('/signin');
    await other.signIn();
    await other.lands('/');

    await tab.lands('/pricing');
  });

  test('return url: a private key is out of the address bar before it is sent, taken or refused', async (t) => {
    for (const answer of [{ json: { token: tokenFor('a@brand.test') } }, { status: 401, body: 'Authentication required' }]) {
      const shown = [];
      const site = await authSite(t, {
        routes: {
          [TOKEN]: async () => {
            shown.push(await site.tab.page.evaluate(() => window.location.search));
            return answer;
          },
        },
      });
      await site.tab.open(signinWith({ authPrivateKey: 'pk-a@brand.test', returnUrl: '/pricing' }));

      await t.waitFor(() => assert.strictEqual(shown.length, 1), wait);
      assert.strictEqual(new URLSearchParams(shown[0]).get('authPrivateKey'), null);
    }
  });

  test('return url: a link that signs in someone else is left only once they are in', async (t) => {
    for (const query of [{ authCustomToken: tokenFor('b@brand.test') }, { authPrivateKey: 'pk-b@brand.test' }]) {
      const { promise: held, resolve: release } = Promise.withResolvers();
      const { tab, requests } = await authSite(t, {
        routes: {
          [AUTH.customToken]: async () => {
            await held;
            return session({ uid: 'b@brand.test', email: 'b@brand.test' });
          },
        },
      });
      await tab.open('/signin');
      await tab.signIn('a@brand.test');
      await tab.lands('/');

      await tab.open(signinWith({ ...query, returnUrl: '/pricing' }));
      await t.waitFor(() => assert.strictEqual(requests(AUTH.customToken).length, 1), wait);
      assert.strictEqual(await tab.who(), 'a@brand.test', 'precondition: the page has heard the first person');
      assert.deepStrictEqual((await tab.seen()).sentTo, []);

      release();
      await tab.lands('/pricing');
      assert.strictEqual(await tab.who(), 'b@brand.test');
    }
  });

  // ---- Leaving to sign in as somebody else -----------------------------------

  // `/token`'s "Use another account", the other user of that one way, is in token.test.js.
  test('return url: "Switch account" on the checkout has Google show its account list, and leads back to the checkout as the person picked there', async (t) => {
    const checkout = '/payment/checkout?product=credits&frequency=once';
    const { tab, requests } = await authSite(t, {
      brand: {
        payment: {
          providers: { stripe: { publishableKey: 'pk_test_123' } },
          products: [{ id: 'credits', name: '100 Credits', type: 'one-time', unitAmount: { once: 999 } }],
        },
      },
      routes: { ...CART_ROUTES, ...WALLET_ROUTES },
    });
    await tab.open(signinWith({ returnUrl: checkout }));
    await tab.signIn('a@brand.test');
    await tab.lands(checkout);
    await tab.page.waitForSelector('#checkout-form[data-form-state="ready"]', wait);

    await tab.press('#switch-account');
    await tab.form('/signin');
    assert.strictEqual(await tab.who(), null, 'the first person is signed out');
    await tab.pressGoogle();
    await tab.lands(checkout);

    assert.deepStrictEqual(requests(AUTH.handler).map(({ query }) => JSON.parse(query.customParameters ?? '{}').prompt), ['select_account']);
    assert.strictEqual(await tab.who(), 'google@brand.test');
  });

  // What Google answers a dead custom token, and the backend a private key it refuses.
  const DEAD = {
    [AUTH.customToken]: { status: 400, json: { error: { code: 400, message: 'INVALID_CUSTOM_TOKEN' } } },
    [TOKEN]: { status: 401, body: 'Authentication required' },
  };

  test('return url: a dead token link that signed the person out leaves them the form, which leads to its address', async (t) => {
    const { tab } = await authSite(t, { routes: DEAD });
    await tab.open('/signin');
    await tab.signIn();
    await tab.lands('/');

    await tab.open(signinWith({ authSignout: 'true', authCustomToken: 'expired', returnUrl: '/pricing' }));
    await t.waitFor(async () => assert.notStrictEqual((await tab.messages()).length, 0, 'the person is told the link failed'), wait);
    assert.strictEqual(await tab.who(), null, 'precondition: the link signed them out');

    // The same person again: the page hears them come back, whoever left.
    await tab.signIn();
    await tab.lands('/pricing');
  });

  test('return url: a dead token or a refused key sends the person already signed in on, as who they are', async (t) => {
    for (const query of [{ authCustomToken: 'expired' }, { authPrivateKey: 'pk-b@brand.test' }]) {
      const { tab } = await authSite(t, { routes: DEAD });
      await tab.open('/signin');
      await tab.signIn('a@brand.test');
      await tab.lands('/');

      await tab.open(signinWith({ ...query, returnUrl: '/pricing' }));
      await tab.lands('/pricing');
      assert.strictEqual(await tab.who(), 'a@brand.test');
    }
  });

  // ---- The check -----------------------------------------------------------

  // Each as the address bar holds it.
  const REFUSED = [
    'https://other.test/x',
    'javascript%3A%2F%2Fbrand.test%2F%250aalert(1)',
    'https://brand.test%252f@other.test/x',
  ];

  test('return url: an address that is not the site\'s own is refused, and the default page is used', async (t) => {
    for (const address of REFUSED) {
      const { tab } = await authSite(t);
      await tab.open(`/signin?returnUrl=${address}`);
      await tab.signIn();
      await tab.lands('/');
    }
  });

  test('return url: an address of the site with a bare % in its query is followed', async (t) => {
    const { tab } = await authSite(t, { routes: { 'GET /search': { body: 'Search' } } });
    await tab.open(signinWith({ returnUrl: `${ORIGIN}/search?q=50%` }));
    await tab.signIn();
    await tab.lands('/search?q=50%');
  });

  test('return url: a refused address in the tab\'s storage is refused there too', async (t) => {
    const { tab } = await authSite(t);
    await keepInTab(tab, 'https://other.test/x');

    await tab.open('/signin');
    await tab.signIn();
    await tab.lands('/');
  });

  test('return url: a refused address in the address bar is not made up for by the one the tab holds', async (t) => {
    const { tab } = await authSite(t);
    await keepInTab(tab, '/pricing');

    await tab.open('/signin?returnUrl=https://other.test/x');
    await tab.signIn();
    await tab.lands('/');
  });

  // ---- The reset mail, and the dev palette -----------------------------------

  // The page each reset mail asked for names to go on to, in order.
  const goesOnTo = (requests) => requests(AUTH.resetMail).map(({ body }) => body.continueUrl);
  const saysSent = (tab) => tab.page.waitForFunction(() => /reset email (has been )?sent|check your inbox/i.test(document.body.innerText), wait);

  test('return url: a reset mail names the sign-in page with the kept address as the page to go on to', async (t) => {
    const { tab, requests } = await authSite(t);
    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');
    await tab.press(FORGOT);
    await tab.askReset('a@brand.test');
    await saysSent(tab);

    const { page, query } = addressOf(goesOnTo(requests)[0]);
    assert.strictEqual(page, `${ORIGIN}/signin`);
    assert.deepStrictEqual(Object.keys(query), ['returnUrl']);
    assert.deepStrictEqual(addressOf(query.returnUrl), addressOf('/pricing'));
  });

  test('return url: a reset mail with no kept address names no page', async (t) => {
    const { tab, requests } = await authSite(t);
    await tab.open('/reset');
    await tab.askReset('a@brand.test');
    await saysSent(tab);

    assert.deepStrictEqual(goesOnTo(requests), [undefined]);
  });

  test('return url: a reset mail Firebase refuses for its page is asked for again without one', async (t) => {
    const { tab, requests } = await authSite(t, {
      routes: {
        [AUTH.resetMail]: ({ body }) => (body.continueUrl
          ? { status: 400, json: { error: { code: 400, message: 'UNAUTHORIZED_DOMAIN : Domain not whitelisted by project' } } }
          : { json: {} }),
      },
    });
    await keepInTab(tab, '/pricing');
    await tab.open('/reset');
    await tab.askReset('a@brand.test');
    await saysSent(tab);

    const [first, ...again] = goesOnTo(requests);
    assert.ok(first, 'precondition: the first mail named a page');
    assert.deepStrictEqual(again, [undefined]);
  });

  test('return url: the dev palette\'s returning user lands on the address', async (t) => {
    const { tab } = await authSite(t, { environment: 'development' });
    await tab.open('/signin?returnUrl=/pricing');
    await tab.form('/signin');

    await tab.press('.omega-devbar-tab');
    await tab.page.evaluate(() => {
      const $trip = document.querySelector('[aria-label="Simulate an OAuth redirect"]');
      $trip.value = [...$trip.options].find(({ textContent }) => textContent === 'Returning user').value;
      $trip.nextElementSibling.click();
    });

    await tab.lands('/pricing');
  });
});
