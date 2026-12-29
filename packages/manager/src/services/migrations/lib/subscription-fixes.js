/**
 * Subscription fixes: what the old backend kept about a person's plan, as today's
 * `subscription` holds it. The `users` migration runs them ahead of its defaults,
 * whose empty values would read as answers.
 *
 * Where an old and a new name stand side by side the new one wins, unless it is
 * empty, and nothing that is worth something is dropped without a notice. The order
 * is load-bearing: `plan` first, and the limits once the product is settled.
 */
const { OVERRIDES_KEY, isCountedFeature, resolveFeature, resolveProduct } = require('@omega.js/account/features');
const { stamp } = require('@omega.js/account/stamp');
const { FREE_PLAN } = require('@omega.js/account/subscription');
const { upperFirst } = require('@omega.js/client/modules/text-case.js');
const { getAtPath, paymentProvider } = require('@omega.js/config');
const { deepMerge, isPlainObject } = require('@omega.js/config/merge');

const { FieldValue } = require('./migration-runner.js');
const { createProviderRenameFix } = require('./provider-rename.js');

// The old backend counted a plan by its end date alone, and for one more day after it
const GRACE_SECONDS = 24 * 60 * 60;

// What the old backend wrote about a subscription and no code reads
const UNREAD_FIELDS = [
  'subscription.payment.active', 'subscription.payment.method', 'subscription.payment.ignoreUntil', 'subscription.trial.date',
];

/**
 * The id of the plan a subscription names. An old one, `plan` too, holds it straight under
 * itself, and the free plan as `product` beside it is only what the defaults wrote.
 */
function planIdOf({ product, id }) {
  return [product?.id, id].find((name) => name && name !== FREE_PLAN.id) || FREE_PLAN.id;
}

/** The payment service a payment names. Some old records hold it as the `method`, where others say `card` or the like. */
function serviceOf(payment) {
  return payment?.provider || payment?.processor || paymentProvider(payment?.method)?.id || null;
}

/**
 * Whether a subscription shows no payment at all: the free plan, and no payment
 * service, no order and no id at a service.
 *
 * @param {object} [subscription] - An account's `subscription`, or its old `plan`
 * @returns {boolean}
 */
function neverPaid(subscription) {
  const { payment } = subscription ?? {};

  return planIdOf(subscription ?? {}) === FREE_PLAN.id
    && !serviceOf(payment) && !payment?.orderId && !payment?.resourceId;
}

/** When an old `plan` ends, in UNIX seconds, 0 for one that names no end. */
function endOf({ expires }) {
  return Date.parse(expires?.timestamp) / 1000 || expires?.timestampUNIX || 0;
}

/** Whether a monthly limit gives more than another: -1 is unlimited. */
function isHigher(limit, other) {
  return other >= 0 && (limit < 0 || limit > other);
}

/** A stored map of limits without the empty ones, which say nothing. */
function limitsOf(limits) {
  return Object.fromEntries(Object.entries(isPlainObject(limits) ? limits : {}).filter(([, limit]) => limit !== null && limit !== ''));
}

/** The number a stored limit is, NaN for one that is a word or no value of the kind. */
function amountOf(limit) {
  return ['number', 'string'].includes(typeof limit) ? Number(limit) : NaN;
}

/**
 * Create the fixes of an account's subscription, in the order they run.
 *
 * @param {object} config
 * @param {object} [config.catalog] - The config's `features`
 * @param {object[]} [config.products] - Its `payment.products`
 * @returns {Function[]} Fix functions for runMigration: (data, doc) => updates or null
 */
