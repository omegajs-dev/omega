/**
 * Shared harness for the webhook-pipeline suites: the real payments-webhooks
 * trigger on a real instance (_own-omega.js), run in this process over a Firestore
 * and Auth of the run's own on the emulator (_own-firestore.js), so a case starts from
 * an exact prior state with no persona or payment history behind it, and the deployed
 * trigger never answers the same event first. `_`-prefixed: a helper, never a suite.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const Stripe = require('../../dist/omega/libraries/payment/providers/stripe.js');
const TestLib = require('../../dist/omega/libraries/payment/providers/test.js');
const { ownFirestore } = require('./_own-firestore.js');
const { ownOmega, ownContext } = require('./_own-omega.js');
const { failWrites } = require('./_firestore-faults.js');

// The brand config the transformers read products out of
const CONFIG = {
  payment: {
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription' },
      { id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 4.99 }, stripe: { productId: '_test_premium' } },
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
    items: TestLib.subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 86400 }),
  };
}

// The fields the stated API version took off each object: Stripe refuses to expand them
const GONE = {
  charge: ['invoice', 'subscription'],
  invoice: ['payment_intent', 'charge', 'subscription'],
};

/** Stripe's own error shapes, as the SDK throws them */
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
    'refunds.create': (params) => ({ id: `re_${calls.length}`, object: 'refund', status: 'succeeded', ...params }),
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

/**
 * Run fn with the Stripe library's client replaced by `sdk` (a stripeAccount(), or a
 * stand-in of the few calls a case makes), its own client put back after
 */
async function withStripe(sdk, fn) {
  const realInit = Stripe.init;

  Stripe.init = () => sdk;

  try {
    return await fn();
  } finally {
    Stripe.init = realInit;
  }
}

/**
 * Run the real trigger over a pending webhook doc, and read back every document it left
 * @param {object} options - The event's `uid`, `orderId`, `resourceId`, `eventId`, `eventType`, `resourceType`, `category`,
 *   `refundId` and `chargeId`, its `provider` (default: the test one), the `seed` documents by path, `authUids` (default: the subscriber)
 * @param {string|function|null} [options.failPath] - The path whose write fails, or a `(path, data) => boolean`
 * @param {object|null} [options.payload] - The resource the envelope carries (default: an active subscription)
 * @param {object|null} [options.raw] - The whole envelope, for a provider that nests its resource outside `data.object`
 * @param {boolean} [options.reporting] - false = no DSN, so `omega.sentry` is null
 * @param {number|null} [options.receivedUNIX] - The second the event ARRIVED, the staleness clock compared against the order
 * @param {boolean} [options.previouslyCompleted] - Whether this doc already completed once (a redelivery, or the retry sweep)
 * @returns {Promise<{ store: Map, logs: string[], calls: object[], captures: object[] }>} `calls` is every line with its level
 */
async function runTrigger({ uid, orderId, resourceId, eventId, eventType = 'customer.subscription.updated', resourceType = 'subscription', category = 'subscription', payload = null, raw = null, refundId = null, chargeId = null, seed = {}, failPath = null, authUids = null, reporting = true, provider = 'test', receivedUNIX = null, previouslyCompleted = false } = {}) {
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

  const omega = ownOmega({ config: CONFIG, admin: own.admin });
  const { ctx, calls, logs } = ownContext(omega);

  // Sentry is a cloud, so its one handle on the instance is recorded rather than
  // run. An instance with no DSN has none, which `reporting: false` leaves as booted.
  const captures = [];

  if (reporting) {
    omega.sentry = { captureMessage: (message, context) => captures.push({ message, ...context }) };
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

module.exports = { CONFIG, subscriptionPayload, stripeAccount, withStripe, runTrigger };
