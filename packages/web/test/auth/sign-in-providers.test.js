/**
 * The auth pages show and ask only what the brand has: the sign-in providers its config names,
 * push notifications while they are on, a backend when it declares one, and its own words
 * beside the sign-up form.
 *
 * A case writes a brand's config file, and its company's, and walks the site a build makes of
 * them as a person does, over the real client and the real Firebase SDK (lib/auth-site.js).
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const cheerio = require('cheerio');
const { describe, test, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountSection } = require('../lib/account-markup.js');
const { accountPage, sectionModule } = require('../lib/account-page.js');
const { authSite, SITE } = require('../lib/auth-site.js');
const { brandPage } = require('../lib/brand-page.js');
const { brandSite } = require('../lib/brand-site.js');
const { AUTH } = require('../lib/google-auth.js');
const { NOT_AGREED } = require('../lib/terms.js');
const { CORE_DIR } = require('../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 50 };

const NEW = 'new@brand.test';

const GOOGLE = {
  '/signin': { id: 'google.com', words: 'Continue with Google' },
  '/signup': { id: 'google.com', words: 'Sign up with Google' },
};
const GITHUB = {
  '/signin': { id: 'github.com', words: 'Continue with GitHub' },
  '/signup': { id: 'github.com', words: 'Sign up with GitHub' },
};

/** The brand's config when it says this of the sign-in providers. */
const providers = (said) => ({ auth: { providers: said } });

/** Who each auth page offers a visitor to go on with, and whether an "or" stands between that and the form. */
async function offered(tab) {
  const seen = {};
  for (const at of ['/signin', '/signup']) {
    await tab.open(at);
    await tab.form(at);
    seen[at] = { offers: await tab.providers(), or: await tab.says('or') };
  }
  return seen;
}

/** The ways to sign in the account page lists, by the name each row carries. */
function signInRows(rendered) {
  const $ = cheerio.load(rendered.get('/dashboard/account'));
  return $('#signin-methods-list h6').toArray().map((name) => $(name).text().trim());
}

describe('sign-in pages, the providers', () => {
  // A company's `false` holds no name and no logo, so the brand's own answer over it needs omega's again.
  for (const [named, brand, company] of [
    ['a brand that says nothing', {}],
    ['a brand that turns Google on over a company that has it off', providers({ google: { enabled: true } }), providers({ google: false })],
  ]) {
    test(`${named} shows one button, for Google, and a row for it on the account page`, async (t) => {
      const { tab, rendered } = await authSite(t, { brand, company });

      assert.deepStrictEqual(await offered(tab), {
        '/signin': { offers: [GOOGLE['/signin']], or: true },
        '/signup': { offers: [GOOGLE['/signup']], or: true },
      });
      assert.ok(signInRows(rendered).includes('Google'));
    });
  }

  for (const google of [false, { enabled: false }]) {
    test(`with \`google: ${JSON.stringify(google)}\` neither page shows a button or the word "or", and the account page has a row for a password and none for Google`, async (t) => {
      const { tab, rendered } = await authSite(t, { brand: providers({ google }) });

      const nobody = { offers: [], or: false };
      assert.deepStrictEqual(await offered(tab), { '/signin': nobody, '/signup': nobody });
      const rows = signInRows(rendered);
      assert.deepStrictEqual([rows.includes('Password'), rows.includes('Google')], [true, false]);
    });
  }

  test('with GitHub on both pages show it after Google, and a press asks Firebase for it', async (t) => {
    const { tab, requests } = await authSite(t, {
      brand: providers({ github: { enabled: true } }),
      // The trip ends at the provider's own page
      routes: { [AUTH.handler]: { body: 'Choose an account' } },
    });
    const askedFor = () => requests(AUTH.handler).map(({ query }) => query.providerId);

    assert.deepStrictEqual(await offered(tab), {
      '/signin': { offers: [GOOGLE['/signin'], GITHUB['/signin']], or: true },
      '/signup': { offers: [GOOGLE['/signup'], GITHUB['/signup']], or: true },
    });

    for (const [index, at] of ['/signin', '/signup'].entries()) {
      await tab.open(at);
      await tab.form(at);
      if (at === '/signup') await tab.press('#consent-legal');
      await tab.press('#auth-form button[data-provider="github.com"]');
      await t.waitFor(() => assert.strictEqual(askedFor().length, index + 1, at), wait);
    }
    assert.deepStrictEqual(askedFor(), ['github.com', 'github.com']);
  });

  // Firebase's refusal of a provider for an address that has an account with a password
  const REFUSED = { needConfirmation: true, email: 'a@brand.test', providerId: 'twitter.com', oauthAccessToken: 'token', oauthTokenSecret: 'secret' };

  for (const [named, twitter, name] of [
    ['the name omega gives it', { enabled: true }, 'X'],
    ['a name of the brand\'s own', { enabled: true, name: 'Bird' }, 'Bird'],
  ]) {
    test(`the question for the password calls the provider what its button calls it: ${named}`, async (t) => {
      const { tab } = await authSite(t, { brand: providers({ twitter }), routes: { [AUTH.idp]: { json: REFUSED } } });
      await tab.open('/signin');
      await tab.form('/signin');
      assert.deepStrictEqual((await tab.providers()).at(-1), { id: 'twitter.com', words: `Continue with ${name}` });

      await tab.press('#auth-form button[data-provider="twitter.com"]');

      const question = new RegExp(`enter it once and we connect ${name} to it`);
      await t.waitFor(async () => assert.match(await tab.page.evaluate(() => document.body.innerText), question), wait);
    });
  }

  test('any page calls a way to sign in what its button calls it, and one no config names by omega\'s word for it or by its id', async () => {
    const { call } = await brandPage({
      modules: { names: path.join(CORE_DIR, 'js', 'libs', 'auth', 'provider-name.js') },
      config: { ...PAGE_CONFIG, auth: { providers: { twitter: { id: 'twitter.com', name: 'Bird' } } } },
    });

    const words = await call(({ names }) => ['twitter.com', 'password', 'saml.acme'].map((id) => names.providerName(id)));

    assert.deepStrictEqual(words, ['Bird', 'Password', 'saml.acme']);
  });
});

