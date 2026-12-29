/**
 * A case's own checkout, in a real Chrome page over the real client:
 * `bootCheckout` starts the whole page (core/js/pages/payment/checkout/index.js)
 * on the markup the base theme ships, for a buyer whose session the browser kept,
 * and `checkoutModules` loads the page's own modules alone. The payment routes,
 * Google's auth servers and the pixels are stood in for: each is a cloud. Given a
 * suite's Firebase emulators, the buyer signs in on them and the cart is theirs.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { clientConfig } = require('../../dist/vendor/config/index.js');
const { NETWORK_CHECK } = require('../../dist/vendor/devkit/test/firebase-emulator.js');
const { brandPage } = require('./brand-page.js');
const { buildWith, miniData } = require('./build.js');
const { builtBody } = require('./built-body.js');
const { CLOUD } = require('./google-auth.js');
const { keptSession } = require('./kept-session.js');
const { CORE_DIR } = require('./web-target.js');

const MODULES_DIR = path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules');
const CHECKOUT_URL = 'https://brand.test/payment/checkout';

const ELIGIBILITY = 'GET /omega/payments/trial-eligibility';
const INTENT = 'POST /omega/payments/intent';
const DISCOUNT = 'GET /omega/payments/discount';
// The provider's hosted checkout, which is what the page redirects to.
const PROVIDER_CHECKOUT = 'https://provider.test/checkout/abc';
// Firestore's, where the page reads a signed-in buyer's abandoned cart, then writes it. Never
// answered: a refused read or write is sent again and again.
const CART_ROUTES = {
  'POST https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel': () => new Promise(() => {}),
  'POST https://firestore.googleapis.com/google.firestore.v1.Firestore/Write/channel': () => new Promise(() => {}),
  ...NETWORK_CHECK,
};
// The wallets' marks
const WALLET_ROUTES = {
  'https://www.paypalobjects.com/webstatic/mktg/Logo/pp-logo-200px.png': { abort: true },
  'https://www.gstatic.com/instantbuy/svg/dark_gpay.svg': { abort: true },
};
// The receipt's confetti library, a CDN's: its first burst is the celebration, told to a page that listens (page/confirmation.js)
const CONFETTI_ROUTE = {
  'GET https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.2/dist/confetti.browser.min.js': {
    body: 'window.confetti = () => { window.confetti = () => {}; window.celebrated?.(); };',
  },
};

/** The brand's catalog as build config hands it over: $100/yr, also monthly, trial on offer. */
const SUBSCRIPTION = {
  id: 'premium',
  name: 'Premium',
  type: 'subscription',
  unitAmount: { monthly: 1000, annually: 10000 },
  trial: { days: 14 },
};

/** The browser config the build bakes for this payment section, its capability table optionally swapped. */
function bakedConfig(payment, capabilities) {
  const config = clientConfig({ payment });

  if (capabilities) config.payment.capabilities = capabilities;

  return config;
}

let builtMarkup = null;

// The built page, built once per suite file.
function checkoutMarkup() {
  builtMarkup ||= buildWith(miniData, {}, 'checkout-boot').then((pages) => builtBody(pages.get('/payment/checkout')));

  return builtMarkup;
}

/**
 * Where the page's Firebase is: Google's, the buyer a session the browser kept, or a suite's
 * own emulators, the buyer signed in on their Auth and the page in `testing` on their ports.
 * A hosting port beside them takes the page's API calls to the case's routes by path.
 * @param {object} [firebase] - The suite's handle, from devkit's `startFirebase`
 * @returns {Promise<object>} `routes`, `config`, `keep(call)` and `settle()`
 */
async function sessionOf(firebase) {
  if (!firebase) {
    const kept = keptSession({ uid: 'u1', email: 'buyer@brand.test' });

    return {
      routes: { ...kept.routes, ...CART_ROUTES },
      config: { environment: 'production', cloud: CLOUD },
      keep: kept.keep,
      settle: kept.settle,
    };
  }

  return {
    routes: firebase.routes,
    config: firebase.config,
    keep: async () => {},
    settle: () => {},
  };
}

/**
 * Boot the REAL checkout page with the trial-eligibility request held OPEN, so the
 * paint ORDER can be seen. The session settles once the page has initialized without it.
 * @param {object} t - the case
 * @param {object} [options] - `search`, `product` (what the catalog sells), `currency`, `providers` and
 *   `capabilities` (the brand's payment config), `siteKey` (its reCAPTCHA), `routes`, `holdAuth` (leave the session
 *   unsettled), `firebase` (the suite's emulators, from devkit's `startFirebase`) and `buyer` (an account on them, signed in)
 * @returns {Promise<object>} what `casePage` hands back, with `look()` (the page now), `until(check)` (a look
 *   that passes it), `answerEligibility(eligible)` and `pay()`, which answers the intent payload sent
 */
