/**
 * When a person is asked about notifications around a sign-in: at once on the first page where
 * nothing waits for them, on no page before it, and on no page after it until they click there
 * (docs/client/modules.md § Notifications).
 *
 * A case walks the built pages as a person does, over the real client and the real Firebase SDK
 * (test/lib/auth-site.js). The person closes each question, so only omega keeps the next one away.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, signedIn, signinWith, tokenFor, ACTIVITY, SITE } = require('../lib/auth-site.js');
const { brandSite } = require('../lib/brand-site.js');
const { readPageConfig } = require('../lib/build.js');
const { SUBSCRIPTION, ELIGIBILITY, CART_ROUTES, WALLET_ROUTES } = require('../lib/checkout-boot.js');
const { AUTH } = require('../lib/google-auth.js');
const { notAgreed, askedToAgree, agree, NOT_AGREED } = require('../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };

const HOUR = 60 * 60 * 1000;

const A = 'a@brand.test';

// A site with its service worker, of a brand that says nothing about notifications, or this about when it asks.
const ON = { brand: { client: {} }, worker: true };
const onWith = (config) => ({ brand: { client: { pushNotifications: { config } } }, worker: true });
// No rest between two questions, so a page that asks nothing has another reason.
const NO_REST = onWith({ timeout: 0 });

/** A site whose person signed in and closed the question that came up on `/pricing`. */
async function askedSite(t, options) {
  const site = await signedIn(t, { ...options, at: '/pricing' });
  await site.tab.asks(['/pricing']);
  await site.tab.forgetsSignIn();
  return site;
}

// What an address holds that signs somebody in by itself.
const CREDENTIALS = {
  'a custom token': { authCustomToken: tokenFor(A) },
  'a private key': { authPrivateKey: `pk-${A}` },
};

