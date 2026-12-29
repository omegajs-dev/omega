/**
 * Payment service fixtures: the brand config, a method-level recording fake of
 * each provider's client, the answers a converged account gives on each, what
 * each provider says when it refuses, and the service run.
 */
const { ownEnv } = require('@omega.js/devkit/test');
const { STRIPE_API_VERSION } = require('@omega.js/config');
const { errors: { StripePermissionError } } = require('stripe');

const { OPERATIONS, DEFAULTS } = require('../../src/config.js');
const service = require('../../src/services/payment/index.js');
const { makeBrandRoot } = require('./config-fixture.js');

const BRAND_ID = 'fixture-brand';
const DOMAIN = 'fixture-brand.test';
const BRAND_NAME = 'Fixture Brand';
const BRAND_URL = `https://${DOMAIN}`;
const BRAND_DESC = 'A fixture brand';
const CONTACT_EMAIL = `support@${DOMAIN}`;
const BRANDMARK = `${BRAND_URL}/brandmark.png`;
const WEBHOOK_KEY = 'fixture-webhook-key';
const STRIPE_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?provider=stripe&key=${WEBHOOK_KEY}`;
const PAYPAL_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?provider=paypal&key=${WEBHOOK_KEY}`;
const CHARGEBEE_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?provider=chargebee&brand=${BRAND_ID}&key=${WEBHOOK_KEY}`;

// Mirrors of the handlers' event lists (pins the desired sets)
const STRIPE_EVENTS = [
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.paused', 'customer.subscription.resumed', 'customer.subscription.trial_will_end',
  'invoice.created', 'invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed',
  'invoice.payment_action_required',
  'checkout.session.completed', 'charge.succeeded', 'charge.failed', 'charge.refunded',
  'payment_intent.succeeded', 'payment_intent.payment_failed',
];
const PAYPAL_EVENTS = [
  'BILLING.SUBSCRIPTION.CREATED', 'BILLING.SUBSCRIPTION.ACTIVATED', 'BILLING.SUBSCRIPTION.UPDATED',
  'BILLING.SUBSCRIPTION.CANCELLED', 'BILLING.SUBSCRIPTION.SUSPENDED', 'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED', 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
  'CHECKOUT.ORDER.COMPLETED', 'CHECKOUT.ORDER.APPROVED',
  'PAYMENT.SALE.COMPLETED', 'PAYMENT.SALE.DENIED', 'PAYMENT.SALE.REFUNDED',
  'PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.REFUNDED',
  'INVOICING.INVOICE.CREATED', 'INVOICING.INVOICE.PAID', 'INVOICING.INVOICE.CANCELLED',
];

/**
 * Product set: a free tier (no prices, never reconciled), a subscription
 * with a trial, a one-time product, and an archived leftover (never
 * reconciled). Per-provider IDs are injected per test via `ids`.
 */
function makeProducts({ ids = {} } = {}) {
  return [
    { id: 'free', name: 'Free', type: 'subscription' },
    {
      id: 'plus',
      name: 'Plus',
      type: 'subscription',
      trial: { days: 14 },
      unitAmount: { monthly: 1000, annually: 10000 },
      ...(ids.plus || {}),
    },
    {
      id: 'credits',
      name: 'Credits',
      type: 'one-time',
      unitAmount: { once: 500 },
      ...(ids.credits || {}),
    },
    { id: 'old', name: 'Old', type: 'subscription', archived: true, unitAmount: { monthly: 300 } },
  ];
}

// Config where every provider already knows its product IDs
const CONVERGED_IDS = {
  plus: { stripe: { productId: 'prod_plus' }, paypal: { productId: 'PROD-PLUS' } },
  credits: { stripe: { productId: 'prod_credits' }, paypal: { productId: 'PROD-CREDITS' } },
};

function brandConfig({ url = BRAND_URL, products = makeProducts(), payment = {}, brandmark = BRANDMARK, firebase = {} } = {}) {
  const paymentDefaults = structuredClone(DEFAULTS.payment);
  return {
    brand: {
      id: BRAND_ID,
      name: BRAND_NAME,
      url,
      description: BRAND_DESC,
      contact: { email: CONTACT_EMAIL },
      images: brandmark ? { brandmark } : {},
    },
    cloud: { shared: false, ...firebase },
    payment: {
      ...paymentDefaults,
      ...payment,
      providers: { ...paymentDefaults.providers, ...(payment.providers || {}) },
      products,
    },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
  };
}

/** Method-level recording fake: a call with no configured response throws LOUDLY. */
function makeFake(name, readMethods, mutatingMethods, responses, { syncMethods = [], props = {} } = {}) {
  const api = { calls: [], ...props };

  for (const method of [...readMethods, ...mutatingMethods]) {
    const respond = (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`${name}: unexpected call ${method}(${JSON.stringify(args)})`);
      }
      const responder = responses[method];
      const result = typeof responder === 'function' ? responder(...args) : structuredClone(responder);
      return result;
    };
    // getAccountInfo is synchronous on the real PayPalAPI
    api[method] = syncMethods.includes(method) ? respond : async (...args) => respond(...args);
  }

  api.mutations = () => api.calls.filter((c) => mutatingMethods.includes(c.method));
  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

const STRIPE_READS = ['getAccount', 'getProduct', 'listAllProducts', 'listPricesForProduct', 'listWebhookEndpoints'];
const STRIPE_MUTATIONS = ['updateAccount', 'createProduct', 'updateProduct', 'createRecurringPrice', 'createOneTimePrice', 'archivePrice', 'createWebhookEndpoint', 'updateWebhookEndpoint', 'deleteWebhookEndpoint'];
const fakeStripe = (responses = {}) => makeFake('fakeStripe', STRIPE_READS, STRIPE_MUTATIONS, responses);

const PAYPAL_READS = ['getAccessToken', 'getAccountInfo', 'listProducts', 'getProduct', 'listPlansForProduct', 'listWebhooks'];
const PAYPAL_MUTATIONS = ['createProduct', 'updateProduct', 'createPlan', 'deactivatePlan', 'createWebhook', 'updateWebhook', 'deleteWebhook'];
const fakePaypal = (responses = {}) => makeFake('fakePaypal', PAYPAL_READS, PAYPAL_MUTATIONS, responses, { syncMethods: ['getAccountInfo'] });

const CHARGEBEE_READS = ['makeRequest', 'getItemFamily', 'getItem', 'listItemPricesForItem', 'getPlan', 'listWebhooks'];
const CHARGEBEE_MUTATIONS = ['createItemFamily', 'updateItemFamily', 'createItem', 'updateItem', 'createItemPrice', 'updateItemPrice', 'createWebhook', 'updateWebhook', 'deleteWebhook'];
const fakeChargebee = (responses = {}) => makeFake('fakeChargebee', CHARGEBEE_READS, CHARGEBEE_MUTATIONS, responses, { props: { site: 'fixture-site' } });

// ─── Converged responders ────────────────────────────────────────────────────

const STRIPE_ACCOUNT = {
  id: 'acct_1',
  business_profile: { name: BRAND_NAME, url: BRAND_URL, support_email: CONTACT_EMAIL, support_url: BRAND_URL },
};

function stripeConverged() {
  return {
    getAccount: STRIPE_ACCOUNT,
    getProduct: (id) => ({
      id,
      active: true,
      name: id === 'prod_plus' ? `${BRAND_NAME} - Plus` : `${BRAND_NAME} - Credits`,
      description: BRAND_DESC,
      url: BRAND_URL,
      images: [BRANDMARK],
      metadata: { brandId: BRAND_ID, productId: id === 'prod_plus' ? 'plus' : 'credits' },
    }),
    listPricesForProduct: (id) => (id === 'prod_plus'
      ? [
        { id: 'price_m', active: true, recurring: { interval: 'month' }, unit_amount: 1000, currency: 'usd' },
        { id: 'price_y', active: true, recurring: { interval: 'year' }, unit_amount: 10000, currency: 'usd' },
      ]
      : [{ id: 'price_o', active: true, unit_amount: 500, currency: 'usd' }]),
    listWebhookEndpoints: { data: [{ id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: STRIPE_API_VERSION, status: 'enabled', enabled_events: [...STRIPE_EVENTS] }] },
  };
}

function paypalPlan(id, intervalUnit, value, trialDays, currency = 'USD') {
  const cycles = [];
  if (trialDays > 0) {
    cycles.push({ tenure_type: 'TRIAL', total_cycles: trialDays, pricing_scheme: { fixed_price: { value: '0', currency_code: currency } } });
  }
  cycles.push({
    tenure_type: 'REGULAR',
    frequency: { interval_unit: intervalUnit },
    pricing_scheme: { fixed_price: { value, currency_code: currency } },
  });
  return { id, name: `plan ${id}`, status: 'ACTIVE', billing_cycles: cycles };
}

function paypalConverged() {
  return {
    getAccessToken: 'token',
    getAccountInfo: { appId: 'APP-1', environment: 'live', clientId: 'client-id-fixture' },
    getProduct: (id) => ({
      id,
      name: id === 'PROD-PLUS' ? `${BRAND_NAME} - Plus` : `${BRAND_NAME} - Credits`,
      description: BRAND_DESC,
      image_url: BRANDMARK,
      home_url: BRAND_URL,
    }),
    // Plus configures trial days, so each interval carries TWIN plans: the
    // trial twin and the skip-trial twin
    listPlansForProduct: (id) => (id === 'PROD-PLUS'
      ? [
        paypalPlan('P-M', 'MONTH', '10.00', 14),
        paypalPlan('P-M-NT', 'MONTH', '10.00', 0),
        paypalPlan('P-Y', 'YEAR', '100.00', 14),
        paypalPlan('P-Y-NT', 'YEAR', '100.00', 0),
      ]
      : []),
    listWebhooks: { webhooks: [{ id: 'WH-1', url: PAYPAL_WEBHOOK_URL, event_types: PAYPAL_EVENTS.map((name) => ({ name })) }] },
  };
}

function chargebeeConverged() {
  return {
    makeRequest: { list: [] }, // account probe
    getItemFamily: { id: BRAND_ID, name: BRAND_NAME },
    getItem: (id) => ({
      id,
      name: id === `${BRAND_ID}-plus` ? `${BRAND_NAME} - Plus` : `${BRAND_NAME} - Credits`,
      external_name: id === `${BRAND_ID}-plus` ? 'Plus' : 'Credits',
      description: BRAND_DESC,
      redirect_url: BRAND_URL,
      metadata: { brandId: BRAND_ID, productId: id === `${BRAND_ID}-plus` ? 'plus' : 'credits' },
    }),
    listItemPricesForItem: (id) => (id === `${BRAND_ID}-plus`
      ? [
        { id: `${BRAND_ID}-plus-monthly`, price: 1000, currency_code: 'USD', status: 'active', trial_period: 14, external_name: `${BRAND_NAME} - Plus (Monthly)` },
        { id: `${BRAND_ID}-plus-annually`, price: 10000, currency_code: 'USD', status: 'active', trial_period: 14, external_name: `${BRAND_NAME} - Plus (Annually)` },
      ]
      : []),
    listWebhooks: [{ id: 'cbwh_1', url: CHARGEBEE_WEBHOOK_URL, disabled: false }],
  };
}

// ─── What a provider refuses ─────────────────────────────────────────────────

/** A responder that throws what the provider's client throws. */
const refuse = (error) => () => { throw error; };

// PayPal's and Chargebee's clients put the provider's whole answer behind the call
const paypalError = (status, call, body) => new Error(`PayPal API error (${status} ${call}): ${JSON.stringify(body)}`);
const chargebeeError = (status, call, body) => new Error(`Chargebee API error (${status} ${call}): ${JSON.stringify({ ...body, http_status_code: status })}`);

/** Each provider's answer to a key without the permission for the call. */
const DENIED = {
  stripe: refuse(new StripePermissionError({ statusCode: 403, message: 'The provided key \'rk_test_***\' does not have the required permissions for this endpoint on account \'acct_1\'.' })),
  paypal: refuse(paypalError(403, 'POST /v1', { name: 'NOT_AUTHORIZED', message: 'Authorization failed due to insufficient permissions.', details: [{ issue: 'PERMISSION_DENIED' }] })),
  chargebee: refuse(chargebeeError(403, 'POST /items', { message: 'The API key does not have permission for this operation.', api_error_code: 'api_authorization_failed' })),
};

// ─── The run ─────────────────────────────────────────────────────────────────

/** Writeback target mirroring the config's products: matcher paths self-locate by id. */
function writebackSource(config) {
  const rows = (config.payment?.products || []).map((p) => `      { id: '${p.id}' }, // ${p.name || p.id}`).join('\n');
  return `// Payment fixture: comments must survive product-id writeback\n{\n  payment: {\n    products: [\n${rows}\n    ],\n  },\n}\n`;
}