async function bootCheckout(t, {
  search = '?product=premium', product = SUBSCRIPTION, currency = 'USD', providers = { stripe: { publishableKey: 'pk_test_123' } }, capabilities, siteKey, routes = {}, holdAuth = false, firebase = null, buyer = null,
} = {}) {
  const session = await sessionOf(firebase);
  let answer;
  const eligibility = new Promise((resolve) => { answer = resolve; });

  const checkout = await casePage({
    url: `${CHECKOUT_URL}${search}`,
    html: await checkoutMarkup(),
    routes: {
      ...session.routes,
      [ELIGIBILITY]: async () => ({ json: { eligible: await eligibility } }),
      [INTENT]: { json: { url: PROVIDER_CHECKOUT } },
      'GET /omega/health': { json: {} },
      [`GET ${PROVIDER_CHECKOUT}`]: { abort: true },
      ...WALLET_ROUTES,
      ...routes,
    },
  });
  const { load, call, page, requests } = checkout;

  await session.keep(call);
  await load({ checkout: path.join(__dirname, 'page', 'checkout.js') });

  // The page module must resolve on its own paint, never on the server's answer or
  // the session's: with both held, a page that waited for one would never get past here.
  await call(({ checkout: { boot } }, config, signedIn) => boot(config, signedIn), {
    ...PAGE_CONFIG,
    ...bakedConfig({ currency, providers, products: [product] }, capabilities),
    ...session.config,
    ...(siteKey ? { captcha: { providers: { recaptcha: { siteKey } } } } : {}),
  }, buyer && { email: buyer.email, password: buyer.password });

  const look = () => call(({ checkout: { look: now } }) => now());
  const until = (check) => t.waitFor(async () => {
    const seen = await look();
    check(seen);
    return seen;
  }, { timeout: SPAWN_TIMEOUT });

  if (!holdAuth) {
    session.settle();
    await call(({ omega }) => omega.auth.settled);
    // The one question a page that sells a trial asks by itself once the buyer is in
    if (product.trial && !(await look()).error) {
      await t.waitFor(() => assert.notStrictEqual(requests(ELIGIBILITY).length, 0, ELIGIBILITY), { timeout: SPAWN_TIMEOUT });
    }
  }

  return {
    ...checkout,
    look,
    until,
    answerEligibility: async (eligible) => {
      answer(eligible);
      return until(({ paints }) => assert.ok(paints.some((paint) => paint.order), 'the money line is painted'));
    },
    // The pay click ends in a navigation to the provider, so the page stays put only here.
    pay: async () => {
      await until(({ armed }) => assert.ok(armed, 'the pay buttons are armed'));
      await page.click('#checkout-form button[data-payment-method="card"]');
      await t.waitFor(() => assert.strictEqual(requests(`GET ${PROVIDER_CHECKOUT}`).length, 1, 'the buyer is sent to the provider'), { timeout: SPAWN_TIMEOUT });
      return requests(INTENT).at(-1).body;
    },
  };
}

/**
 * The checkout's own modules in a page with no checkout on it: `state`, `discount`
 * and `api`, over the one state they share, and the page's `recorders` beside them.
 * @param {object} [options] - `search` (the query string) and `config` (client config beside the quiet one)
 * @returns {Promise<object>} what `casePage` hands back, with `bindings(values)` (what the page would publish
 *   with these values in the state), `applyCode(code, answer)` (type a code the server answers so: the state
 *   and bindings it leaves) and `sendIntent()`, which answers the intent payload sent
 */
async function checkoutModules({ search = '', config = {} } = {}) {
  let validated;
  const page = await brandPage({
    url: `${CHECKOUT_URL}${search}`,
    routes: {
      [DISCOUNT]: () => ({ json: validated }),
      [INTENT]: { json: { id: 'intent-1', orderId: 'order-1', url: PROVIDER_CHECKOUT } },
    },
    modules: {
      ...Object.fromEntries(['state', 'discount', 'api'].map((name) => [name, path.join(MODULES_DIR, `${name}.js`)])),
      recorders: path.join(__dirname, 'page', 'recorders.js'),
    },
    config: { ...PAGE_CONFIG, ...config },
  });
  const { call, requests } = page;

  const bindings = (values = {}) => call(({ state: { state, buildBindingsState } }, given) => {
    Object.assign(state, given);
    return JSON.parse(JSON.stringify(buildBindingsState()));
  }, values);

  return {
    ...page,
    bindings,
    applyCode: async (code, answer) => {
      validated = answer;
      const state = await call(async ({ state: shared, discount }, typed) => {
        await discount.applyDiscountCode(typed, () => {});
        return shared.state;
      }, code);

      return { state, ui: state.discountUI, bindings: await bindings() };
    },
    sendIntent: async () => {
      await call(({ state: { state }, api }) => api.createPaymentIntent({ state, provider: 'stripe', formData: {} }));
      return requests(INTENT).at(-1).body;
    },
  };
}

module.exports = {
  bootCheckout, checkoutModules, SUBSCRIPTION, ELIGIBILITY, INTENT, DISCOUNT, PROVIDER_CHECKOUT, CART_ROUTES, WALLET_ROUTES, CONFETTI_ROUTE,
};
