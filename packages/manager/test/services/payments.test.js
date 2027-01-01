/**
 * Payment service tests — all 11 operations against method-level recording
 * fakes for Stripe, PayPal, and Chargebee. Proves skip semantics (enabled
 * flag, paid-product gate, per-provider credentials, --provider filter,
 * config `false` disables), the converged zero-mutation no-op across all
 * three providers, product resolution self-heal (Stripe by metadata,
 * PayPal by exact name, Chargebee by deterministic ID), price/plan drift
 * reconciliation, webhook create/diff/re-enable with exact payloads, the
 * no-API manual-guidance ops (radar/disputes warned until confirmed), the
 * dry-run guarantee on a fully drifted account, and what a refused change
 * holds back.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, changedEnvNames, captureConsole } = require('@omega.js/devkit/test');
const { parseEnv, stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');
const { errors: { StripeAPIError, StripeConnectionError, StripeInvalidRequestError, StripePermissionError, StripeRateLimitError } } = require('stripe');

const { generatedEnvKeys, STRIPE_API_VERSION } = require('@omega.js/config');
const { DEFAULTS } = require('../../src/config.js');
const { hidingKey } = require('../../src/lib/webhook-key.js');
const { StripeAPI } = require('../../src/services/payment/lib/stripe-api.js');
const workspaceEnvKeys = require('../../src/services/workspace/ensure/env-keys.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');
const { openTtyPrompt } = require('../lib/interactive.js');
const {
  BRAND_ID, DOMAIN, BRAND_NAME, BRAND_URL, BRAND_DESC, CONTACT_EMAIL, BRANDMARK, WEBHOOK_KEY,
  STRIPE_WEBHOOK_URL, PAYPAL_WEBHOOK_URL, CHARGEBEE_WEBHOOK_URL, STRIPE_EVENTS, PAYPAL_EVENTS,
  makeProducts, CONVERGED_IDS, brandConfig, fakeStripe, fakePaypal, fakeChargebee,
  STRIPE_ACCOUNT, stripeConverged, paypalPlan, paypalConverged, chargebeeConverged,
  refuse, paypalError, chargebeeError, DENIED, writebackSource, runService,
} = require('../lib/payment-fixture.js');
const { DOWN_ARROW, waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

// Tests must never see real credentials from the shell environment
applyEnv({ STRIPE_SECRET_KEY: undefined, PAYPAL_CLIENT_SECRET: undefined, CHARGEBEE_API_KEY: undefined, COINBASE_COMMERCE_API_KEY: undefined, OMEGA_WEBHOOK_KEY: undefined });

// A brand with no domain of its own: brand.url is its GitHub Pages address
const PAGES_URL = 'https://dreamr-design.github.io/dreamr-web';

// Legacy twins on the brand's OWN host (omega-manager wrote `?processor=`) and
// a stranger on another host: only the twins are stale
const STRIPE_LEGACY_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?processor=stripe&key=${WEBHOOK_KEY}`;
const PAYPAL_LEGACY_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?processor=paypal&key=${WEBHOOK_KEY}`;
const CHARGEBEE_LEGACY_WEBHOOK_URL = `https://api.${DOMAIN}/omega/payments/webhook?processor=chargebee&brand=${BRAND_ID}&key=${WEBHOOK_KEY}`;
const FOREIGN_WEBHOOK_URL = 'https://api.someone-else.test/omega/payments/webhook?provider=stripe&key=not-ours';

/** A webhook URL as a printed line shows it: the key's value hidden. */
const redacted = (url) => url.replace(`key=${WEBHOOK_KEY}`, 'key=***');

// Chargebee's own event list: a listed webhook never shows it, so no converged account holds it
const CHARGEBEE_EVENTS = [
  'subscription_created', 'subscription_started', 'subscription_activated', 'subscription_changed',
  'subscription_cancelled', 'subscription_paused', 'subscription_resumed', 'subscription_renewed',
  'subscription_reactivated', 'subscription_trial_end_reminder',
  'payment_succeeded', 'payment_failed', 'payment_refunded',
  'invoice_generated', 'invoice_updated',
];

/**
 * A converged Stripe account whose webhook endpoints change as a run creates and deletes
 * them; a create is made in the stated version, as StripeAPI asks (the stripe-api case).
 */
function stripeWithEndpoints(endpoints) {
  const responses = stripeConverged();

  responses.listWebhookEndpoints = () => ({ data: structuredClone(endpoints) });
  responses.createWebhookEndpoint = (url, events) => {
    const created = { id: `we_new_${endpoints.length}`, url, status: 'enabled', enabled_events: events, api_version: STRIPE_API_VERSION };

    endpoints.push(created);
    return structuredClone(created);
  };
  responses.deleteWebhookEndpoint = (id) => {
    endpoints.splice(endpoints.findIndex((endpoint) => endpoint.id === id), 1);
    return { id, deleted: true };
  };

  return fakeStripe(responses);
}

// ─── What a provider refuses ─────────────────────────────────────────────────

const missingItem = refuse(chargebeeError(404, 'GET /items', { message: 'item not found', api_error_code: 'resource_not_found' }));

/** Each step that writes for a provider, with what of the converged account drifted and the write that is refused. */
const REFUSED_STEPS = {
  'paypal-webhook': {
    paypal: { listWebhooks: { webhooks: [{ id: 'WH-1', url: PAYPAL_WEBHOOK_URL, event_types: [{ name: 'BILLING.SUBSCRIPTION.CREATED' }] }] }, updateWebhook: DENIED.paypal },
  },
  'paypal-products': {
    paypal: { getProduct: (id) => ({ ...paypalConverged().getProduct(id), description: 'An old one', home_url: 'https://old.test' }), updateProduct: DENIED.paypal },
  },
  'stripe-webhook': {
    stripe: {
      listWebhookEndpoints: { data: [{ id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: STRIPE_API_VERSION, status: 'disabled', enabled_events: STRIPE_EVENTS }] },
      updateWebhookEndpoint: DENIED.stripe,
    },
  },
  'stripe-products': {
    stripe: { getProduct: (id) => ({ ...stripeConverged().getProduct(id), url: 'https://old.test' }), updateProduct: DENIED.stripe },
  },
  'chargebee-webhook': {
    chargebee: { listWebhooks: [{ id: 'cbwh_1', url: CHARGEBEE_WEBHOOK_URL, disabled: true }], updateWebhook: DENIED.chargebee },
  },
  'chargebee-products': {
    chargebee: { listItemPricesForItem: (id) => chargebeeConverged().listItemPricesForItem(id).map((price) => ({ ...price, price: 900 })), updateItemPrice: DENIED.chargebee },
  },
};

// What each of those steps reads, so a run shows which of them it reached
const STEP_READS = { paypal: ['listWebhooks', 'getProduct'], stripe: ['listWebhookEndpoints', 'getProduct'], chargebee: ['listWebhooks', 'getItem'] };

/** Three products no provider has yet, one price each. */
const THREE_PRODUCTS = ['Starter', 'Plus', 'Pro'].map((name) => ({ id: name.toLowerCase(), name, type: 'subscription', unitAmount: { monthly: 1000 } }));

/**
 * Each provider over those three, refusing Plus: the products it was asked a price for,
 * those it is due one for, and the ids config holds after (Chargebee's are never stored).
 */
const PLUS_REFUSED = {
  stripe: {
    api: () => fakeStripe({
      ...stripeConverged(),
      listAllProducts: [],
      createProduct: ({ productId }) => {
        if (productId === 'plus') throw new StripeInvalidRequestError({ statusCode: 400, code: 'url_invalid', param: 'images[0]', message: 'Not a valid URL' });
        return { id: `prod_${productId}` };
      },
      listPricesForProduct: [],
      createRecurringPrice: { id: 'price_new' },
    }),
    priced: (api) => api.callsTo('createRecurringPrice').map(({ args }) => args[0]),
    due: ['prod_starter', 'prod_pro'],
    saved: ['prod_starter', undefined, 'prod_pro'],
    reason: /Not a valid URL/,
  },
  paypal: {
    api: () => fakePaypal({
      ...paypalConverged(),
      listProducts: [],
      createProduct: ({ name }) => {
        if (name === `${BRAND_NAME} - Plus`) throw paypalError(400, 'POST /v1/catalogs/products', { name: 'INVALID_REQUEST', message: 'Request is not well-formed, syntactically incorrect, or violates schema.' });
        return { id: `PROD-${name.split(' - ')[1]}` };
      },
      listPlansForProduct: [],
      createPlan: { id: 'P-NEW' },
    }),
    priced: (api) => api.callsTo('createPlan').map(({ args }) => args[0].productId),
    due: ['PROD-Starter', 'PROD-Pro'],
    saved: ['PROD-Starter', undefined, 'PROD-Pro'],
    reason: /violates schema/,
  },
  chargebee: {
    api: () => fakeChargebee({
      ...chargebeeConverged(),
      getItem: missingItem,
      createItem: ({ id }) => {
        if (id === `${BRAND_ID}-plus`) throw chargebeeError(400, 'POST /items', { message: 'description : is too long', api_error_code: 'param_wrong_value' });
        return { id };
      },
      listItemPricesForItem: [],
      createItemPrice: ({ id }) => ({ id }),
    }),
    priced: (api) => api.callsTo('createItemPrice').map(({ args }) => args[0].itemId),
    due: [`${BRAND_ID}-starter`, `${BRAND_ID}-pro`],
    saved: [undefined, undefined, undefined],
    reason: /param_wrong_value/,
  },
};

/**
 * Each provider's webhooks: the brand's address, one as its list shows it (working, or off or with
 * an event missing), the account over a list of them, its three writes, and its refusal of an address.
 */