/**
 * The two Dashboard-only confirmations live in config, so a
 * fixture brand that has already stamped them says so there.
 * true = both, 'radar' / 'disputes' = just that one.
 */
function withConfirmed(config, confirmed) {
  if (!confirmed) {
    return config;
  }

  const stripe = {
    ...config.payment?.providers?.stripe,
    ...(confirmed === true || confirmed === 'radar' ? { radarConfirmed: true } : {}),
    ...(confirmed === true || confirmed === 'disputes' ? { disputesConfirmed: true } : {}),
  };

  return {
    ...config,
    payment: { ...config.payment, providers: { ...config.payment?.providers, stripe } },
  };
}

// Each run has an env of its own that holds the webhook key, unless `options` names one.
function runService(rawConfig, { stripe = null, paypal = null, chargebee = null, options = {}, confirmed = false, brandRoot } = {}) {
  const config = withConfirmed(rawConfig, confirmed);

  return service.run({
    brandId: BRAND_ID,
    brandRoot: brandRoot || makeBrandRoot(writebackSource(config)), // product ops write into config/omega.json5 here
    brandConfig: config,
    brand: { id: BRAND_ID, config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.payment,
    options: { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY }), ...options },
    stripeApi: stripe,
    paypalApi: paypal,
    chargebeeApi: chargebee,
  });
}

module.exports = {
  BRAND_ID, DOMAIN, BRAND_NAME, BRAND_URL, BRAND_DESC, CONTACT_EMAIL, BRANDMARK, WEBHOOK_KEY,
  STRIPE_WEBHOOK_URL, PAYPAL_WEBHOOK_URL, CHARGEBEE_WEBHOOK_URL, STRIPE_EVENTS, PAYPAL_EVENTS,
  makeProducts, CONVERGED_IDS, brandConfig, fakeStripe, fakePaypal, fakeChargebee,
  STRIPE_ACCOUNT, stripeConverged, paypalPlan, paypalConverged, chargebeeConverged,
  refuse, paypalError, chargebeeError, DENIED, writebackSource, runService,
};