describe('sign-in pages, notifications', () => {
  // What omega's own default says, and a brand that turned them off.
  const ON = { client: {} };
  const OFF = { client: { pushNotifications: { enabled: false } } };
  const NOTHING = { asked: 0, loaded: false, errors: [] };

  /** A person who signed in on the site of such a brand and landed on this address, the site's worker there. */
  async function landed(t, brand, address, routes) {
    const { tab } = await authSite(t, { brand, worker: true, routes });
    await tab.open(`/signin?${new URLSearchParams({ returnUrl: address })}`);
    await tab.signIn();
    await tab.lands(address);
    assert.ok(await tab.who(), 'precondition: the page has heard who is signed in');
    return tab;
  }

  /** What the page did about push, once it has had a moment to do anything. */
  async function pushes(t, tab) {
    await happensWithin(t, async () => assert.notDeepStrictEqual(await tab.pushes(), NOTHING), briefly);
    return tab.pushes();
  }

  test('with them on, the page a person lands on after a sign-in asks', async (t) => {
    const tab = await landed(t, ON, '/pricing');

    await t.waitFor(async () => assert.ok((await tab.pushes()).asked > 0), wait);
  });

  test('with them off, a signed-in person is asked nothing on any page, messaging is not loaded, and no error is logged', async (t) => {
    const tab = await landed(t, OFF, '/pricing');
    assert.deepStrictEqual(await pushes(t, tab), NOTHING);

    await tab.open('/dashboard/stream');
    assert.ok(await tab.who());
    assert.deepStrictEqual(await pushes(t, tab), NOTHING);
  });

  test('with them off, a button pressed on the page after a payment asks nothing', async (t) => {
    const tab = await landed(t, OFF, '/payment/confirmation?orderId=ORD-CASE-1', {
      // The confetti library, a CDN's
      'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.2/dist/confetti.browser.min.js': { body: 'window.confetti = () => {};' },
    });
    await tab.page.waitForFunction(() => document.querySelector('main').innerText.includes('ORD-CASE-1'), wait);
    // The button leads away: held on the page, so what the press did can be read
    await tab.page.evaluate(() => { document.addEventListener('click', (event) => event.preventDefault()); });

    await tab.press('main .btn[href="/"]');

    assert.deepStrictEqual(await pushes(t, tab), NOTHING);
  });

  // `null` is off to the browser, so a card over it would offer what no press of it could do.
  test('the account page has its push card while they are on, and none while they are off, a `null` included', async () => {
    const notificationsOf = async (brand) => {
      const $ = cheerio.load((await brandSite({ ...SITE, ...brand })).get('/dashboard/account'));
      const $section = $('#notifications-section');
      return { emails: $section.find('#marketing-emails-form').length, push: /push notifications/i.test($section.text()) };
    };

    assert.deepStrictEqual(await notificationsOf(ON), { emails: 1, push: true });
    assert.deepStrictEqual(await notificationsOf(OFF), { emails: 1, push: false });
    assert.deepStrictEqual(await notificationsOf({ client: { pushNotifications: { enabled: null } } }), { emails: 1, push: false });
  });
});