function createSubscriptionFixes({ catalog = {}, products }) {
  // What a plan gives of one feature: one the config does not sell gives what the free one does
  const planLimit = (planId, name) => resolveFeature(name, { catalog, product: resolveProduct(planId, { products }) }).planLimit;

  return [
    // 1: `plan` is the whole subscription of an account with no other, and of one whose
    // `subscription` is what the defaults write. Beside any payment it only goes, but for
    // its limits, and for its trial: somebody who had one had one.
    (data, doc) => {
      const { plan, subscription } = data;
      if (plan === undefined) {
        return null;
      }

      const uid = data.auth?.uid || doc.id;
      const updates = { plan: FieldValue.delete() };
      if (!isPlainObject(plan)) {
        return {
          ...updates,
          __notices__: plan ? [`plan of ${uid}: ${JSON.stringify(plan)} is no plan omega can read, so it goes. Set it by hand if they should have one`] : [],
        };
      }

      const current = isPlainObject(subscription) ? subscription : null;
      if (current && (!neverPaid(current) || neverPaid(plan))) {
        // A limit that only repeats what the old plan gave is no extra one
        const older = Object.entries(limitsOf(plan.limits)).filter(([name, limit]) => !isCountedFeature(catalog[name])
          || Number.isNaN(amountOf(limit))
          || isHigher(amountOf(limit), planLimit(plan.id, name)));

        return {
          ...updates,
          ...(older.length ? { 'subscription.limits': { ...Object.fromEntries(older), ...limitsOf(current.limits) } } : {}),
          ...(plan.trial?.activated ? { 'subscription.trial.activated': true } : {}),
        };
      }

      // Only an active one is over with its date: a suspended one was stored without any
      const isActive = !plan.status || plan.status === 'active';
      const now = Date.now() / 1000;
      const end = endOf(plan);
      const isOver = isActive && end <= now - GRACE_SECONDS;
      const isCutShort = !isActive && end > now && planIdOf(plan) !== FREE_PLAN.id;
      const date = isCutShort ? stamp(Math.floor(end)).timestamp.slice(0, 10) : null;

      return {
        ...updates,
        subscription: deepMerge(
          { trial: current?.trial },
          plan,
          current?.limits ? { limits: limitsOf(current.limits) } : null,
          isOver ? { status: 'cancelled' } : null,
        ),
        __notices__: isCutShort
          ? [`plan of ${uid}: ${plan.status} with days left until ${date}, and it ends now. Set it by hand if they should keep it`]
          : [],
      };
    },

    // 2: The flat id and name → product
    (data, doc) => {
      const { id, name, product } = data.subscription ?? {};
      if (id === undefined && name === undefined) {
        return null;
      }

      const planId = planIdOf(data.subscription);
      const isTaken = Boolean(id) && planId !== product?.id;
      // Two plans, of which one goes. A free one beside the product was never worth anything
      const isLost = Boolean(product?.id && id) && id !== FREE_PLAN.id && id !== product.id;

      return {
        ...(isTaken ? { 'subscription.product': { id: `${planId}`, name: name || upperFirst(`${planId}`) } } : {}),
        ...(id === undefined ? {} : { 'subscription.id': FieldValue.delete() }),
        ...(name === undefined ? {} : { 'subscription.name': FieldValue.delete() }),
        __notices__: isLost
          ? [`plan of ${data.auth?.uid || doc.id}: the product says "${product.id}" and the older id "${id}", so it is "${planId}" and "${isTaken ? product.id : id}" goes. Set it by hand if that is wrong`]
          : [],
      };
    },

    // 3: trial.activated → trial.claimed, true when either says so
    (data) => {
      const { activated, claimed } = data.subscription?.trial ?? {};
      if (activated === undefined) {
        return null;
      }

      return {
        'subscription.trial.claimed': Boolean(activated || claimed),
        'subscription.trial.activated': FieldValue.delete(),
      };
    },

    // 4: payment.processor → payment.provider, else a service that stands in payment.method
    createProviderRenameFix('subscription.payment.processor', 'subscription.payment.provider'),
    (data) => {
      const payment = data.subscription?.payment;
      const service = serviceOf(payment);

      return service && service !== payment.provider ? { 'subscription.payment.provider': service } : null;
    },

    // 5: A free account that never paid was stored as a cancelled one that began to pay on
    // the day it was made, and so would count as somebody who paid and left
    (data) => {
      const { subscription } = data;
      if (!isPlainObject(subscription) || !neverPaid(subscription)) {
        return null;
      }

      const updates = {
        ...((subscription.status ?? 'active') === 'active' ? {} : { 'subscription.status': 'active' }),
        ...(subscription.payment?.startDate?.timestampUNIX ? { 'subscription.payment.startDate': stamp(0) } : {}),
      };

      return Object.keys(updates).length > 0 ? updates : null;
    },

    // 6: subscription.limits → usage.overrides, the ones above what the named plan gives:
    // an extra limit wins over the plan, so a copy of it would hold after an upgrade too
    (data, doc) => {
      const { limits, product } = data.subscription ?? {};
      if (limits === undefined) {
        return null;
      }

      const given = data.usage?.[OVERRIDES_KEY] ?? {};
      const extra = {};
      const notices = [];

      for (const [name, stored] of Object.entries(limitsOf(limits))) {
        const amount = amountOf(stored);
        const which = `limit ${name} of ${data.auth?.uid || doc.id}`;

        if (!isCountedFeature(catalog[name])) {
          if (amount !== 0) {
            notices.push(`${which}: ${stored} is dropped, the config counts no feature of that name`);
          }
        } else if (typeof given[name] === 'number') {
          continue;
        } else if (Number.isNaN(amount)) {
          notices.push(`${which}: ${JSON.stringify(stored)} is no number, so it is dropped. Set usage.${OVERRIDES_KEY}.${name} by hand, -1 for no limit`);
        } else if (isHigher(amount, planLimit(product?.id, name))) {
          extra[name] = amount;
        }
      }

      return {
        ...(Object.keys(extra).length > 0 ? { [`usage.${OVERRIDES_KEY}`]: { ...given, ...extra } } : {}),
        'subscription.limits': FieldValue.delete(),
        __notices__: notices,
      };
    },

    // 7: The fields nobody reads
    (data) => {
      const held = UNREAD_FIELDS.filter((path) => getAtPath(data, path) !== undefined);

      return held.length > 0 ? Object.fromEntries(held.map((path) => [path, FieldValue.delete()])) : null;
    },
  ];
}

module.exports = { createSubscriptionFixes };
