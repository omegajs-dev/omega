/**
 * A case's own billing tab: the real section over the account page's real
 * billing markup, with the theme's Bootstrap (test/lib/page/billing.js holds the
 * page half), and the accounts and payment config the billing suites share.
 */
const path = require('node:path');
const { resolveWinbackOffer } = require('../../dist/vendor/config/winback.js');
const { accountSection } = require('./account-markup.js');
const { accountPage, ACCOUNT_URL } = require('./account-page.js');

const BILLING_PAGE = path.join(__dirname, 'page', 'billing.js');

const NOW = Math.floor(Date.now() / 1000);
const WEEK_FROM_NOW = NOW + (7 * 24 * 60 * 60);
const MONTH_FROM_NOW = NOW + (30 * 24 * 60 * 60);

const PRODUCTS = [
  { id: 'basic', name: 'Basic', type: 'subscription' },
  { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } },
  { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2500, annually: 25000 } },
];

/**
 * The payment config the BUILD hands the browser: the brand's own section with
 * the save offer already resolved (`resolveWinbackOffer`), which is exactly
 * what src/engine.js bakes into the client blob.
 * @param {object} [winback] - the brand's own offer, none for the framework's default
 * @returns {object}
 */
function paymentConfig(winback) {
  const payment = { currency: 'USD', products: PRODUCTS, ...(winback === undefined ? {} : { winback }) };

  return { ...payment, winback: resolveWinbackOffer(payment) };
}

/**
 * A paying subscriber's stored document. Its payment block carries the PROVIDER
 * DETAILS a real checkout writes (`provider`, `resourceId`), which the save offer's
 * route needs to reach the subscription at all.
 * @param {object} [subscription] - what this case's subscription says otherwise
 * @returns {object}
 */
function paidAccount(subscription) {
  return {
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD', provider: 'stripe', resourceId: 'sub_live_premium' },
      expires: { timestampUNIX: MONTH_FROM_NOW },
      ...subscription,
    },
  };
}

/** A live trial: the subscription runs exactly as far as the trial does. */
function trialingAccount(subscription) {
  return paidAccount({
    expires: { timestampUNIX: WEEK_FROM_NOW },
    trial: { claimed: true, expires: { timestampUNIX: WEEK_FROM_NOW } },
    ...subscription,
  });
}

const FREE_ACCOUNT = { subscription: { status: 'active', product: { id: 'basic', name: 'Basic' } } };

/** A refusal as the backend sends one: its message in the body, its code in the properties header. */
const refusal = (code, message) => ({
  status: 400,
  json: { message },
  headers: { 'omega-properties': JSON.stringify({ additional: { code } }) },
});

/**
 * Open the tab for one account.
 * @param {object} stored - the stored document
 * @param {object} [options]
 * @param {object} [options.payment] - the payment config, the default offer's unless given
 * @param {string} [options.search] - the query the page was opened with
 * @param {string[]} [options.without] - ids a trimmed layout dropped
 * @param {Object<string, object|Function>} [options.routes] - the payment routes' answers
 * @param {object} [options.config] - client config beside the quiet one
 * @param {Object<string, string>} [options.modules] - more modules of the page, as `load` takes them
 * @returns {Promise<object>} what `casePage` hands back, with `press(selector)` and `flow()` over it
 */
async function billingPage(stored, { payment = paymentConfig(), search = '', without = [], routes, config, modules } = {}) {
  const page = await accountPage({
    url: `${ACCOUNT_URL}${search}#billing`,
    html: await accountSection('billing'),
    modules: { billing: BILLING_PAGE, ...modules },
    routes,
    config,
  });
  await page.call(async ({ billing }, dropped, account, resolved) => {
    dropped.forEach((id) => document.getElementById(id).remove());
    await billing.boot(account, resolved);
  }, without, stored, payment);

  return {
    ...page,
    press: (selector) => page.call(({ billing }, pressed) => billing.press(pressed), selector),
    flow: () => page.call(({ billing }) => billing.cancelFlow()),
  };
}

/**
 * The billing state each account's card renders from, in order, on ONE page: the
 * section re-reads it whenever another account lands.
 * @param {object[]} accounts - stored documents
 * @param {object} [payment]
 * @returns {Promise<object[]>}
 */
async function billingStates(accounts, payment = paymentConfig()) {
  const { call } = await billingPage(accounts[0], { payment });

  return call(async ({ billing }, documents, resolved) => {
    const states = [];
    for (const stored of documents) {
      await billing.loadAccount(stored, resolved);
      states.push(billing.state());
    }
    return states;
  }, accounts, payment);
}

module.exports = {
  billingPage, billingStates, paymentConfig, paidAccount, trialingAccount, refusal, FREE_ACCOUNT, PRODUCTS, WEEK_FROM_NOW, MONTH_FROM_NOW,
};
