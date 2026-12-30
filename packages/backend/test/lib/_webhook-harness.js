/**
 * Shared harness for the payments suites: the real payments-webhooks trigger on a real
 * instance (_own-omega.js), run in this process over a Firestore and Auth of the run's own
 * on the emulator (_own-firestore.js), so a case starts from an exact prior state and the
 * deployed trigger never answers the same event first. Beside it, the one home of the
 * provider stand-ins (Stripe, PayPal, Chargebee, Coinbase) and of the documents the
 * payments suites seed.
 * `_`-prefixed: a helper, never a suite.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const Stripe = require('../../dist/omega/libraries/payment/providers/stripe.js');
const PayPal = require('../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../dist/omega/libraries/payment/providers/coinbase.js');
const TestLib = require('../../dist/omega/libraries/payment/providers/test.js');
const stripeWebhook = require('../../dist/omega/routes/payments/webhook/providers/stripe.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { ownFirestore } = require('./_own-firestore.js');
const { ownOmega, ownContext } = require('./_own-omega.js');
const { failWrites } = require('./_firestore-faults.js');

// The brand config the transformers read products out of
const CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription' },
      { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 499 }, stripe: { productId: '_test_premium' }, chargebee: { itemId: 'premium' } },
    ],
  },
};

/**
 * A Stripe-shaped active subscription: the test provider's payload shape
 *
 * @param {object} options - uid, orderId, resourceId
 * @returns {object}
 */
function subscriptionPayload({ uid, orderId, resourceId }) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: resourceId,
    object: 'subscription',
    status: 'active',
    metadata: { uid: uid, orderId: orderId },
    cancel_at_period_end: false,
    start_date: nowUNIX,
    items: TestLib.subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 86400, unitAmount: 499, currency: 'usd' }),
  };
}

// The fields the stated API version took off each object: Stripe refuses to expand them
const GONE = {
  charge: ['invoice', 'subscription'],
  invoice: ['payment_intent', 'charge', 'subscription'],
};

/**
 * Stripe's own error shapes, as the SDK throws them: `missing` (resource_missing),
 * `invalid`, or any other kind a StripeConnectionError
 */
function stripeError(kind, message) {
  const error = new Error(message);

  if (kind === 'missing') {
    Object.assign(error, { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 });
  } else if (kind === 'invalid') {
    Object.assign(error, { type: 'StripeInvalidRequestError', statusCode: 400 });
  } else {
    error.type = 'StripeConnectionError';
  }

  return error;
}

// What Stripe says of an id a key of the other mode asks about, by the mode of that key: the
// error is `missing`, and the subscription is there
const OTHER_MODE = {
  test: "No such subscription: 'sub_1'; a similar object exists in live mode, but a test mode key was used to make this request.",
  live: "No such subscription: 'sub_1'; a similar object exists in test mode, but a live mode key was used to make this request.",
};

/**
 * A Stripe account of the case's own, answering in the shape of the stated API version:
 * a charge's `refunds` and an invoice's `payments` come back only when expanded, and an
 * expand of a field that version took away (GONE) is refused, as Stripe refuses it.
 *
 * @param {object} options - `subscriptions`, `invoices` (each with the `payments` it was paid by),
 *   `charges` (each with its `refunds`), `paymentIntents`, `customers`, and `unreachable`: the
 *   calls that never reach Stripe (`invoicePayments.list`), or `['*']`
 * @returns {object} The SDK stand-in, with `calls` ({ method, args } each) and `called(method)`
 */