describe('sign-in pages, a website with no backend', () => {
  const ALONE = { targets: { web: { type: 'web' } } };

  /** Every call that went to a backend, once the page has had a moment to make one. */
  async function toBackend(t, requests) {
    const calls = () => requests().filter(({ path }) => path.startsWith('/omega/')).map(({ method, path }) => `${method} ${path}`);
    await happensWithin(t, () => assert.ok(calls().length > 0), briefly);
    return calls();
  }

  test('neither page wakes one', async (t) => {
    const { tab, requests } = await authSite(t, { brand: ALONE });

    for (const at of ['/signin', '/signup']) {
      await tab.open(at);
      await tab.form(at);
      assert.deepStrictEqual(await toBackend(t, requests), [], at);
    }
  });

  test('a person who signs up is sent on, never to the terms, no page calls one, and their ticks stay in the browser', async (t) => {
    const { tab, requests } = await authSite(t, { brand: ALONE, account: () => NOT_AGREED });
    await tab.open('/signup?returnUrl=/pricing');
    await tab.signUp(NEW);
    await tab.lands('/pricing');

    for (const at of ['/pricing', '/blog']) {
      if (at === '/blog') await tab.open(at);
      assert.strictEqual(await tab.who(), NEW, at);
      assert.deepStrictEqual(await toBackend(t, requests), [], at);
      await tab.lands(at);
    }

    const ticks = await tab.page.evaluate((key) => window.__omega.storage.get(key), `consent.${NEW}`);
    assert.deepStrictEqual([ticks.legal.granted, ticks.marketing.granted], [true, false]);
  });

  test('the account page asks none for a person\'s other sessions and orders, and no part of it says that something failed', async (t) => {
    const parts = ['security', 'orders', 'refund'];
    const { call, requests } = await accountPage({
      html: (await Promise.all(parts.map(accountSection))).join(''),
      modules: Object.fromEntries(parts.map((part) => [part, sectionModule(part)])),
      config: { backend: false },
    });

    await call(async ({ account, security, orders, refund }) => {
      window.__errors = [];
      console.error = (...args) => { window.__errors.push(args.map(String).join(' ')); };
      const user = account.userOf({ activity: { client: { platform: 'mac' } }, metadata: {} });
      security.loadData(user);
      await Promise.all([orders.loadData(user), refund.loadData(user)]);
    });
    const shown = () => call(() => ({
      orders: document.getElementById('orders-list').innerText.trim(),
      sessions: document.querySelectorAll('#active-sessions-list > .py-3:has(strong)').length,
      errors: window.__errors,
    }));

    assert.deepStrictEqual(await toBackend(t, requests), []);
    assert.deepStrictEqual(await shown(), { orders: 'You have not made any purchases yet.', sessions: 1, errors: [] });
  });
});

describe('sign-in pages, the lines beside the sign-up form', () => {
  const BENEFITS = [{ title: 'Fast', description: 'from the first day' }];

  /** A page of the brand's own on the sign-up layout, this in its data file. */
  const signUpPage = (name, data) => ({
    [`pages/${name}.md`]: `---\nlayout: blueprint/auth/signup\npermalink: /${name}\n---\n`,
    [`pages/${name}.11tydata.json`]: JSON.stringify(data),
  });

  /** The text of each part beside the form, in order: an empty one is still listed. */
  function linesOf(html) {
    const $ = cheerio.load(html);
    return $('.omega-auth__aside').children().toArray().map((part) => $(part).text().replace(/\s+/g, ' ').trim());
  }

  test('a brand\'s data file sets both, and an empty text leaves its line out', async () => {
    const pages = await brandSite(SITE, {
      files: {
        ...signUpPage('signup', { benefits: BENEFITS, benefits_title: 'Built with care.', benefits_note: 'Leave any day.' }),
        ...signUpPage('join-us', { benefits: BENEFITS, benefits_title: '', benefits_note: '' }),
      },
    });

    assert.deepStrictEqual(linesOf(pages.get('/signup')), ['Built with care.', 'Fast: from the first day', 'Leave any day.']);
    assert.deepStrictEqual(linesOf(pages.get('/join-us')), ['Fast: from the first day']);
  });

  test('a brand that sets neither has omega\'s own words', async () => {
    const lines = linesOf((await brandSite(SITE)).get('/signup'));

    assert.deepStrictEqual([lines.at(0), lines.at(-1)], ['Everything you need to ship, from day one.', 'Free plan included · no credit card required']);
  });
});