const WEBHOOKS = {
  stripe: {
    url: STRIPE_WEBHOOK_URL,
    hook: (id, url, works = true) => ({ id, url, api_version: STRIPE_API_VERSION, status: works ? 'enabled' : 'disabled', enabled_events: STRIPE_EVENTS }),
    over: (hooks, answers) => fakeStripe({ ...stripeConverged(), listWebhookEndpoints: { data: hooks }, ...answers }),
    writes: { create: 'createWebhookEndpoint', mend: 'updateWebhookEndpoint', remove: 'deleteWebhookEndpoint' },
    badAddress: (url) => new StripeInvalidRequestError({ statusCode: 400, code: 'url_invalid', param: 'url', message: `Invalid URL: ${url}` }),
  },
  paypal: {
    url: PAYPAL_WEBHOOK_URL,
    hook: (id, url, works = true) => ({ id, url, event_types: PAYPAL_EVENTS.slice(works ? 0 : 1).map((name) => ({ name })) }),
    over: (hooks, answers) => fakePaypal({ ...paypalConverged(), listWebhooks: { webhooks: hooks }, ...answers }),
    writes: { create: 'createWebhook', mend: 'updateWebhook', remove: 'deleteWebhook' },
    badAddress: (url) => paypalError(400, 'POST /v1/notifications/webhooks', {
      name: 'VALIDATION_ERROR', message: 'Invalid data provided', details: [{ field: 'url', value: url, issue: 'Not a valid webhook URL' }],
    }),
  },
  chargebee: {
    url: CHARGEBEE_WEBHOOK_URL,
    hook: (id, url, works = true) => ({ id, url, disabled: !works }),
    over: (hooks, answers) => fakeChargebee({ ...chargebeeConverged(), listWebhooks: hooks, ...answers }),
    writes: { create: 'createWebhook', mend: 'updateWebhook', remove: 'deleteWebhook' },
    badAddress: (url) => chargebeeError(400, 'POST /webhook_endpoints', { message: `url : ${url} is not a valid url`, api_error_code: 'param_wrong_value' }),
  },
};

/**
 * One provider's run over `hooks`, its webhook writes answered but for those `refused`. `wrote` is
 * what it was asked to write, in order: `create`, `mend`, or `remove` with the id.
 */
async function runWebhooks(provider, hooks, refused = {}) {
  const { url, hook, over, writes } = WEBHOOKS[provider];
  const kinds = Object.entries(writes);
  const api = over(hooks, Object.fromEntries(kinds.map(([kind, method]) => [method, refused[kind] || hook('made', url)])));

  const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { [provider]: api, options: { provider }, confirmed: true });

  const wrote = api.mutations().map(({ method, args }) => {
    const [kind] = kinds.find(([, name]) => name === method);
    return kind === 'remove' ? `remove ${args[0]}` : kind;
  });
  return { result, wrote };
}

/** A converged Stripe account but for its profile's name, whose correction ends in `error`. */
const stripeRefusingProfile = (error) => fakeStripe({
  ...stripeConverged(),
  getAccount: { ...STRIPE_ACCOUNT, business_profile: { ...STRIPE_ACCOUNT.business_profile, name: 'Old Name' } },
  updateAccount: refuse(error),
});

// PayPal mints no sandbox buyer through any API, so the walk reminds instead of precreating: sandbox runs close paypal-products with
// the buyer note, live runs and unconfigured PayPal stay silent.

const BUYER_REMINDER = 'sandbox BUYER account';

// ─── Interactive provider credential entry (config-landing flow) ────────────

const { providerSetupFlow } = require('../../src/services/payment/lib/provider-setup.js');
const { readFileSync, existsSync } = require('node:fs');
const { join: joinPath } = require('node:path');

const PROVIDER_FLOW_CONFIG = `{
  // Fixture Brand — provider writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  payment: {
    providers: {
      stripe: { updateAccountInfo: true }, // publishableKey lands here
    },
  },
}
`;

function providerFlowContext(brandRoot) {
  return {
    brandId: 'fixture-brand',
    brandRoot,
    options: { env: ownEnv(['STRIPE_SECRET_KEY']) },
    brandConfig: {
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
      payment: { providers: { stripe:{ updateAccountInfo: true } } },
      // A payment secret is the backend's: a brand with no backend is never asked for one
      targets: { backend: { type: 'backend' } },
    },
  };
}

// ─── Coinbase Commerce: the ask with no public half ──────────────────

const COINBASE_FLOW_CONFIG = `{
  // Fixture Brand — provider writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  payment: {
    providers: {
      coinbase: { enabled: true }, // the whole switch
    },
  },
}
`;

function coinbaseFlowContext(brandRoot) {
  return {
    brandId: 'fixture-brand',
    brandRoot,
    options: { env: ownEnv(['COINBASE_COMMERCE_API_KEY']) },
    brandConfig: {
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
      payment: { providers: { coinbase:{ enabled: true } } }, targets: { backend: { type: 'backend' } },
    },
  };
}