function stripeAccount({ subscriptions = [], invoices = [], charges = [], paymentIntents = [], customers = [], unreachable = [] } = {}) {
  const records = new Map();
  const hidden = new Map();
  const calls = [];

  for (const { refunds, ...charge } of charges) {
    records.set(charge.id, { object: 'charge', ...charge });
    hidden.set(charge.id, { refunds: list(refunds || []) });
  }

  for (const { payments, ...invoice } of invoices) {
    records.set(invoice.id, { object: 'invoice', ...invoice });
    hidden.set(invoice.id, {
      payments: list((payments || []).map((payment, i) => ({ id: `inpay_${invoice.id}_${i}`, object: 'invoice_payment', invoice: invoice.id, ...payment }))),
    });
  }

  for (const subscription of subscriptions) records.set(subscription.id, { object: 'subscription', ...subscription });
  for (const intent of paymentIntents) records.set(intent.id, { object: 'payment_intent', ...intent });
  for (const customer of customers) records.set(customer.id, { object: 'customer', ...customer });

  function list(data) {
    return { object: 'list', data: data, has_more: false };
  }

  // A copy of the record as Stripe answers it, with each expand path applied
  function answer(record, expand = []) {
    const copy = structuredClone(record);

    for (const path of expand) expandPath(copy, path.split('.'));

    return copy;
  }

  function expandPath(target, [field, ...rest]) {
    if (target.object === 'list' && field === 'data') {
      for (const item of target.data) expandPath(item, rest);
      return;
    }

    const extra = hidden.get(target.id)?.[field];

    if (GONE[target.object]?.includes(field)) {
      throw stripeError('invalid', `This property cannot be expanded (${field}).`);
    }

    if (extra) {
      target[field] = structuredClone(extra);
    } else if (typeof target[field] === 'string' && records.has(target[field])) {
      target[field] = answer(records.get(target[field]));
    }

    if (rest.length && target[field] && typeof target[field] === 'object') expandPath(target[field], rest);
  }

  function find(id, object) {
    const record = records.get(id);

    if (!record || record.object !== object) throw stripeError('missing', `No such ${object}: '${id}'`);

    return record;
  }

  function invoicePaymentsOf(params = {}) {
    const wanted = params.payment?.payment_intent;

    return [...hidden.entries()]
      .flatMap(([id, extra]) => (records.get(id).object === 'invoice' ? extra.payments.data : []))
      .filter((payment) => !params.invoice || payment.invoice === params.invoice)
      .filter((payment) => !params.status || payment.status === params.status)
      .filter((payment) => !wanted || payment.payment.payment_intent === wanted);
  }

  const handlers = {
    'charges.retrieve': (id, params) => answer(find(id, 'charge'), params?.expand),
    'charges.list': (params) => answer(list([...records.values()].filter((r) => r.object === 'charge' && (!params?.payment_intent || r.payment_intent === params.payment_intent))), params?.expand),
    'charges.search': (params) => answer(list([...records.values()].filter((r) => r.object === 'charge')), params?.expand),
    'invoices.retrieve': (id, params) => answer(find(id, 'invoice'), params?.expand),
    'invoices.list': (params) => answer(list([...records.values()].filter((r) => r.object === 'invoice' && (!params?.subscription || r.parent?.subscription_details?.subscription === params.subscription))), params?.expand),
    'invoicePayments.list': (params) => answer(list(invoicePaymentsOf(params)), params?.expand),
    'paymentIntents.retrieve': (id, params) => answer(find(id, 'payment_intent'), params?.expand),
    'customers.retrieve': (id, params) => answer(find(id, 'customer'), params?.expand),
    'subscriptions.retrieve': (id, params) => answer(find(id, 'subscription'), params?.expand),
    'subscriptions.cancel': (id) => ({ ...answer(find(id, 'subscription')), status: 'canceled' }),
    'subscriptions.update': (id, params) => ({ ...answer(find(id, 'subscription')), ...params }),
    // A refund is in the currency of the charge it gives back
    'refunds.create': (params) => ({
      id: `re_${calls.length}`,
      object: 'refund',
      status: 'succeeded',
      currency: [...records.values()].find((r) => r.object === 'charge' && (params.charge ? r.id === params.charge : r.payment_intent === params.payment_intent))?.currency,
      ...params,
    }),
  };

  const sdk = {};

  for (const [method, handle] of Object.entries(handlers)) {
    const [resource, verb] = method.split('.');

    sdk[resource] = sdk[resource] || {};
    sdk[resource][verb] = async (...args) => {
      calls.push({ method, args });

      if (unreachable.includes('*') || unreachable.includes(method)) {
        throw stripeError('unreachable', 'An error occurred with our connection to Stripe.');
      }

      return handle(...args);
    };
  }

  return Object.assign(sdk, { calls, called: (method) => calls.filter((call) => call.method === method) });
}

// The Chargebee site a stand-in answers for, so no case needs the brand's credentials
const CHARGEBEE_TEST_SITE = { apiKey: '_test', site: '_test', baseUrl: 'https://_test.chargebee.com/api/v2' };