describe('auth-arrival', () => {
  for (const [named, { address, act }] of Object.entries({
    'a password': { address: signinWith({ returnUrl: '/pricing' }), act: (tab) => tab.signIn() },
    'a sign-up': { address: '/signup?returnUrl=/pricing', act: (tab) => tab.signUp() },
    'Google by redirect': { address: signinWith({ returnUrl: '/pricing' }), act: (tab) => tab.pressGoogle() },
  })) {
    test(`arrival: after ${named} the page the person lands on asks once, with no click`, async (t) => {
      const { tab } = await authSite(t, ON);
      await tab.open(address);

      await act(tab);

      await tab.lands('/pricing');
      await tab.asks(['/pricing']);
    });
  }

  test('arrival: in a browser that was asked an hour before, the page after a sign-in asks nothing', async (t) => {
    const { tab } = await signedIn(t, { ...ON, at: '/pricing', askedAgo: HOUR });

    assert.deepStrictEqual(await tab.askedSoon(), []);
  });

  test('arrival: the page after that one asks nothing while the person clicks nothing', async (t) => {
    const { tab } = await askedSite(t, NO_REST);

    await tab.open('/blog');

    assert.strictEqual(await tab.who(), A);
    assert.deepStrictEqual(await tab.askedSoon(['/pricing']), ['/pricing']);
  });

  test('arrival: a person signed in already who opens the sign-in page is led on and asked nothing', async (t) => {
    const { tab } = await askedSite(t, NO_REST);

    await tab.open(signinWith({ returnUrl: '/blog' }));

    await tab.lands('/blog');
    assert.strictEqual(await tab.who(), A);
    assert.deepStrictEqual(await tab.askedSoon(['/pricing']), ['/pricing']);
  });

  for (const [named, credential] of Object.entries(CREDENTIALS)) {
    test(`arrival: an address that signs somebody in by ${named} leads to a page that asks nothing`, async (t) => {
      const { tab } = await authSite(t, ON);

      await tab.open(signinWith({ ...credential, returnUrl: '/pricing' }));

      await tab.lands('/pricing');
      assert.strictEqual(await tab.who(), A);
      assert.deepStrictEqual(await tab.askedSoon(), []);
    });

    test(`arrival: a page that ${named} leads to asks nothing after a wrong password in the same tab either`, async (t) => {
      const { tab, requests } = await authSite(t, {
        ...ON, routes: { [AUTH.password]: { status: 400, json: { error: { code: 400, message: 'INVALID_LOGIN_CREDENTIALS' } } } },
      });
      await tab.open('/signin');
      await tab.signIn();
      await t.waitFor(() => assert.strictEqual(requests(AUTH.password).length, 1), wait);
      // The form takes input again once the refusal is told
      await tab.form('/signin');

      await tab.open(signinWith({ ...credential, returnUrl: '/pricing' }));

      await tab.lands('/pricing');
      assert.strictEqual(await tab.who(), A);
      assert.deepStrictEqual(await tab.askedSoon(), []);
    });
  }

  test('arrival: a sign-in that leads to the checkout asks nothing there, and at once on the next plain page', async (t) => {
    const { tab } = await signedIn(t, {
      worker: true,
      brand: { client: {}, payment: { providers: { stripe: { publishableKey: 'pk_test_123' } }, products: [SUBSCRIPTION] } },
      routes: { ...CART_ROUTES, ...WALLET_ROUTES, [ELIGIBILITY]: { json: { eligible: false } } },
      at: '/payment/checkout?product=premium&frequency=monthly',
    });
    await tab.page.waitForSelector('#checkout-form[data-form-state="ready"]', wait);
    assert.deepStrictEqual(await tab.askedSoon(), []);

    await tab.open('/blog');

    await tab.asks(['/blog']);
  });

  const CALLBACK = 'https://assistant.test/callback';
  const APP = { returnUrl: 'myapp://auth/token' };
  const ALLOW = '#token-allow';
  // What the person answers on `/token`, by its button, and what tells that the page has done it
  for (const [named, { query, answer, isDone }] of Object.entries({
    'the app': { query: APP, answer: ALLOW, isDone: async (tab) => assert.strictEqual((await tab.seen()).sentTo.length, 1) },
    'the app, cancelled there,': { query: APP, answer: '#token-cancel', isDone: async (tab) => assert.strictEqual(await tab.shows(ALLOW), false) },
    'the app, left unanswered there,': { query: APP },
    'the browser extension': { query: { state: 'n1' }, answer: ALLOW, isDone: (tab) => assert.ok(new URL(tab.page.url()).searchParams.has('authToken')) },
    'an OAuth program': {
      query: { mcp: 'true', redirect_uri: CALLBACK, state: 's1' }, answer: ALLOW, isDone: (tab) => assert.ok(tab.page.url().startsWith(CALLBACK)),
    },
  })) {
    test(`arrival: a sign-in for ${named} asks nothing on \`/token\`, and nothing on a page of the site opened after it`, async (t) => {
      const { tab } = await signedIn(t, {
        ...ON, routes: { [`GET ${CALLBACK}`]: { body: 'Connected' } }, at: `/token?${new URLSearchParams(query)}`,
      });
      await tab.question();
      assert.deepStrictEqual(await tab.askedSoon(), []);

      if (answer) {
        await tab.press(answer);
        await t.waitFor(() => isDone(tab), wait);
      }
      await tab.open('/pricing');

      assert.strictEqual(await tab.who(), A);
      assert.deepStrictEqual(await tab.askedSoon(), []);
    });
  }

  test('arrival: a person who has not agreed to the terms is asked on the page `/agree` leads back to, and nowhere before', async (t) => {
    const { tab } = await authSite(t, { ...ON, ...notAgreed() });
    await tab.open(signinWith({ returnUrl: '/pricing' }));
    await tab.signIn();
    await askedToAgree(t, tab, '/pricing');
    assert.deepStrictEqual(await tab.askedSoon(), []);

    await agree(tab);

    await tab.lands('/pricing');
    await tab.asks(['/pricing']);
  });

  test('arrival: with no answer about the terms a page asks nothing, and the next one that has an answer asks', async (t) => {
    let isUp = false;
    const { tab } = await signedIn(t, {
      ...ON, at: '/pricing', account: () => NOT_AGREED, routes: { [ACTIVITY]: () => (isUp ? { json: { agreed: true } } : { abort: true }) },
    });
    // The page's own request about the terms, its every try over
    await tab.page.evaluate(() => window.__omega.auth.settleTerms().catch(() => {}));
    assert.deepStrictEqual(await tab.askedSoon(), []);

    isUp = true;
    await tab.open('/blog');

    await tab.asks(['/blog']);
  });

  test('arrival: a browser that allowed notifications goes for a subscription after a sign-in, and nobody is asked', async (t) => {
    const { tab } = await signedIn(t, { ...ON, permissions: ['notifications'], at: '/pricing' });

    await t.waitFor(async () => assert.ok((await tab.subscribedOn()).includes('/pricing')), wait);
    assert.deepStrictEqual(await tab.askedOn(), []);
  });

  test('arrival: with `autoRequest: 0` the page after a sign-in asks nothing', async (t) => {
    const { tab } = await signedIn(t, { ...onWith({ autoRequest: 0 }), at: '/pricing' });

    assert.deepStrictEqual(await tab.askedSoon(), []);
  });

  test('arrival: a signed-in person is asked after a click and the wait the brand names, and not before the click', async (t) => {
    const { tab } = await askedSite(t, { ...onWith({ autoRequest: 100, timeout: 0 }), pages: { '/blog': '<p id="words">Plain words</p>' } });
    await tab.open('/blog');
    assert.strictEqual(await tab.who(), A);
    assert.deepStrictEqual(await tab.askedSoon(['/pricing']), ['/pricing']);

    await tab.press('#words');

    await tab.asks(['/pricing', '/blog']);
  });

  test('arrival: no question comes by itself on a page where something waits, and on the start page it comes as the brand says', async () => {
    const quiet = [
      '/signin', '/signup', '/reset', '/token', '/agree', '/app', '/connections/callback', '/payment/checkout', '/payment/confirmation', '/dashboard',
    ];
    const rendered = await brandSite({ ...SITE, ...onWith({ autoRequest: 30000 }).brand });

    const waits = Object.fromEntries([...quiet, '/'].map((at) => (
      [at, readPageConfig(rendered, rendered.get(at)).client.pushNotifications.config.autoRequest]
    )));

    assert.deepStrictEqual(waits, { ...Object.fromEntries(quiet.map((at) => [at, 0])), '/': 30000 });
  });
});