describe('payment', () => {
  // ─── Defaults pins ───────────────────────────────────────────────────────────
  test('payment: manager defaults — enabled, null public keys, radar rules, NO company organizationId', () => {
    assert.strictEqual(DEFAULTS.payment.enabled, true);
    assert.strictEqual(DEFAULTS.payment.providers.stripe.publishableKey, null);
    assert.strictEqual(DEFAULTS.payment.providers.stripe.updateAccountInfo, true);
    assert.strictEqual(DEFAULTS.payment.providers.stripe.radar.length, 9);
    assert.strictEqual(DEFAULTS.payment.providers.paypal.clientId, null);
    assert.strictEqual(DEFAULTS.payment.providers.chargebee.site, null);
    // Coinbase Commerce is OFF by default: its whole credential is a secret the
    // manager cannot detect.
    assert.strictEqual(DEFAULTS.payment.providers.coinbase.enabled, false);
    assert.deepStrictEqual(DEFAULTS.payment.products, []);
    // De-ITW pins: no company Stripe org ID; product images come from
    // brand.images.brandmark, not a hardcoded company CDN
    assert.ok(!('organizationId' in DEFAULTS.payment.providers.stripe));
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('payment: payment.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ payment: { enabled: false } }), { stripe: fakeStripe() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /payment\.enabled/);
  });

  test('payment: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { stripe: fakeStripe() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  test('payment: skips when no product has prices (free/archived only)', async () => {
    const products = [
      { id: 'free', name: 'Free', type: 'subscription' },
      { id: 'old', name: 'Old', type: 'subscription', archived: true, unitAmount: { monthly: 300 } },
    ];
    const result = await runService(brandConfig({ products }), { stripe: fakeStripe() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no paid products/);
  });

  test('payment: skips without any provider credentials, naming all three', async () => {
    const result = await runService(brandConfig()); // no injected apis, env scrubbed
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /STRIPE_SECRET_KEY/);
    assert.match(result.reason, /PAYPAL_CLIENT_SECRET/);
    assert.match(result.reason, /CHARGEBEE_API_KEY/);
  });

  test('payment: --provider filter narrows to that provider and ignores the others’ clients', async () => {
    const stripe = fakeStripe();
    const paypal = fakePaypal(paypalConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, { stripe, paypal, options: { provider: 'paypal' } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(stripe.calls.length, 0); // filtered out — never touched, not even getAccount
    assert.ok(paypal.calls.length > 0);
  });

  test('payment: unknown --provider skips with guidance', async () => {
    const result = await runService(brandConfig(), { stripe: fakeStripe(), options: { provider: 'venmo' } });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /unknown --provider "venmo"/);
  });

  test('payment: --provider=coinbase asks for the key and then says it reconciles nothing', async () => {
    // Coinbase Commerce is a real provider with ZERO operations: no catalog, no
    // webhook API. Narrowing a run to it must not answer the sibling sentence
    // ("not configured"), which would read as a setup failure on a brand that is
    // configured perfectly well. Non-interactive here, so no gate opens.
    const result = await runService(brandConfig(), { stripe: fakeStripe(), options: { provider: 'coinbase' } });

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /coinbase has nothing to reconcile/);
    assert.doesNotMatch(result.reason, /not configured/, 'a configured brand is never told it is unconfigured');
  });

  test('payment: providers.stripe = false disables Stripe even with credentials present', async () => {
    const stripe = fakeStripe();
    const paypal = fakePaypal(paypalConverged());
    const config = brandConfig({
      products: makeProducts({ ids: CONVERGED_IDS }),
      payment: { providers: { stripe: false, chargebee: false } },
    });

    const result = await runService(config, { stripe, paypal });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(stripe.calls.length, 0);
    assert.ok(paypal.calls.length > 0);
  });

  // ─── The flagship: converged account = zero mutations ────────────────────────
  test('payment: fully converged across all three providers — reads only, zero mutations', async () => {
    const stripe = fakeStripe(stripeConverged());
    const paypal = fakePaypal(paypalConverged());
    const chargebee = fakeChargebee(chargebeeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, {
      stripe, paypal, chargebee,
      confirmed: true,
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(stripe.mutations(), []);
    assert.deepStrictEqual(paypal.mutations(), []);
    assert.deepStrictEqual(chargebee.mutations(), []);

    // Setup resolves the account ID fresh and carries it to the deep-links
    assert.strictEqual(result.state.stripeAccountId, 'acct_1');

    // Free + archived products were never reconciled anywhere
    const stripeProductIds = stripe.callsTo('getProduct').map((c) => c.args[0]);
    assert.deepStrictEqual(stripeProductIds.sort(), ['prod_credits', 'prod_plus']);
    const chargebeeItemIds = chargebee.callsTo('getItem').map((c) => c.args[0]);
    assert.deepStrictEqual(chargebeeItemIds.sort(), [`${BRAND_ID}-credits`, `${BRAND_ID}-plus`]);
  });

  // ─── Stripe ──────────────────────────────────────────────────────────────────
  test('stripe-radar: warned with rules + account deep-link until confirmed', async () => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, { stripe, confirmed: 'disputes' });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.stripeRadar.rules, 9);
    assert.strictEqual(result.output.stripeRadar.radarUrl, 'https://dashboard.stripe.com/acct_1/radar/rules');
    assert.deepStrictEqual(stripe.mutations(), []);
  });

  test('stripe-disputes: warned with settings deep-link until confirmed', async () => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, { stripe, confirmed: 'radar' });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.stripeDisputes.disputesUrl, 'https://dashboard.stripe.com/acct_1/settings/disputes');
    assert.deepStrictEqual(stripe.mutations(), []);
  });

  test('stripe-radar + disputes: Enter-gated opens + confirms, asked even under --yes, stamp both flags, service passes', async (t) => {
    const stripe = fakeStripe(stripeConverged());
    // paypal/chargebee disabled — enabled-but-unconfigured providers would
    // offer their credential-entry flow first in an interactive run
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }), payment: { providers: { paypal: false, chargebee: false } } });

    // pressEnterToOpen launches through devkit's one opener, so stub it
    const opener = require('@omega.js/devkit/open');
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(writebackSource(config));

    try {
      const run = runService(config, { stripe, brandRoot, options: { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, OMEGA_YES: '1' }) } });
      await tty.answer('Press Enter to open the Stripe Radar rules page', '\r');
      await waitForOutput(tty.streams, 'Radar rules added in the Dashboard?');
      assert.ok(!readConfigSource(brandRoot).includes('radarConfirmed'), 'nothing is written before the answer');
      tty.streams.input.write('y\r');
      await tty.answer('Press Enter to open the Stripe dispute settings', '\r');
      await tty.answer('Enhanced Dispute Protection activated in the Dashboard?', 'y\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      // Both confirms stamp their home in omega.json5 — nothing else
      // can re-check them, so the next run believes the file
      const written = readConfigSource(brandRoot);
      assert.match(written, /radarConfirmed: true/);
      assert.match(written, /disputesConfirmed: true/);
      assert.deepStrictEqual(opened, [
        'https://dashboard.stripe.com/acct_1/radar/rules',
        'https://dashboard.stripe.com/acct_1/settings/disputes',
      ]);
      assert.deepStrictEqual(stripe.mutations(), []);
    } finally {
      tty.close();
    }
  });

  test('stripe-radar: interactive decline stays warned and unstamped', async (t) => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }), payment: { providers: { paypal: false, chargebee: false } } });

    const opener = require('@omega.js/devkit/open');
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(writebackSource(config));

    try {
      const run = runService(config, { stripe, confirmed: 'disputes', brandRoot });
      await tty.answer('Press Enter to open the Stripe Radar rules page', '\r');
      await tty.answer('Radar rules added in the Dashboard?', 'n\r');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.ok(!readConfigSource(brandRoot).includes('radarConfirmed'));
    } finally {
      tty.close();
    }
  });

  test('stripe-radar: dry-run never prompts, even with a TTY', async () => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(writebackSource(config));

    try {
      // No tty.answer — if the handler wrongly prompted, this would time out
      const result = await runService(config, {
        stripe, confirmed: 'disputes', options: { dryRun: true }, brandRoot,
      });

      assert.strictEqual(result.status, 'warned');
      assert.ok(!readConfigSource(brandRoot).includes('radarConfirmed'));
    } finally {
      tty.close();
    }
  });

  test('stripe-account: business profile drift → minimal update payload', async () => {
    const responses = stripeConverged();
    responses.getAccount = {
      id: 'acct_1',
      business_profile: { name: 'Old Name', url: BRAND_URL, support_email: CONTACT_EMAIL, support_url: BRAND_URL },
    };
    responses.updateAccount = { id: 'acct_1' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('updateAccount').map((c) => c.args), [
      ['acct_1', { business_profile: { name: BRAND_NAME } }],
    ]);
  });

  test('stripe-account: with no contact email, a brand.url with a slash at its end gives the support address on the bare domain', async () => {
    const url = `${BRAND_URL}/`;
    const stripe = fakeStripe({
      ...stripeConverged(),
      getAccount: { id: 'acct_1', business_profile: { name: BRAND_NAME, url, support_email: null, support_url: url } },
      updateAccount: { id: 'acct_1' },
      updateProduct: (id) => ({ id }),
    });
    const config = brandConfig({ url, products: makeProducts({ ids: CONVERGED_IDS }) });
    delete config.brand.contact;

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('updateAccount').map((c) => c.args), [
      ['acct_1', { business_profile: { support_email: `support@${DOMAIN}` } }],
    ]);
  });

  test('stripe-products: missing everywhere → exact create payloads + prices + config writeback', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = stripeConverged();
    responses.listAllProducts = []; // nothing to self-heal against
    responses.createProduct = { id: 'prod_new' };
    responses.listPricesForProduct = [];
    responses.createRecurringPrice = (productId, amount, interval) => ({ id: `price_${interval}` });
    const stripe = fakeStripe(responses);

    const config = brandConfig({ products });
    const brandRoot = makeBrandRoot(writebackSource(config));
    const result = await runService(config, {
      stripe, confirmed: true, brandRoot,
    });

    assert.deepStrictEqual(stripe.callsTo('createProduct').map((c) => c.args), [[{
      name: `${BRAND_NAME} - Plus`,
      brandId: BRAND_ID,
      productId: 'plus',
      description: BRAND_DESC,
      images: [BRANDMARK],
      url: BRAND_URL,
    }]]);
    assert.deepStrictEqual(stripe.callsTo('createRecurringPrice').map((c) => c.args), [
      ['prod_new', 1000, 'monthly', 'USD'],
      ['prod_new', 10000, 'annually', 'USD'],
    ]);
    const written = readConfigSource(brandRoot);
    assert.ok(written.includes(`{ id: 'plus', stripe: { productId: "prod_new" } }, // Plus`));
    assert.ok(written.includes('// Payment fixture: comments must survive product-id writeback'));
  });

  test('stripe-products: an unconfigured id self-heals by metadata match — no create', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = stripeConverged();
    responses.listAllProducts = [structuredClone(responses.getProduct('prod_plus'))];
    const stripe = fakeStripe(responses);

    const config = brandConfig({ products });
    const brandRoot = makeBrandRoot(writebackSource(config));
    await runService(config, { stripe, confirmed: true, brandRoot });

    assert.strictEqual(stripe.callsTo('createProduct').length, 0);
    assert.strictEqual(stripe.callsTo('getProduct').length, 0); // list objects are full — no refetch
    assert.ok(readConfigSource(brandRoot).includes(`{ id: 'plus', stripe: { productId: "prod_plus" } }, // Plus`));
  });

  test('stripe-products: a self-healed id is also written back into omega.json5', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = stripeConverged();
    responses.listAllProducts = [structuredClone(responses.getProduct('prod_plus'))];
    const config = brandConfig({ products });
    const brandRoot = makeBrandRoot(writebackSource(config));

    await runService(config, {
      stripe: fakeStripe(responses), confirmed: true, brandRoot,
    });

    assert.ok(readConfigSource(brandRoot).includes(`{ id: 'plus', stripe: { productId: "prod_plus" } }, // Plus`));
  });

  test('stripe-products: price drift → stale actives archived, correct price created', async () => {
    const responses = stripeConverged();
    responses.listPricesForProduct = (id) => (id === 'prod_plus'
      ? [
        { id: 'price_m_old', active: true, recurring: { interval: 'month' }, unit_amount: 900, currency: 'usd' }, // wrong amount
        { id: 'price_y', active: true, recurring: { interval: 'year' }, unit_amount: 10000, currency: 'usd' },    // converged
      ]
      : [{ id: 'price_o', active: true, unit_amount: 500, currency: 'usd' }]);
    responses.archivePrice = { id: 'price_m_old', active: false };
    responses.createRecurringPrice = { id: 'price_m_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('archivePrice').map((c) => c.args), [['price_m_old']]);
    assert.deepStrictEqual(stripe.callsTo('createRecurringPrice').map((c) => c.args), [['prod_plus', 1000, 'monthly', 'USD']]);
  });

  test('stripe-webhook: missing → created with exact URL + events', async () => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = { data: [{ id: 'we_other', url: 'https://elsewhere.test/hook', status: 'enabled', enabled_events: ['charge.succeeded'] }] };
    responses.createWebhookEndpoint = { id: 'we_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('createWebhookEndpoint').map((c) => c.args.slice(0, 2)), [
      [STRIPE_WEBHOOK_URL, STRIPE_EVENTS],
    ]);
  });

  test('stripe-webhook: a brand on a default Pages host points the webhook at its Cloud Functions address', async () => {
    const responses = stripeConverged();
    responses.getAccount = { id: 'acct_1', business_profile: { name: BRAND_NAME, url: PAGES_URL, support_email: CONTACT_EMAIL, support_url: PAGES_URL } };
    responses.updateProduct = (id) => ({ id });
    responses.listWebhookEndpoints = { data: [] };
    responses.createWebhookEndpoint = { id: 'we_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ url: PAGES_URL, products: makeProducts({ ids: CONVERGED_IDS }), firebase: { config: { projectId: 'dreamr-app' } } });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('createWebhookEndpoint').map((c) => c.args[0]), [
      `https://us-central1-dreamr-app.cloudfunctions.net/omega_api/omega/payments/webhook?provider=stripe&key=${WEBHOOK_KEY}`,
    ]);
  });

  test('stripe-account: a Pages brand with no contact email skips the profile, never inventing support@<pages host>', async () => {
    const responses = stripeConverged();
    responses.getAccount = { id: 'acct_1', business_profile: { name: BRAND_NAME, url: PAGES_URL, support_email: null, support_url: PAGES_URL } };
    responses.updateAccount = { id: 'acct_1' };
    responses.updateProduct = (id) => ({ id });
    responses.listWebhookEndpoints = { data: [] };
    responses.createWebhookEndpoint = { id: 'we_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ url: PAGES_URL, products: makeProducts({ ids: CONVERGED_IDS }), firebase: { config: { projectId: 'dreamr-app' } } });
    delete config.brand.contact;

    const result = await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('updateAccount'), []);
    assert.strictEqual(result.output.stripeAccount.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
  });

  test('stripe-webhook: event drift → single enabled_events update', async () => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = {
      data: [{ id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: STRIPE_API_VERSION, status: 'enabled', enabled_events: STRIPE_EVENTS.slice(0, 5).concat(['obsolete.event']) }],
    };
    responses.updateWebhookEndpoint = { id: 'we_1' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('updateWebhookEndpoint').map((c) => c.args), [
      ['we_1', { enabled_events: STRIPE_EVENTS }],
    ]);
  });

  test('stripe-webhook: disabled endpoint → re-enabled (events already converged)', async () => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = {
      data: [{ id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: STRIPE_API_VERSION, status: 'disabled', enabled_events: [...STRIPE_EVENTS] }],
    };
    responses.updateWebhookEndpoint = { id: 'we_1' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('updateWebhookEndpoint').map((c) => c.args), [
      ['we_1', { disabled: false }],
    ]);
  });

  test('stripe-webhook: legacy twin on the brand host → deleted; the desired URL and other hosts untouched', async (t) => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = {
      data: [
        { id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: STRIPE_API_VERSION, status: 'enabled', enabled_events: [...STRIPE_EVENTS] },
        { id: 'we_legacy', url: STRIPE_LEGACY_WEBHOOK_URL, status: 'enabled', enabled_events: [...STRIPE_EVENTS] },
        { id: 'we_foreign', url: FOREIGN_WEBHOOK_URL, status: 'enabled', enabled_events: [...STRIPE_EVENTS] },
      ],
    };
    responses.deleteWebhookEndpoint = { id: 'we_legacy', deleted: true };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const lines = captureConsole(t);
    const result = await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('deleteWebhookEndpoint').map((c) => c.args), [['we_legacy']]);
    assert.deepStrictEqual(stripe.callsTo('updateWebhookEndpoint'), []);
    assert.deepStrictEqual(stripe.callsTo('createWebhookEndpoint'), []);

    assert.deepStrictEqual(ended(result, 'stripe-webhook'), ['made']);
    assert.ok(!lines.some((line) => line.includes(WEBHOOK_KEY)));
  });

  test('stripe-webhook: converged host → a second run still makes no webhook calls', async () => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { stripe, confirmed: true });
    await runService(config, { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.mutations(), []);
  });

  test('payment webhooks: a dry run over a legacy twin prints the delete it would make and deletes nothing, on each provider', async (t) => {
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const stripeResponses = stripeConverged();
    stripeResponses.listWebhookEndpoints.data.push({ id: 'we_legacy', url: STRIPE_LEGACY_WEBHOOK_URL, status: 'enabled', enabled_events: [...STRIPE_EVENTS] });
    const paypalResponses = paypalConverged();
    paypalResponses.listWebhooks.webhooks.push({ id: 'WH-LEGACY', url: PAYPAL_LEGACY_WEBHOOK_URL, event_types: PAYPAL_EVENTS.map((name) => ({ name })) });
    const chargebeeResponses = chargebeeConverged();
    chargebeeResponses.listWebhooks.push({ id: 'cbwh_legacy', url: CHARGEBEE_LEGACY_WEBHOOK_URL, disabled: false });
    const lines = captureConsole(t);

    for (const [provider, api, remove] of [
      ['stripe', fakeStripe(stripeResponses), 'deleteWebhookEndpoint'],
      ['paypal', fakePaypal(paypalResponses), 'deleteWebhook'],
      ['chargebee', fakeChargebee(chargebeeResponses), 'deleteWebhook'],
    ]) {
      lines.splice(0);

      const result = await runService(config, { [provider]: api, options: { provider, dryRun: true }, confirmed: true });

      assert.deepStrictEqual(api.callsTo(remove), [], `${provider} deletes nothing`);
      assert.deepStrictEqual(ended(result, `${provider}-webhook`), ['planned'], `${provider} plans the one delete`);
      assert.deepStrictEqual(unsaid(result, lines), [], `${provider} prints the delete it would make`);
    }
  });

  // ─── Stripe's API version on the endpoint ────────────────────────────────────
  test('stripe-api: the client and every endpoint it creates ask for the stated API version', async () => {
    // The SDK builds its client with no call to Stripe; the one create is recorded instead of sent
    const api = new StripeAPI('sk_test_fixture_api_version');
    const sent = [];

    api.stripe.webhookEndpoints.create = async (params) => {
      sent.push(params);
      return { id: 'we_new', ...params };
    };

    await api.createWebhookEndpoint(STRIPE_WEBHOOK_URL, STRIPE_EVENTS);

    assert.strictEqual(api.stripe.getApiField('version'), STRIPE_API_VERSION, 'every request the client makes names the stated version');
    assert.deepStrictEqual(sent.map((params) => params.api_version), [STRIPE_API_VERSION], 'so Stripe builds the endpoint\'s events in it');
  });

  for (const [name, version] of [['no version', null], ['another major', '2025-03-31.basil'], ['a version with no major', '2024-06-20']]) {
    test(`stripe-webhook: an endpoint at the brand's address with ${name} is replaced, the new one first, and a second run changes nothing`, async () => {
      const endpoints = [{ id: 'we_old', url: STRIPE_WEBHOOK_URL, api_version: version, status: 'enabled', enabled_events: [...STRIPE_EVENTS] }];
      const stripe = stripeWithEndpoints(endpoints);
      const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

      await runService(config, { stripe, confirmed: true });

      const order = stripe.mutations().map((call) => call.method);
      const created = stripe.callsTo('createWebhookEndpoint');

      assert.strictEqual(created.length, 1, 'a new endpoint is made, since Stripe cannot change the version of one');
      assert.deepStrictEqual(stripe.callsTo('deleteWebhookEndpoint').map((call) => call.args[0]), ['we_old'], 'the old one is deleted');
      assert.ok(order.indexOf('createWebhookEndpoint') < order.indexOf('deleteWebhookEndpoint'), 'after the new one exists, so no event goes undelivered between');

      const before = stripe.mutations().length;

      await runService(config, { stripe, confirmed: true });

      assert.strictEqual(stripe.mutations().length, before, 'the endpoint the first run made is kept');
    });
  }

  test('stripe-webhook: an endpoint in the same major as the stated version is kept', async () => {
    const sameMajor = `2026-01-28.${STRIPE_API_VERSION.split('.')[1]}`;
    const stripe = stripeWithEndpoints([{ id: 'we_1', url: STRIPE_WEBHOOK_URL, api_version: sameMajor, status: 'enabled', enabled_events: [...STRIPE_EVENTS] }]);

    await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.mutations(), [], 'Stripe\'s monthly versions inside a major break nothing');
  });

  test('stripe-webhook: a dry run on an endpoint in another version prints the plan and changes nothing', async (t) => {
    const stripe = stripeWithEndpoints([{ id: 'we_old', url: STRIPE_WEBHOOK_URL, api_version: null, status: 'enabled', enabled_events: [...STRIPE_EVENTS] }]);
    const lines = captureConsole(t);

    await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, options: { dryRun: true }, confirmed: true });

    assert.deepStrictEqual(stripe.mutations(), [], 'nothing is created or deleted');
    assert.ok(lines.some((line) => line.includes(STRIPE_API_VERSION.split('.')[1])), 'the plan names the version the endpoint would be made in');
    assert.ok(!lines.some((line) => line.includes(WEBHOOK_KEY)), 'and never the key in its address');
  });

  test('payment: a missing OMEGA_WEBHOOK_KEY is MINTED in place — the webhook is managed, never skipped', async () => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = { data: [] };
    responses.createWebhookEndpoint = { id: 'we_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const env = ownEnv(['OMEGA_WEBHOOK_KEY']);

    await runService(config, { stripe, confirmed: true, options: { env } });

    // OMEGA mints its own key, so the run never steps aside for it
    const minted = env.OMEGA_WEBHOOK_KEY;
    assert.match(minted, /^[A-Za-z0-9_-]{43}$/);
    // ...and the freshly minted key is what the webhook URL is built from
    assert.deepStrictEqual(stripe.callsTo('createWebhookEndpoint').map((c) => c.args.slice(0, 2)), [
      [`https://api.${DOMAIN}/omega/payments/webhook?provider=stripe&key=${minted}`, STRIPE_EVENTS],
    ]);
  });

  test('payment: a key another service minted is in the run\'s env and the brand .env, never in process.env, and this one uses it', async () => {
    const responses = stripeConverged();
    responses.listWebhookEndpoints = { data: [] };
    responses.createWebhookEndpoint = { id: 'we_new' };
    const stripe = fakeStripe(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const brandRoot = makeBrandRoot(writebackSource(config));
    const env = ownEnv(Object.keys(generatedEnvKeys()));
    const before = { ...process.env };

    await workspaceEnvKeys({ brandRoot, options: { env } });
    const minted = env.OMEGA_WEBHOOK_KEY;
    await runService(config, { stripe, confirmed: true, brandRoot, options: { env } });

    assert.match(minted, /^[A-Za-z0-9_-]{43}$/);
    assert.strictEqual(parseEnv(readFileSync(joinPath(brandRoot, '.env'), 'utf8')).OMEGA_WEBHOOK_KEY, minted);
    assert.deepStrictEqual(stripe.callsTo('createWebhookEndpoint').map((c) => c.args.slice(0, 2)), [
      [`https://api.${DOMAIN}/omega/payments/webhook?provider=stripe&key=${minted}`, STRIPE_EVENTS],
    ]);
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('payment webhooks: on a shared Firebase project each setup prints the one skip line and calls no provider API', async (t) => {
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }), firebase: { shared: true } });
    const lines = captureConsole(t);

    for (const [name, key, api] of [['stripe-webhook', 'stripeApi', fakeStripe()], ['paypal-webhook', 'paypalApi', fakePaypal()], ['chargebee-webhook', 'chargebeeApi', fakeChargebee()]]) {
      const ensure = require(`../../src/services/payment/ensure/${name}.js`);
      lines.splice(0);

      await ensure({ brandId: BRAND_ID, brandConfig: config, options: { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY }) }, [key]: api });

      assert.deepStrictEqual(api.calls, [], `${name} calls no provider API`);
      const skips = lines.map(stripVTControlCharacters).filter((line) => line.includes('Shared Firebase project'));
      assert.deepStrictEqual(skips.map((line) => line.trim()), ['⊘ Shared Firebase project: no brand API for webhooks'], `${name} prints the skip line once`);
    }
  });

  test('payment webhooks: each setup called with no OMEGA_WEBHOOK_KEY throws, naming the setup that should have minted it', async () => {
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const setups = [
      ['stripe-webhook', { stripeApi: fakeStripe(stripeConverged()) }],
      ['paypal-webhook', { paypalApi: fakePaypal(paypalConverged()) }],
      ['chargebee-webhook', { chargebeeApi: fakeChargebee(chargebeeConverged()) }],
    ];

    for (const [name, api] of setups) {
      const ensure = require(`../../src/services/payment/ensure/${name}.js`);
      await assert.rejects(ensure({ brandId: BRAND_ID, brandConfig: config, options: { env: ownEnv(['OMEGA_WEBHOOK_KEY']) }, ...api }), {
        message: 'OMEGA_WEBHOOK_KEY absent after the payment setup ran: its REQUIRES entry or its requestServiceInput call is missing',
      }, name);
    }
  });

  // ─── PayPal ──────────────────────────────────────────────────────────────────
  test('paypal-account: reports environment + app ID', async () => {
    const paypal = fakePaypal(paypalConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.paypalAccount, { authenticated: true, environment: 'live', appId: 'APP-1' });
  });

  test('paypal-account: auth failure → warned, then the webhook operation fails the service', async () => {
    const responses = paypalConverged();
    responses.getAccessToken = () => {
      throw new Error('PayPal auth failed on both live and sandbox — check paypal.clientId and PAYPAL_CLIENT_SECRET');
    };
    delete responses.listWebhooks; // auth is down — any webhook call explodes too
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const result = await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.output.paypalAccount.authenticated, false);
    assert.deepStrictEqual(paypal.mutations(), []);
  });

  test('paypal-products: missing everywhere → exact product + plan create payloads + config writeback', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = paypalConverged();
    responses.listProducts = []; // nothing to self-heal against
    responses.createProduct = { id: 'PROD-NEW' };
    responses.listPlansForProduct = [];
    responses.createPlan = ({ interval }) => ({ id: `P-NEW-${interval}` });
    const paypal = fakePaypal(responses);

    const config = brandConfig({ products });
    const brandRoot = makeBrandRoot(writebackSource(config));
    const result = await runService(config, { paypal, options: { provider: 'paypal' }, brandRoot });

    assert.deepStrictEqual(paypal.callsTo('createProduct').map((c) => c.args), [[{
      name: `${BRAND_NAME} - Plus`,
      description: BRAND_DESC,
      type: 'SERVICE',
      imageUrl: BRANDMARK,
      homeUrl: BRAND_URL,
    }]]);
    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args), [
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Monthly)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 14 }],
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Monthly, no trial)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 0 }],
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Annually)`, interval: 'annually', unitAmount: 10000, currency: 'USD', trialDays: 14 }],
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Annually, no trial)`, interval: 'annually', unitAmount: 10000, currency: 'USD', trialDays: 0 }],
    ]);
    assert.ok(readConfigSource(brandRoot).includes(`{ id: 'plus', paypal: { productId: "PROD-NEW" } }, // Plus`));
  });

  test('paypal-products: an unconfigured id self-heals by exact name match — no create', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = paypalConverged();
    responses.listProducts = [{ id: 'PROD-PLUS', name: `${BRAND_NAME} - Plus` }]; // summarized list entry
    const paypal = fakePaypal(responses);

    const config = brandConfig({ products });
    const brandRoot = makeBrandRoot(writebackSource(config));
    const result = await runService(config, { paypal, options: { provider: 'paypal' }, brandRoot });

    assert.strictEqual(paypal.callsTo('createProduct').length, 0);
    assert.strictEqual(paypal.callsTo('getProduct').length, 1); // list is summarized — full fetch before diffing
    assert.ok(readConfigSource(brandRoot).includes(`{ id: 'plus', paypal: { productId: "PROD-PLUS" } }, // Plus`));
  });

  test('paypal-products: plan drift → stale + duplicate deactivated, correct plan created', async () => {
    const responses = paypalConverged();
    responses.listPlansForProduct = (id) => (id === 'PROD-PLUS'
      ? [
        paypalPlan('P-M-STALE', 'MONTH', '9.00', 14),   // wrong amount → deactivate + recreate
        paypalPlan('P-M-NT', 'MONTH', '10.00', 0),      // converged skip-trial twin
        paypalPlan('P-Y', 'YEAR', '100.00', 14),        // converged trial twin
        paypalPlan('P-Y-DUP', 'YEAR', '100.00', 14),    // duplicate match → deactivate
        paypalPlan('P-Y-NT', 'YEAR', '100.00', 0),      // converged skip-trial twin
      ]
      : []);
    responses.deactivatePlan = null;
    responses.createPlan = { id: 'P-M-NEW' };
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('deactivatePlan').map((c) => c.args).sort(), [['P-M-STALE'], ['P-Y-DUP']]);
    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args), [
      [{ productId: 'PROD-PLUS', name: `${BRAND_NAME} - Plus (Monthly)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 14 }],
    ]);
  });

  test('paypal-products: a trial product mints BOTH twins per interval — trial and skip-trial', async () => {
    // A buyer who is not owed a trial has to land on a plan with no TRIAL cycle
    // to skip, so a trial product carries two active plans per paid interval
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000 } },
    ];
    const responses = paypalConverged();
    responses.listProducts = [];
    responses.createProduct = { id: 'PROD-NEW' };
    responses.listPlansForProduct = [];
    responses.createPlan = ({ trialDays }) => ({ id: trialDays > 0 ? 'P-NEW-TRIAL' : 'P-NEW-NT' });
    const paypal = fakePaypal(responses);

    const config = brandConfig({ products });
    await runService(config, { paypal, options: { provider: 'paypal' }, brandRoot: makeBrandRoot(writebackSource(config)) });

    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args), [
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Monthly)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 14 }],
      [{ productId: 'PROD-NEW', name: `${BRAND_NAME} - Plus (Monthly, no trial)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 0 }],
    ]);
    assert.deepStrictEqual(paypal.callsTo('deactivatePlan'), []);
  });

  test('paypal-products: converged twins rerun — nothing created, nothing deactivated', async () => {
    // Neither twin is a duplicate or a stale copy of the other, so a second walk
    // over an already-twinned product is read-only
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 }, paypal: { productId: 'PROD-PLUS' } },
    ];
    const paypal = fakePaypal(paypalConverged());
    const config = brandConfig({ products });

    const result = await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(paypal.mutations(), []);
  });

  test('paypal-products: a stale plan on a trial product is deactivated and BOTH twins created', async () => {
    // The pre-twin world's single plan, at a price config has since moved off:
    // it matches neither twin, so it goes and the pair is minted
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000 }, paypal: { productId: 'PROD-PLUS' } },
    ];
    const responses = paypalConverged();
    responses.listPlansForProduct = (id) => (id === 'PROD-PLUS' ? [paypalPlan('P-M-OLD', 'MONTH', '9.00', 14)] : []);
    responses.deactivatePlan = null;
    responses.createPlan = ({ trialDays }) => ({ id: trialDays > 0 ? 'P-NEW-TRIAL' : 'P-NEW-NT' });
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products });

    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('deactivatePlan').map((c) => c.args), [['P-M-OLD']]);
    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args), [
      [{ productId: 'PROD-PLUS', name: `${BRAND_NAME} - Plus (Monthly)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 14 }],
      [{ productId: 'PROD-PLUS', name: `${BRAND_NAME} - Plus (Monthly, no trial)`, interval: 'monthly', unitAmount: 1000, currency: 'USD', trialDays: 0 }],
    ]);
  });

  test('paypal-products: legacy product plans are deactivated', async () => {
    const ids = structuredClone(CONVERGED_IDS);
    ids.plus.paypal.legacyProductIds = ['PROD-OLD'];
    const responses = paypalConverged();
    const basePlans = responses.listPlansForProduct;
    responses.listPlansForProduct = (id) => (id === 'PROD-OLD'
      ? [paypalPlan('P-LEGACY', 'MONTH', '5.00', 0)]
      : basePlans(id));
    responses.deactivatePlan = null;
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids }) });

    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('deactivatePlan').map((c) => c.args), [['P-LEGACY']]);
  });

  // `hidden: true` is a PRESENTATION flag the web pricing composer
  // honors; the walk must keep reconciling the product, or the QA tier the
  // payments drives buy by id would have no provider objects to buy.
  test('payment: a hidden product is presentation-only — the walk still ensures its provider objects', async () => {
    const products = [
      { id: 'proof-press', name: 'Proof Press', type: 'subscription', hidden: true, unitAmount: { monthly: 500 } },
    ];

    const paypalResponses = paypalConverged();
    paypalResponses.listProducts = [];
    paypalResponses.createProduct = { id: 'PROD-QA' };
    paypalResponses.listPlansForProduct = [];
    paypalResponses.createPlan = { id: 'P-QA' };
    const paypal = fakePaypal(paypalResponses);
    const paypalConfig = brandConfig({ products });
    const paypalRoot = makeBrandRoot(writebackSource(paypalConfig));
    await runService(paypalConfig, { paypal, options: { provider: 'paypal' }, brandRoot: paypalRoot });

    assert.deepStrictEqual(paypal.callsTo('createProduct').map((c) => c.args), [[{
      name: `${BRAND_NAME} - Proof Press`,
      description: BRAND_DESC,
      type: 'SERVICE',
      imageUrl: BRANDMARK,
      homeUrl: BRAND_URL,
    }]]);
    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args), [
      [{ productId: 'PROD-QA', name: `${BRAND_NAME} - Proof Press (Monthly)`, interval: 'monthly', unitAmount: 500, currency: 'USD', trialDays: 0 }],
    ]);
    assert.ok(readConfigSource(paypalRoot).includes(`{ id: 'proof-press', paypal: { productId: "PROD-QA" } }, // Proof Press`));

    const stripeResponses = stripeConverged();
    stripeResponses.listAllProducts = [];
    stripeResponses.createProduct = { id: 'prod_qa' };
    stripeResponses.listPricesForProduct = [];
    stripeResponses.createRecurringPrice = { id: 'price_qa' };
    const stripe = fakeStripe(stripeResponses);
    const stripeConfig = brandConfig({ products });
    const stripeRoot = makeBrandRoot(writebackSource(stripeConfig));
    await runService(stripeConfig, {
      stripe, options: { provider: 'stripe' }, confirmed: true, brandRoot: stripeRoot,
    });

    assert.deepStrictEqual(stripe.callsTo('createProduct').map((c) => c.args), [[{
      name: `${BRAND_NAME} - Proof Press`,
      brandId: BRAND_ID,
      productId: 'proof-press',
      description: BRAND_DESC,
      images: [BRANDMARK],
      url: BRAND_URL,
    }]]);
    assert.deepStrictEqual(stripe.callsTo('createRecurringPrice').map((c) => c.args), [['prod_qa', 500, 'monthly', 'USD']]);
    assert.ok(readConfigSource(stripeRoot).includes(`{ id: 'proof-press', stripe: { productId: "prod_qa" } }, // Proof Press`));
  });

  test('paypal-products: sandbox mode closes with the sandbox-buyer reminder', async (t) => {
    const responses = paypalConverged();
    responses.getAccountInfo = { appId: 'APP-1', environment: 'sandbox', clientId: 'client-id-fixture' };
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const lines = captureConsole(t);
    const result = await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.strictEqual(result.status, 'success');
    const reminder = lines.find((line) => line.includes(BUYER_REMINDER));
    assert.ok(reminder, 'sandbox run printed no buyer reminder');
    assert.ok(reminder.includes('proof-press'), 'the reminder names the QA fixture product');
    const pointer = lines.find((line) => line.includes('https://developer.paypal.com/dashboard/accounts'));
    assert.ok(pointer, 'the reminder points at the Developer Dashboard sandbox accounts page');
    assert.ok(pointer.includes('@omega.js/manager/docs/backend/paypal-sandbox-qa.md'), 'the reminder points at the runbook');
    assert.deepStrictEqual(paypal.mutations(), []); // a reminder, never a mutation
  });

  test('paypal-products: live mode prints no buyer reminder', async (t) => {
    const paypal = fakePaypal(paypalConverged()); // environment: 'live'
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    const lines = captureConsole(t);
    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.ok(!lines.some((line) => line.includes(BUYER_REMINDER)));
  });

  test('paypal-products: unconfigured PayPal prints no buyer reminder', async (t) => {
    const stripe = fakeStripe(stripeConverged());
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }); // no paypal client injected

    const lines = captureConsole(t);
    await runService(config, { stripe, confirmed: true });

    assert.ok(lines.some((line) => line.includes('PayPal not configured')));
    assert.ok(!lines.some((line) => line.includes(BUYER_REMINDER)));
  });

  test('paypal-webhook: missing → created with exact URL + events', async () => {
    const responses = paypalConverged();
    responses.listWebhooks = { webhooks: [] };
    responses.createWebhook = { id: 'WH-NEW' };
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('createWebhook').map((c) => c.args), [
      [PAYPAL_WEBHOOK_URL, PAYPAL_EVENTS],
    ]);
  });

  test('paypal-webhook: event drift → single JSON Patch replacing event_types', async () => {
    const responses = paypalConverged();
    responses.listWebhooks = {
      webhooks: [{ id: 'WH-1', url: PAYPAL_WEBHOOK_URL, event_types: [{ name: 'BILLING.SUBSCRIPTION.CREATED' }] }],
    };
    responses.updateWebhook = { id: 'WH-1' };
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('updateWebhook').map((c) => c.args), [
      ['WH-1', [{ op: 'replace', path: '/event_types', value: PAYPAL_EVENTS.map((name) => ({ name })) }]],
    ]);
  });

  test('paypal-webhook: legacy twin on the brand host → deleted; the desired URL and other hosts untouched', async (t) => {
    const responses = paypalConverged();
    responses.listWebhooks = {
      webhooks: [
        { id: 'WH-1', url: PAYPAL_WEBHOOK_URL, event_types: PAYPAL_EVENTS.map((name) => ({ name })) },
        { id: 'WH-LEGACY', url: PAYPAL_LEGACY_WEBHOOK_URL, event_types: PAYPAL_EVENTS.map((name) => ({ name })) },
        { id: 'WH-FOREIGN', url: FOREIGN_WEBHOOK_URL, event_types: PAYPAL_EVENTS.map((name) => ({ name })) },
      ],
    };
    responses.deleteWebhook = null;
    const paypal = fakePaypal(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const lines = captureConsole(t);

    const result = await runService(config, { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('deleteWebhook').map((c) => c.args), [['WH-LEGACY']]);
    assert.deepStrictEqual(paypal.callsTo('updateWebhook'), []);
    assert.deepStrictEqual(paypal.callsTo('createWebhook'), []);
    assert.deepStrictEqual(ended(result, 'paypal-webhook'), ['made']);
    assert.ok(!lines.some((line) => line.includes(WEBHOOK_KEY)));
  });

  // ─── Chargebee ───────────────────────────────────────────────────────────────
  test('chargebee-products: empty site → exact family + item + price create chain', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 } },
    ];
    const responses = chargebeeConverged();
    responses.getItemFamily = () => {
      throw new Error('Chargebee API error (404 GET /item_families/fixture-brand): resource_not_found');
    };
    responses.getItem = () => {
      throw new Error('Chargebee API error (404 GET /items/fixture-brand-plus): resource_not_found');
    };
    responses.createItemFamily = { id: BRAND_ID };
    responses.createItem = { id: `${BRAND_ID}-plus` };
    responses.listItemPricesForItem = [];
    responses.createItemPrice = ({ id }) => ({ id });
    const chargebee = fakeChargebee(responses);

    await runService(brandConfig({ products }), { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('createItemFamily').map((c) => c.args), [[{
      id: BRAND_ID,
      name: BRAND_NAME,
      description: BRAND_DESC,
    }]]);
    assert.deepStrictEqual(chargebee.callsTo('createItem').map((c) => c.args), [[{
      id: `${BRAND_ID}-plus`,
      name: `${BRAND_NAME} - Plus`,
      externalName: 'Plus',
      type: 'plan',
      itemFamilyId: BRAND_ID,
      description: BRAND_DESC,
      redirectUrl: BRAND_URL,
      metadata: { brandId: BRAND_ID, productId: 'plus' },
    }]]);
    assert.deepStrictEqual(chargebee.callsTo('createItemPrice').map((c) => c.args), [
      [{
        id: `${BRAND_ID}-plus-monthly`, itemId: `${BRAND_ID}-plus`,
        name: `${BRAND_NAME} - Plus (Monthly)`, externalName: `${BRAND_NAME} - Plus (Monthly)`,
        pricingModel: 'flat_fee', price: 1000, currencyCode: 'USD',
        periodUnit: 'month', period: 1, trialPeriod: 14, trialPeriodUnit: 'day',
      }],
      [{
        id: `${BRAND_ID}-plus-annually`, itemId: `${BRAND_ID}-plus`,
        name: `${BRAND_NAME} - Plus (Annually)`, externalName: `${BRAND_NAME} - Plus (Annually)`,
        pricingModel: 'flat_fee', price: 10000, currencyCode: 'USD',
        periodUnit: 'year', period: 1, trialPeriod: 14, trialPeriodUnit: 'day',
      }],
    ]);
  });

  test('chargebee-products: price amount drift → updated in place (deterministic ID)', async () => {
    const responses = chargebeeConverged();
    responses.listItemPricesForItem = (id) => (id === `${BRAND_ID}-plus`
      ? [
        { id: `${BRAND_ID}-plus-monthly`, price: 900, currency_code: 'USD', status: 'active', trial_period: 14, external_name: `${BRAND_NAME} - Plus (Monthly)` },
        { id: `${BRAND_ID}-plus-annually`, price: 10000, currency_code: 'USD', status: 'active', trial_period: 14, external_name: `${BRAND_NAME} - Plus (Annually)` },
      ]
      : []);
    responses.updateItemPrice = (id) => ({ id });
    const chargebee = fakeChargebee(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('updateItemPrice').map((c) => c.args), [
      [`${BRAND_ID}-plus-monthly`, { price: 1000 }],
    ]);
  });

  test('chargebee-products: legacy plans reported read-only', async () => {
    const ids = structuredClone(CONVERGED_IDS);
    ids.plus.chargebee = { legacyPlanIds: ['old-plan'] };
    const responses = chargebeeConverged();
    responses.getPlan = { id: 'old-plan', status: 'active', price: 500, period_unit: 'month', period: 1, name: 'Old Plan' };
    const chargebee = fakeChargebee(responses);
    const config = brandConfig({ products: makeProducts({ ids }) });

    await runService(config, { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('getPlan').map((c) => c.args), [['old-plan']]);
    assert.deepStrictEqual(chargebee.mutations(), []);
  });

  test('chargebee-webhook: missing → created with &brand= URL, name, and 15 events', async () => {
    const responses = chargebeeConverged();
    responses.listWebhooks = [];
    responses.createWebhook = { id: 'cbwh_new' };
    const chargebee = fakeChargebee(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('createWebhook').map((c) => c.args), [[{
      url: CHARGEBEE_WEBHOOK_URL,
      name: `${BRAND_NAME} Backend`,
      eventTypes: CHARGEBEE_EVENTS,
    }]]);
  });

  test('chargebee-webhook: disabled endpoint → re-activated', async () => {
    const responses = chargebeeConverged();
    responses.listWebhooks = [{ id: 'cbwh_1', url: CHARGEBEE_WEBHOOK_URL, disabled: true }];
    responses.updateWebhook = { id: 'cbwh_1' };
    const chargebee = fakeChargebee(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });

    await runService(config, { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('updateWebhook').map((c) => c.args), [
      ['cbwh_1', { status: 'active' }],
    ]);
  });

  test('chargebee-webhook: legacy twin on the brand host → deleted; the desired URL and other hosts untouched', async (t) => {
    const responses = chargebeeConverged();
    responses.listWebhooks = [
      { id: 'cbwh_1', url: CHARGEBEE_WEBHOOK_URL, disabled: false },
      { id: 'cbwh_legacy', url: CHARGEBEE_LEGACY_WEBHOOK_URL, disabled: false },
      { id: 'cbwh_foreign', url: FOREIGN_WEBHOOK_URL, disabled: false },
    ];
    responses.deleteWebhook = { id: 'cbwh_legacy' };
    const chargebee = fakeChargebee(responses);
    const config = brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) });
    const lines = captureConsole(t);

    const result = await runService(config, { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.callsTo('deleteWebhook').map((c) => c.args), [['cbwh_legacy']]);
    assert.deepStrictEqual(chargebee.callsTo('updateWebhook'), []);
    assert.deepStrictEqual(chargebee.callsTo('createWebhook'), []);
    assert.deepStrictEqual(ended(result, 'chargebee-webhook'), ['made']);
    assert.ok(!lines.some((line) => line.includes(WEBHOOK_KEY)));
  });

  // ─── What a provider refuses ─────────────────────────────────────────────────
  for (const [step, drift] of Object.entries(REFUSED_STEPS)) {
    test(`${step}: a refused write fails the step with the provider's reason, and every other step still runs`, async () => {
      const apis = {
        stripe: fakeStripe({ ...stripeConverged(), ...drift.stripe }),
        paypal: fakePaypal({ ...paypalConverged(), ...drift.paypal }),
        chargebee: fakeChargebee({ ...chargebeeConverged(), ...drift.chargebee }),
      };

      const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { ...apis, confirmed: true });

      assertRefusedAlone(result, step, /permission/);
      for (const [provider, reads] of Object.entries(STEP_READS)) {
        for (const read of reads) assert.ok(apis[provider].callsTo(read).length > 0, `${provider} ${read}`);
      }
    });
  }

  for (const [provider, { api: build, priced, due, saved, reason }] of Object.entries(PLUS_REFUSED)) {
    test(`${provider}-products: one refused product of three gets no price, and the ones before and after it are made with theirs and their ids kept`, async () => {
      const api = build();
      const config = brandConfig({ products: THREE_PRODUCTS });
      const brandRoot = makeBrandRoot(writebackSource(config));

      const result = await runService(config, { [provider]: api, options: { provider }, confirmed: true, brandRoot });

      assert.deepStrictEqual(priced(api), due);
      assert.deepStrictEqual(JSON5.parse(readConfigSource(brandRoot)).payment.products.map((product) => product[provider]?.productId), saved);
      assertRefusedAlone(result, `${provider}-products`, reason);
    });
  }

  test('stripe-products: an old price that cannot go off sale gets no new one beside it, and the other interval and product are done', async () => {
    const stripe = fakeStripe({
      ...stripeConverged(),
      listPricesForProduct: (id) => (id === 'prod_plus' ? [{ id: 'price_m_old', active: true, recurring: { interval: 'month' }, unit_amount: 900, currency: 'usd' }] : []),
      archivePrice: refuse(new StripeInvalidRequestError({ statusCode: 400, message: 'This price cannot be archived because it is the default price of its product.' })),
      createRecurringPrice: { id: 'price_y_new' },
      createOneTimePrice: { id: 'price_o_new' },
    });

    const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.callsTo('archivePrice').map((c) => c.args), [['price_m_old']]);
    assert.deepStrictEqual(stripe.callsTo('createRecurringPrice').map((c) => c.args), [['prod_plus', 10000, 'annually', 'USD']]);
    assert.deepStrictEqual(stripe.callsTo('createOneTimePrice').map((c) => c.args[0]), ['prod_credits']);
    assertRefusedAlone(result, 'stripe-products', /default price of its product/);
    assert.deepStrictEqual(ended(result, 'stripe-products').filter((status) => status === 'failed'), ['failed'], 'the two calls are one change');
  });

  test('paypal-products: an old plan that cannot be turned off gets no new one beside it, and the other interval is done', async () => {
    const products = [{ id: 'plus', name: 'Plus', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 }, paypal: { productId: 'PROD-PLUS' } }];
    const paypal = fakePaypal({
      ...paypalConverged(),
      listPlansForProduct: [paypalPlan('P-M-OLD', 'MONTH', '9.00', 0)],
      deactivatePlan: refuse(paypalError(422, 'POST /v1/billing/plans/P-M-OLD/deactivate', {
        name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'PLAN_STATUS_INVALID', description: 'Invalid plan status for deactivate action; plan status should be active.' }],
      })),
      createPlan: { id: 'P-Y-NEW' },
    });

    const result = await runService(brandConfig({ products }), { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args[0].interval), ['annually']);
    assertRefusedAlone(result, 'paypal-products', /PLAN_STATUS_INVALID/);
  });

  test('paypal-products: a new plan refused for one product leaves the plans of another one\'s old product on', async () => {
    const products = [
      { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1000, annually: 10000 }, paypal: { productId: 'PROD-PLUS', legacyProductIds: ['PROD-OLD'] } },
      { id: 'team', name: 'Team', type: 'subscription', unitAmount: { monthly: 2000 }, paypal: { productId: 'PROD-TEAM' } },
    ];
    const converged = paypalConverged();
    const paypal = fakePaypal({
      ...converged,
      getProduct: (id) => ({ ...converged.getProduct(id), ...(id === 'PROD-TEAM' ? { name: `${BRAND_NAME} - Team` } : {}) }),
      listPlansForProduct: (id) => (id === 'PROD-OLD' ? [paypalPlan('P-LEGACY', 'MONTH', '5.00', 0)] : converged.listPlansForProduct(id)),
      createPlan: DENIED.paypal,
      deactivatePlan: null,
    });

    const result = await runService(brandConfig({ products }), { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.callsTo('createPlan').map((c) => c.args[0].productId), ['PROD-TEAM']);
    assert.deepStrictEqual(paypal.callsTo('deactivatePlan'), []);
    assertRefusedAlone(result, 'paypal-products', /permission/);
  });

  test('chargebee-products: with its family refused, no item and no price is asked for', async () => {
    const chargebee = fakeChargebee({
      ...chargebeeConverged(),
      getItemFamily: refuse(chargebeeError(404, 'GET /item_families', { message: 'item_family not found', api_error_code: 'resource_not_found' })),
      createItemFamily: DENIED.chargebee,
      getItem: missingItem,
      createItem: ({ id }) => ({ id }),
      listItemPricesForItem: [],
      createItemPrice: ({ id }) => ({ id }),
    });

    const result = await runService(brandConfig(), { chargebee, options: { provider: 'chargebee' } });

    assert.deepStrictEqual(chargebee.mutations().map(({ method }) => method), ['createItemFamily']);
    assertRefusedAlone(result, 'chargebee-products', /permission/);
  });

  test('stripe-webhook: a new endpoint Stripe refuses leaves the one in the old API version in place', async () => {
    const stripe = fakeStripe({
      ...stripeConverged(),
      listWebhookEndpoints: { data: [{ id: 'we_old', url: STRIPE_WEBHOOK_URL, api_version: null, status: 'enabled', enabled_events: STRIPE_EVENTS }] },
      createWebhookEndpoint: refuse(new StripeInvalidRequestError({ statusCode: 400, message: 'You have reached the maximum of 16 webhook endpoints.' })),
      deleteWebhookEndpoint: { id: 'we_old', deleted: true },
    });

    const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

    assert.strictEqual(stripe.callsTo('createWebhookEndpoint').length, 1);
    assert.deepStrictEqual(stripe.callsTo('deleteWebhookEndpoint'), []);
    assertRefusedAlone(result, 'stripe-webhook', /maximum of 16 webhook endpoints/);
  });

  for (const [provider, { url, hook, badAddress }] of Object.entries(WEBHOOKS)) {
    const step = `${provider}-webhook`;
    const old = hook('old', url.replace(WEBHOOK_KEY, 'an-older-key'));

    test(`${step}: a refusal that repeats the webhook's address is told without its key`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      const { result } = await runWebhooks(provider, [], { create: refuse(badAddress(url)) });

      assert.deepStrictEqual(operationsOf(result.failed), [step]);
      assert.ok(result.failed[0].reason.includes(redacted(url)), result.failed[0].reason);
      // The summary and the run file hold the result, and nothing beside it
      const told = [...lines, JSON.stringify(result)].join('\n');
      assert.ok(!told.includes(WEBHOOK_KEY), told);
    });

    test(`${step}: the one with an old key stays when the new one is refused`, async () => {
      const { result, wrote } = await runWebhooks(provider, [old], { create: DENIED[provider] });

      assert.deepStrictEqual(wrote, ['create']);
      assertRefusedAlone(result, step, /permission/);
    });

    test(`${step}: the one with an old key goes after the new one is made, and neither key is told`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      const { result, wrote } = await runWebhooks(provider, [old]);

      assert.deepStrictEqual(wrote, ['create', 'remove old']);
      assert.strictEqual(result.status, 'success');
      const told = [...lines, JSON.stringify(result)].join('\n');
      assert.deepStrictEqual([WEBHOOK_KEY, 'an-older-key'].filter((key) => told.includes(key)), []);
    });

    test(`${step}: a second one at the very same address goes, and one stays`, async () => {
      const { result, wrote } = await runWebhooks(provider, [hook('one', url), hook('two', url)]);

      assert.strictEqual(wrote.length, 1, wrote.join(', '));
      assert.match(wrote[0], /^remove (one|two)$/);
      assert.strictEqual(result.status, 'success');
    });

    test(`${step}: a second one at the very same address stays while the kept one cannot be made to work`, async () => {
      const { result, wrote } = await runWebhooks(provider, [hook('one', url, false), hook('two', url, false)], { mend: DENIED[provider] });

      assert.deepStrictEqual(wrote, ['mend']);
      assertRefusedAlone(result, step, /permission/);
    });
  }

  test('hidingKey: the key of an address is hidden inside it and apart from it, and the rest of the provider\'s words stay', async () => {
    const url = `https://api.${DOMAIN}/omega/payments/webhook?provider=stripe&key=abc+def/ghi=`;

    await assert.rejects(hidingKey(url, async () => { throw new Error(`${url} is not allowed: abc+def/ghi=`); }), {
      message: `https://api.${DOMAIN}/omega/payments/webhook?provider=stripe&key=*** is not allowed: ***`,
    });
    assert.deepStrictEqual(await hidingKey(url, async () => ({ id: 'we_1' })), { id: 'we_1' });
  });

  for (const provider of ['stripe', 'paypal']) {
    test(`${provider}-products: a product with no row in the brand's own file is named before anything is made, since its id could not be saved`, async () => {
      const api = PLUS_REFUSED[provider].api();
      const own = THREE_PRODUCTS.filter(({ id }) => id !== 'plus');
      const brandRoot = makeBrandRoot(writebackSource(brandConfig({ products: own })));

      const result = await runService(brandConfig({ products: THREE_PRODUCTS }), { [provider]: api, options: { provider }, confirmed: true, brandRoot });

      assert.deepStrictEqual(api.mutations(), []);
      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(operationsOf(result.failed), [`${provider}-products`]);
      assert.match(result.failed[0].reason, /\bplus\b/);
    });
  }

  test('payment: a product whose ids are in the config already needs no row in the brand\'s own file', async () => {
    const [stripe, paypal] = [fakeStripe(stripeConverged()), fakePaypal(paypalConverged())];
    const brandRoot = makeBrandRoot(`{ brand: { id: '${BRAND_ID}' } }\n`);

    const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, paypal, confirmed: true, brandRoot });

    assert.strictEqual(result.status, 'success');
  });

  test('stripe-products: with the old price off sale and the new one refused, a line says the product may not be on sale until a run makes it', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const stripe = fakeStripe({
      ...stripeConverged(),
      listPricesForProduct: (id) => stripeConverged().listPricesForProduct(id).map((price) => (price.id === 'price_m' ? { ...price, unit_amount: 900 } : price)),
      archivePrice: { id: 'price_m', active: false },
      createRecurringPrice: DENIED.stripe,
    });

    const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

    assert.deepStrictEqual(stripe.mutations().map(({ method }) => method), ['archivePrice', 'createRecurringPrice']);
    assertRefusedAlone(result, 'stripe-products', /permission/);
    assert.match(stripVTControlCharacters(lines.join('\n')), /may not be on sale until/);
  });

  test('paypal-products: with the old plan off and the new one refused, a line says the product may not be on sale until a run makes it', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const products = [{ id: 'plus', name: 'Plus', type: 'subscription', unitAmount: { monthly: 1000 }, paypal: { productId: 'PROD-PLUS' } }];
    const paypal = fakePaypal({
      ...paypalConverged(), listPlansForProduct: [paypalPlan('P-M-OLD', 'MONTH', '9.00', 0)], deactivatePlan: null, createPlan: DENIED.paypal,
    });

    const result = await runService(brandConfig({ products }), { paypal, options: { provider: 'paypal' } });

    assert.deepStrictEqual(paypal.mutations().map(({ method }) => method), ['deactivatePlan', 'createPlan']);
    assertRefusedAlone(result, 'paypal-products', /permission/);
    assert.match(stripVTControlCharacters(lines.join('\n')), /may not be on sale until/);
  });

  test('stripe-account: a profile Stripe will not let the key change waits for the owner, with Stripe\'s words, the Dashboard and the switch', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const stripe = stripeRefusingProfile(new StripePermissionError({ statusCode: 403, message: 'You cannot perform this action on your own account.' }));

    const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

    assert.strictEqual(result.status, 'warned', 'so the command ends with 0');
    assert.deepStrictEqual(operationsOf(result.warned), ['stripe-account']);
    assert.match(result.warned[0].reason, /You cannot perform this action on your own account/);
    const told = stripVTControlCharacters(lines.join('\n'));
    assert.match(told, /Dashboard/);
    assert.match(told, /updateAccountInfo/);
  });

  for (const [what, error, reason] of [
    ['no answer from Stripe', new StripeConnectionError({ message: 'An error occurred with our connection to Stripe. Request was retried 2 times.' }), /connection to Stripe/],
    ['a fault at Stripe', new StripeAPIError({ statusCode: 500, message: 'An unknown error occurred.' }), /unknown error/],
    ['too many requests', new StripeRateLimitError({ statusCode: 429, message: 'Request rate limit exceeded.' }), /rate limit/],
  ]) {
    test(`stripe-account: ${what} is a failure, and the later steps run`, async () => {
      const stripe = stripeRefusingProfile(error);

      const result = await runService(brandConfig({ products: makeProducts({ ids: CONVERGED_IDS }) }), { stripe, confirmed: true });

      assertRefusedAlone(result, 'stripe-account', reason);
      assert.ok(stripe.callsTo('getProduct').length > 0, 'the last Stripe step ran');
    });
  }

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('payment: a dry run on a fully drifted account makes zero mutations on all three providers, and each change is one "would" line and one planned entry', async (t) => {
    // Everything is missing or wrong everywhere: account drifted, no products,
    // no webhooks, no item family. A dry run may only read.
    const stripe = fakeStripe({
      getAccount: { id: 'acct_1', business_profile: { name: 'Wrong', url: 'https://wrong.test', support_email: 'x@wrong.test', support_url: 'https://wrong.test' } },
      listAllProducts: [],
      listWebhookEndpoints: { data: [] },
    });
    const paypal = fakePaypal({
      getAccessToken: 'token',
      getAccountInfo: { appId: 'APP-1', environment: 'live', clientId: 'client-id-fixture' },
      listProducts: [],
      listWebhooks: { webhooks: [] },
    });
    const chargebee = fakeChargebee({
      makeRequest: { list: [] },
      getItemFamily: () => {
        throw new Error('Chargebee API error (404 GET /item_families/fixture-brand): resource_not_found');
      },
      getItem: (id) => {
        throw new Error(`Chargebee API error (404 GET /items/${id}): resource_not_found`);
      },
      listWebhooks: [],
    });
    // No per-provider product IDs configured — full-create territory
    const config = brandConfig();
    const brandRoot = makeBrandRoot(writebackSource(config));
    const lines = captureConsole(t);

    const result = await runService(config, { stripe, paypal, chargebee, options: { dryRun: true }, brandRoot });

    assert.strictEqual(result.status, 'warned'); // radar + disputes guidance still warns
    assert.deepStrictEqual(stripe.mutations(), []);
    assert.deepStrictEqual(paypal.mutations(), []);
    assert.deepStrictEqual(chargebee.mutations(), []);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    assert.deepStrictEqual([...new Set(operationsOf(result.changes))], [
      'paypal-webhook', 'paypal-products', 'stripe-account', 'stripe-webhook', 'stripe-products', 'chargebee-webhook', 'chargebee-products',
    ]);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.ok(![...lines, JSON.stringify(result)].join('\n').includes(WEBHOOK_KEY), 'an address is planned without its key');
    // Dry-run lands no product ID in omega.json5 either
    assert.ok(!readConfigSource(brandRoot).includes('productId'));
  });

  test('provider-setup: stripe flow lands the publishable key in config and the secret in .env + the run\'s env', async (t) => {
    // The Enter-gated open runs through devkit's one opener
    const opener = require('@omega.js/devkit/open');
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const brandRoot = makeBrandRoot(PROVIDER_FLOW_CONFIG);
    const context = providerFlowContext(brandRoot);
    const tty = openTtyPrompt();

    try {
      const run = providerSetupFlow(context, 'stripe');
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Stripe publishable key', 'pk_test_fixture123\r');
      // The secret half rides the shared setup contract: the gate above
      // already ran, so it goes straight to the Enter-gated open + guided paste
      await tty.answer('Press Enter to open the Stripe secret key page', '\r');
      await tty.answer('Paste STRIPE_SECRET_KEY:', 'sk_test_fixture456\r');
      const landed = await run;

      assert.strictEqual(landed, true);
      // ONE open, and only after Enter: never auto-opened
      assert.deepStrictEqual(opened, ['https://dashboard.stripe.com/apikeys']);
      // Public half → omega.json5 (comment preserved), in-memory patched
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes('publishableKey: "pk_test_fixture123"'));
      assert.ok(written.includes('// publishableKey lands here'));
      assert.strictEqual(context.brandConfig.payment.providers.stripe.publishableKey, 'pk_test_fixture123');
      // Secret half → brand .env + the run's env
      assert.ok(readFileSync(joinPath(brandRoot, '.env'), 'utf8').includes('STRIPE_SECRET_KEY="sk_test_fixture456"'));
      assert.strictEqual(context.options.env.STRIPE_SECRET_KEY, 'sk_test_fixture456');
    } finally {
      tty.close();
    }
  });

  test('provider-setup: Disable writes payment.providers.stripe: false and lands nothing', async () => {
    const brandRoot = makeBrandRoot(PROVIDER_FLOW_CONFIG);
    const context = providerFlowContext(brandRoot);
    const tty = openTtyPrompt();

    try {
      const run = providerSetupFlow(context, 'stripe');
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const landed = await run;

      assert.strictEqual(landed, false);
      assert.strictEqual(context.brandConfig.payment.providers.stripe, false);
      assert.ok(readConfigSource(brandRoot).includes('stripe: false, // publishableKey lands here'));
    } finally {
      tty.close();
    }
  });

  test('provider-setup: the coinbase flow asks for the API key ALONE: there is no public half', async (t) => {
    // Every sibling lands a public value in omega.json5 beside its secret
    // (publishableKey, clientId, site). Coinbase Commerce has none: the API key is
    // the entire credential, which is exactly why its config switch is `enabled`.
    const opener = require('@omega.js/devkit/open');
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const brandRoot = makeBrandRoot(COINBASE_FLOW_CONFIG);
    const context = coinbaseFlowContext(brandRoot);
    const tty = openTtyPrompt();

    try {
      const run = providerSetupFlow(context, 'coinbase');
      await tty.answer('Set up now?', '\r'); // Yes
      // No public-field prompt at all: straight to the shared secret ask
      await tty.answer('Press Enter to open the Coinbase Commerce', '\r');
      await tty.answer('Paste COINBASE_COMMERCE_API_KEY:', 'cb_fixture_key_789\r');
      const landed = await run;

      assert.strictEqual(landed, true);
      assert.strictEqual(opened.length, 1, 'ONE Enter-gated open, the page that mints the key');
      assert.match(opened[0], /commerce\.coinbase\.com/);
      // The secret lands in the brand .env and this run's env
      assert.ok(readFileSync(joinPath(brandRoot, '.env'), 'utf8').includes('COINBASE_COMMERCE_API_KEY="cb_fixture_key_789"'));
      assert.strictEqual(context.options.env.COINBASE_COMMERCE_API_KEY, 'cb_fixture_key_789');
      // And NOTHING was written to omega.json5: there is no public half to land
      assert.strictEqual(readConfigSource(brandRoot), COINBASE_FLOW_CONFIG);
    } finally {
      tty.close();
    }
  });

  test('provider-setup: coinbase Disable writes payment.providers.coinbase.enabled: false', async () => {
    // The sibling providers disable at `payment.providers.<name>` because their
    // switch IS the block. Coinbase's switch is `enabled`, so Disable has to land
    // THERE — the one shape the schema declares and the checkout reads.
    const brandRoot = makeBrandRoot(COINBASE_FLOW_CONFIG);
    const context = coinbaseFlowContext(brandRoot);
    const tty = openTtyPrompt();

    try {
      const run = providerSetupFlow(context, 'coinbase');
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const landed = await run;

      assert.strictEqual(landed, false);
      assert.strictEqual(context.brandConfig.payment.providers.coinbase.enabled, false);
      assert.ok(readConfigSource(brandRoot).includes('enabled: false'), 'the switch is off in omega.json5');
      // Disable steps aside BEFORE the secret ask, so no brand .env is even created
      assert.strictEqual(existsSync(joinPath(brandRoot, '.env')), false, 'and no key was asked for');
    } finally {
      tty.close();
    }
  });

  test('payment: a brand with crypto OFF is never asked for a Coinbase key', async () => {
    // `enabled` is the whole switch, so an absent or false one means the brand has
    // no use for the key — asking would be a prompt for a credential nothing reads.
    const { serviceInputs } = require('../../src/config.js');
    const { missingEnvKeys } = require('@omega.js/config');
    const input = serviceInputs('payment').find((entry) => entry.name === 'COINBASE_COMMERCE_API_KEY');

    assert.ok(input, 'the key is one of the payment service\'s inputs, or the setup contract cannot ask for it');
    assert.strictEqual(input.gates, false, 'an optional input: a missing crypto key never gates the payment service');
    assert.strictEqual(input.disablePath, 'payment.providers.coinbase.enabled', 'Disable lands on the switch the schema declares');

    const asked = (providers) => missingEnvKeys({ payment: { providers }, targets: { backend: { type: 'backend' } } }, {}, { verb: 'manage' })
      .some((row) => row.key === 'COINBASE_COMMERCE_API_KEY' && row.service === 'payment');
    for (const providers of [{}, { coinbase: {} }, { coinbase: { enabled: false } }, { coinbase: false }]) assert.strictEqual(asked(providers), false, `not asked when crypto is off: ${JSON.stringify(providers)}`);

    assert.strictEqual(asked({ coinbase: { enabled: true } }), true, 'asked when it is on');
  });

  test('provider-setup: non-interactive returns false without touching anything', async () => {
    const brandRoot = makeBrandRoot(PROVIDER_FLOW_CONFIG);
    const context = providerFlowContext(brandRoot);

    const landed = await providerSetupFlow(context, 'stripe');

    assert.strictEqual(landed, false);
    assert.strictEqual(readConfigSource(brandRoot), PROVIDER_FLOW_CONFIG);
  });

  test('absoluteBrandImage: relative brand.images join brand.url; full URLs pass through; unresolvable → null', () => {
    const { absoluteBrandImage } = require('../../src/lib/brand.js');

    const relative = { brand: { url: 'https://playground.omegajs.dev/', images: { brandmark: '/assets/images/brand/brandmark.png' } } };
    assert.strictEqual(absoluteBrandImage(relative, 'brandmark'), 'https://playground.omegajs.dev/assets/images/brand/brandmark.png', 'relative path joins brand.url (trailing slash collapsed)');

    const absolute = { brand: { url: 'https://x.dev', images: { brandmark: 'https://cdn.example.com/mark.png' } } };
    assert.strictEqual(absoluteBrandImage(absolute, 'brandmark'), 'https://cdn.example.com/mark.png', 'full URL passes through');

    assert.strictEqual(absoluteBrandImage({ brand: { url: 'https://x.dev', images: {} } }, 'brandmark'), null, 'missing image → null');
    assert.strictEqual(absoluteBrandImage({ brand: { images: { brandmark: '/mark.png' } } }, 'brandmark'), null, 'relative path without brand.url is unresolvable → null');
  });
});