// Each client's own 404: PayPal's names its status in the message only
const MISSES = {
  paypal: { name: 'PayPal API' },
  chargebee: { name: 'Chargebee API', statusCode: 404 },
  coinbase: { name: 'Coinbase Commerce API', statusCode: 404 },
};

/**
 * Run fn with each of `swaps` (name to stand-in) put on the provider library `lib`, its
 * own put back after: the library is one module every suite in the process shares
 */
async function withSwapped(lib, swaps, fn) {
  const real = Object.fromEntries(Object.keys(swaps).map((name) => [name, lib[name]]));

  Object.assign(lib, swaps);

  try {
    return await fn();
  } finally {
    Object.assign(lib, real);
  }
}

/**
 * Run fn with the Stripe library's client replaced by `sdk` (a stripeAccount(), or a
 * stand-in of the few calls a case makes), its own client put back after
 */
function withStripe(sdk, fn) {
  return withSwapped(Stripe, { init: () => sdk }, fn);
}

/** Run fn with the PayPal library's HTTP call replaced by `request`, its own put back after */
function withPayPalRequest(request, fn) {
  return withSwapped(PayPal, { request }, fn);
}

/**
 * Run fn with the Chargebee library's HTTP call replaced by `request` and its credentials
 * by the test site, its own put back after
 */
function withChargebeeRequest(request, fn) {
  return withSwapped(Chargebee, { request, init: () => ({ ...CHARGEBEE_TEST_SITE }) }, fn);
}

/** Run fn with the Coinbase library's HTTP call replaced by `request`, its own put back after */
function withCoinbaseRequest(request, fn) {
  return withSwapped(Coinbase, { request }, fn);
}

/**
 * A provider stand-in that records each call in `calls` as `{ endpoint, options }` and
 * answers by exact endpoint from `responses` (a body, copied, or a function called); any
 * other endpoint throws the 404 that `provider`'s client throws (MISSES)
 */
function requestReturning(responses, calls, { provider = 'paypal' } = {}) {
  const miss = MISSES[provider];

  if (!miss) {
    throw new Error(`requestReturning: no 404 is known for provider "${provider}"`);
  }

  return async (endpoint, options) => {
    calls.push({ endpoint, options });

    const response = responses[endpoint];

    if (!response) {
      const error = new Error(`${miss.name} 404: no stand-in response for ${endpoint}`);

      if (miss.statusCode) error.statusCode = miss.statusCode;

      throw error;
    }

    return typeof response === 'function' ? response() : structuredClone(response);
  };
}

/** The first page of PayPal's plan list for catalog product `productId`, as the client asks for it */
function paypalPlanList(productId) {
  return `/v1/billing/plans?product_id=${productId}&page_size=20&page=1&total_required=true`;
}

/**
 * The subscription a paying subscriber holds as last written: Premium, active, begun with no trial
 *
 * @param {object} options - `resourceId`, `orderId`, `provider` (default: stripe)
 * @returns {object}
 */
function paidSubscription({ resourceId, orderId, provider = 'stripe' }) {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    trial: { claimed: false },
    payment: { provider: provider, resourceId: resourceId, orderId: orderId, frequency: 'monthly', unitAmount: 499, currency: 'USD' },
  };
}

/**
 * The subscriber's documents: the user holding `subscription`, and the order it was bought by
 *
 * @param {object} options - `uid`, `orderId`, `resourceId`, `provider` (default: stripe),
 *   `subscription` as last written (default: paidSubscription())
 * @returns {object} The documents by path, for a `seed`
 */
function subscriberDocs({ uid, orderId, resourceId, provider = 'stripe', subscription = paidSubscription({ resourceId, orderId, provider }) }) {
  return {
    [`users/${uid}`]: { auth: { uid: uid }, subscription: subscription },
    [`payments-orders/${orderId}`]: { id: orderId, type: 'subscription', owner: uid, provider: provider, resourceId: resourceId, unified: subscription },
  };
}

/**
 * A user the trial-lapse sweep selects: still active on Premium, its trial ended at
 * `expiredUNIX`, no cancellation pending
 *
 * @param {string} provider - The provider the subscription is with
 * @param {string} resourceId - The provider's id for it
 * @param {number} expiredUNIX - The second the trial ended
 * @returns {object} The user document
 */
function trialCandidate(provider, resourceId, expiredUNIX) {
  return {
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: stamp(expiredUNIX),
      trial: { claimed: true, expires: stamp(expiredUNIX) },
      cancellation: { pending: false, date: stamp(0) },
      payment: { provider: provider, orderId: null, resourceId: resourceId, frequency: 'monthly', unitAmount: 499, currency: 'USD' },
    },
  };
}

/**
 * Run the real trigger over a pending webhook doc, and read back every document it left
 * @param {object} options - The event's `uid`, `orderId`, `resourceId`, `eventId`, `eventType`, `resourceType`, `category`, `refundId` and
 *   `chargeId`, its `provider` (default: the test one), the `seed` documents by path, `authUids` (default: the subscriber), the instance's `env` and `config` (default: CONFIG)
 * @param {string|function|null} [options.failPath] - The path whose write fails, or a `(path, data) => boolean`
 * @param {object|null} [options.payload] - The resource the envelope carries (default: an active subscription)
 * @param {object|null} [options.raw] - The whole envelope, for a provider that nests its resource outside `data.object`
 * @param {boolean} [options.reporting] - false = no DSN, so `omega.sentry` is null
 * @param {number|null} [options.receivedUNIX] - The second the event ARRIVED, the staleness clock compared against the order
 * @param {boolean} [options.previouslyCompleted] - Whether this doc already completed once (a redelivery, or the retry sweep)
 * @returns {Promise<{ store: Map, logs: string[], calls: object[], captures: object[] }>} `calls` is every line with its level, `captures` each `message` Sentry was sent, an error's beside the `error`
 */
async function runTrigger({ uid, orderId, resourceId, eventId, eventType = 'customer.subscription.updated', resourceType = 'subscription', category = 'subscription', payload = null, raw = null, refundId = null, chargeId = null, seed = {}, failPath = null, authUids = null, reporting = true, provider = 'test', receivedUNIX = null, previouslyCompleted = false, config = CONFIG, env } = {}) {
  const resource = payload || subscriptionPayload({ uid, orderId, resourceId });
  const envelope = raw || { id: eventId, type: eventType, data: { object: resource } };
  const webhookDoc = {
    id: eventId,
    provider: provider,
    status: 'pending',
    raw: envelope,
    owner: uid,
    event: { type: eventType, category: category, resourceType: resourceType, resourceId: resourceId, refundId: refundId, chargeId: chargeId },
    metadata: { created: { timestampUNIX: receivedUNIX || Math.floor(Date.now() / 1000) } },
  };

  const own = await ownFirestore({
    docs: { [`payments-webhooks/${eventId}`]: webhookDoc, ...seed },
    authUids: authUids || [uid],
  });

  if (failPath) {
    failWrites(own.admin, typeof failPath === 'function' ? failPath : (path) => path === failPath);
  }

  const omega = ownOmega({ config, admin: own.admin, env });
  const { ctx, calls, logs } = ownContext(omega);

  // Sentry is a cloud, so its one handle on the instance is recorded rather than
  // run. An instance with no DSN has none, which `reporting: false` leaves as booted.
  const captures = [];

  if (reporting) {
    omega.sentry = {
      captureMessage: (message, context) => captures.push({ message, ...context }),
      captureException: (error) => captures.push({ message: error.message, error }),
    };
  }

  // `before` is what the trigger reads to decide a doc is being REPROCESSED: a
  // redelivery, or the retry sweep putting a failed doc back to pending. Same doc
  // by default (no prior completion), the completed shape when a suite asks.
  const before = previouslyCompleted ? { ...webhookDoc, status: 'completed' } : webhookDoc;

  await onWrite({
    ctx,
    change: { before: { data: () => before }, after: { data: () => webhookDoc } },
    context: { params: { eventId: eventId } },
  });

  return { store: await own.all(), logs, calls, captures };
}

/**
 * A Stripe refund of the suite's own ids: the refunded charge, the subscriber's Stripe
 * account and documents, a one-time purchase's order, and the delivery of an envelope
 *
 * @param {object} ids - `uid`, `orderId`, `subscriptionId`, `invoiceId`, `chargeId`, `intentId`,
 *   `checkoutId`, `refundId`, `eventId`
 * @returns {object} `{ refundedCharge, subscriptionAccount, subscriberDocs, oneTimeOrder, deliver }`
 */
function stripeRefund(ids) {
  /** The refunded charge as Stripe holds it, 4.99 back for `reason`: its metadata is the PaymentIntent's, empty on a subscription's charge */
  function refundedCharge(metadata, reason = 'requested_by_customer') {
    return {
      id: ids.chargeId,
      amount: 499,
      amount_refunded: 499,
      currency: 'usd',
      payment_intent: ids.intentId,
      metadata: metadata,
      refunds: [{ id: ids.refundId, amount: 499, currency: 'usd', reason: reason }],
    };
  }

  /**
   * A subscriber's account: the subscription, and its invoice paid by `charge`'s PaymentIntent
   * @param {object} [options] - `billingReason` of the invoice, `charge` Stripe holds, the rest stripeAccount()'s
   */
  function subscriptionAccount({ billingReason = 'subscription_cycle', charge = refundedCharge({}), ...options } = {}) {
    const nowUNIX = Math.floor(Date.now() / 1000);

    return stripeAccount({
      subscriptions: [{
        id: ids.subscriptionId,
        status: 'active',
        metadata: { uid: ids.uid, orderId: ids.orderId },
        cancel_at_period_end: false,
        start_date: nowUNIX - 40 * 86400,
        latest_invoice: ids.invoiceId,
        items: TestLib.subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX - 86400, periodEnd: nowUNIX + 29 * 86400, unitAmount: 499, currency: 'usd' }),
      }],
      invoices: [{
        id: ids.invoiceId,
        status: 'paid',
        billing_reason: billingReason,
        amount_paid: 499,
        parent: { type: 'subscription_details', subscription_details: { subscription: ids.subscriptionId, metadata: { uid: ids.uid, orderId: ids.orderId } } },
        payments: [{ status: 'paid', amount_paid: 499, payment: { type: 'payment_intent', payment_intent: ids.intentId } }],
      }],
      charges: [charge],
      ...options,
    });
  }

  /** The order a one-time purchase already wrote */
  function oneTimeOrder() {
    return {
      [`payments-orders/${ids.orderId}`]: {
        id: ids.orderId,
        type: 'one-time',
        owner: ids.uid,
        productId: 'premium',
        provider: 'stripe',
        resourceId: ids.checkoutId,
        unified: { product: { id: 'premium', name: 'Premium' }, status: 'completed', payment: { provider: 'stripe', orderId: ids.orderId, resourceId: ids.checkoutId, unitAmount: 499, currency: 'USD' } },
      },
    };
  }

  /**
   * Deliver `envelope` the way the webhook route stores it, Stripe answering from `stripe`
   * @param {object} options - `stripe`, `envelope`, `seed`, `owner` (default: the uid the route parses), `failPath`
   */
  function deliver({ stripe, envelope, seed, owner = null, failPath = null }) {
    const parsed = stripeWebhook.parseWebhook({ body: envelope });

    return withStripe(stripe, () => runTrigger({
      uid: owner || parsed.uid,
      orderId: ids.orderId,
      resourceId: parsed.resourceId,
      eventId: ids.eventId,
      eventType: parsed.eventType,
      resourceType: parsed.resourceType,
      category: parsed.category,
      refundId: parsed.refundId || null,
      chargeId: parsed.chargeId || null,
      provider: 'stripe',
      raw: envelope,
      seed: seed,
      authUids: [ids.uid],
      failPath: failPath,
    }));
  }

  return {
    refundedCharge,
    subscriptionAccount,
    subscriberDocs: () => subscriberDocs({ uid: ids.uid, orderId: ids.orderId, resourceId: ids.subscriptionId }),
    oneTimeOrder,
    deliver,
  };
}

module.exports = {
  CONFIG,
  subscriptionPayload,
  stripeAccount,
  stripeError,
  OTHER_MODE,
  withStripe,
  withPayPalRequest,
  withChargebeeRequest,
  withCoinbaseRequest,
  requestReturning,
  paypalPlanList,
  stamp,
  paidSubscription,
  subscriberDocs,
  trialCandidate,
  runTrigger,
  stripeRefund,
};
