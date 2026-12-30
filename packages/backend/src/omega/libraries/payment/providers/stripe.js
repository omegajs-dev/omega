const { stamp } = require('@omega.js/client/modules/stamp.js');
const { STRIPE_API_VERSION, intervalFor, cadenceFor } = require('@omega.js/config');
const { moneyText } = require('@omega.js/config/amounts');
const { couponIdOf } = require('../discount-codes.js');
const fetchFailure = require('../fetch-failure.js');
const { brandCurrency } = require('../money.js');
const assertRefundLinkage = require('../refund-linkage.js');
const { toProduct, productById, unresolvedProduct, resolveCharge, resolveSubscriptionCharge } = require('../products.js');
const { envReader, instanceEnv } = require('../../env.js');
const assertLicensedPayments = require('../license.js');
const namingResource = require('../naming-resource.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

// The Stripe SDK instance of each env object, built on its first init()
const stripeInstances = new WeakMap();

/**
 * Stripe shared library
 * Provides SDK initialization, resource fetching, and unified transformations
 */
const Stripe = {
  // The id of a Stripe reference that may come back expanded
  idOf,

  /**
   * Initialize or return the Stripe SDK instance
   * @param {object} [options]
   * @param {object} [options.env] - The env object the key is read from (default `process.env`)
   * @returns {object} Stripe SDK instance
   */
  init({ env = process.env } = {}) {
    // A keyless deploy runs no live payments: asked before the SDK, and
    // before the cached instance below can hand one back
    assertLicensedPayments('Stripe', { env });

    if (!stripeInstances.has(env)) {
      const secretKey = envReader({ env }).get('STRIPE_SECRET_KEY');

      if (!secretKey) {
        throw new Error('STRIPE_SECRET_KEY environment variable is required');
      }

      // The Stripe SDK is heavy, so it loads on the first live Stripe call alone
      stripeInstances.set(env, new (require('stripe'))(secretKey, { apiVersion: STRIPE_API_VERSION }));
    }

    return stripeInstances.get(env);
  },

  /**
   * Fetch the latest resource from Stripe's API
   * Stripe's answer is the only trusted source — a lookup that fails throws the
   * classified failure ([../fetch-failure.js](../fetch-failure.js)) instead of
   * degrading to the webhook payload
   *
   * @param {string} resourceType - 'subscription' | 'invoice' | 'session' | 'charge'
   * @param {string} resourceId - Stripe resource ID
   * @param {object} context - Additional context ({ admin, ctx }: the ctx's instance names the env)
   * @returns {object} Full Stripe resource object
   */
  async fetchResource(resourceType, resourceId, context) {
    const stripe = this.init({ env: instanceEnv(context?.ctx?.omega) });

    try {
      if (resourceType === 'subscription') {
        return await stripe.subscriptions.retrieve(resourceId);
      }

      if (resourceType === 'invoice') {
        return await stripe.invoices.retrieve(resourceId);
      }

      if (resourceType === 'session') {
        return await stripe.checkout.sessions.retrieve(resourceId);
      }

      if (resourceType === 'charge') {
        // The refund of a one-time purchase carries the charge and nothing else, so
        // expand the intent: when the charge itself has no metadata, the intent is
        // the only place uid/orderId/productId live. Its refunds come only when asked.
        const charge = await stripe.charges.retrieve(resourceId, { expand: ['payment_intent', 'refunds'] });
        const intentMetadata = charge.payment_intent?.metadata;

        if (intentMetadata) {
          return { ...charge, metadata: { ...intentMetadata, ...charge.metadata } };
        }

        return charge;
      }

      throw new Error(`Unknown resource type: ${resourceType}`);
    } catch (e) {
      throw fetchFailure(e, { provider: 'stripe', fn: 'fetchResource', resourceType, resourceId });
    }
  },

  /**
   * Extract the resource a Stripe webhook envelope carries
   * Identifiers only — the payload never drives state ([../fetch-failure.js](../fetch-failure.js))
   *
   * @param {object} raw - Raw Stripe webhook payload
   * @returns {object|null}
   */
  extractResource(raw) {
    return raw?.data?.object || null;
  },

  /**
   * Extract the internal orderId from a Stripe resource
   *
   * @param {object} resource - Raw Stripe resource (subscription, session, invoice)
   * @returns {string|null}
   */
  getOrderId(resource) {
    return resource.metadata?.orderId || null;
  },

  /**
   * Extract the UID any one Stripe record holds. An invoice carries Stripe's copy of its
   * subscription's metadata, which answers before the invoice's own.
   *
   * @param {object|null} resource - Raw Stripe resource (subscription, session, invoice, charge, payment intent, customer)
   * @returns {string|null}
   */
  getUid(resource) {
    return resource?.parent?.subscription_details?.metadata?.uid
      || resource?.metadata?.uid
      || null;
  },

  /**
   * The subscription an invoice was billed for, or null for an invoice of no subscription
   * @returns {string|null}
   */
  subscriptionOfInvoice(invoice) {
    return idOf(invoice?.parent?.subscription_details?.subscription);
  },

  /**
   * The invoice a charge paid, or null for a one-time purchase. A charge names no invoice
   * in the stated API version, so its invoice payment is asked by its payment intent.
   * @returns {Promise<object|null>}
   */
  async invoiceOfCharge(charge, { ctx } = {}) {
    const paymentIntent = idOf(charge?.payment_intent);

    if (!paymentIntent) {
      return null;
    }

    const stripe = this.init({ env: instanceEnv(ctx?.omega) });

    try {
      const payments = await stripe.invoicePayments.list({
        payment: { type: 'payment_intent', payment_intent: paymentIntent },
        limit: 1,
      });
      const invoiceId = idOf(payments.data[0]?.invoice);

      return invoiceId ? await stripe.invoices.retrieve(invoiceId) : null;
    } catch (e) {
      throw fetchFailure(e, { provider: 'stripe', fn: 'invoiceOfCharge', resourceType: 'payment_intent', resourceId: paymentIntent });
    }
  },

  /**
   * Whose payment a charge is: the uid on the first of its records that holds one, the
   * customer and the invoice as the caller read them. The subscription is read only when
   * none before it does, and one that cannot be read names nobody: it never throws.
   * @returns {Promise<string|null>}
   */
  async ownerOfCharge(charge, { customer, invoice, ctx }) {
    const uid = this.getUid(customer)
      || this.getUid(charge)
      || this.getUid(charge.payment_intent)
      || this.getUid(invoice);
    const subscriptionId = this.subscriptionOfInvoice(invoice);

    if (uid || !subscriptionId) {
      return uid;
    }

    try {
      return this.getUid(await this.fetchResource('subscription', subscriptionId, { ctx }));
    } catch (e) {
      ctx.error(`Failed to retrieve subscription ${subscriptionId}: ${redactTextForLog(e.message)}`);
      return null;
    }
  },

  /**
   * Place a webhook by Stripe's record, so the endpoint's version never matters: a refunded
   * charge, or a subscription invoice whose `parent` names no subscription, moves onto it.
   * A refunded charge is read on every pass, a retry's already-placed one too, by the id
   * its envelope names. Every record read comes back as `records`, so no later step of
   * the run reads it again.
   * @returns {Promise<object>} `{ ...event, records }`: category, resourceType, resourceId and chargeId settled
   */
  async placeEvent(event, { raw, ctx }) {
    if (event.type === 'charge.refunded') {
      const chargeId = refundedChargeId(raw, { fn: 'placeEvent', eventType: event.type });
      const charge = await this.fetchResource('charge', chargeId, { ctx });
      const invoice = await this.invoiceOfCharge(charge, { ctx });

      return { ...placeOnSubscription(event, invoice), records: { charge, invoice } };
    }

    const billingReason = this.extractResource(raw)?.billing_reason || '';

    if (event.resourceType === 'invoice' && billingReason.startsWith('subscription')) {
      const invoice = await this.fetchResource('invoice', event.resourceId, { ctx });

      return { ...placeOnSubscription(event, invoice), records: { invoice } };
    }

    return { ...event, records: {} };
  },

  /**
   * Whether a charge (its invoice id) was the subscription's first: the invoice Stripe
   * billed when the subscription was created. The invoice placement read is used when it
   * is that charge; otherwise it is read. Throws when Stripe cannot answer.
   * @returns {Promise<boolean>}
   */
  async isFirstCharge(subscription, chargeId, { records, ctx } = {}) {
    const invoice = records?.invoice?.id === chargeId
      ? records.invoice
      : await this.init({ env: instanceEnv(ctx?.omega) }).invoices.retrieve(chargeId);

    return invoice.billing_reason === 'subscription_create';
  },

  /**
   * What a Stripe refund actually moved, from Stripe's own record of the charge
   *
   * The envelope gives the charge id only, never an amount: a forged payload could
   * name any total. The one-time path's resource IS the charge; a subscription refund
   * takes the charge placeEvent() read, and a uid it carries must be this owner's
   * ([../refund-linkage.js](../refund-linkage.js)).
   *
   * @param {object} resource - The resource already fetched from Stripe (the record the charge must link back to)
   * @param {object} [options] - { raw, refundId, eventType, resourceType, records, ctx }: `records.charge` is the charge placement read
   * @returns {Promise<{ unitAmount: number|null, currency: string|null, reason: string|null }>}
   */
  async getRefundDetails(resource, options = {}) {
    // The charge the one-time path already fetched IS the answer, and it was fetched
    // by the event's own resourceId: self-consistent, nothing to link
    if (resource?.object === 'charge') {
      return this.toRefundDetails(resource);
    }

    // Only placeEvent() turns a charge.refunded into a subscription refund, and it reads
    // the charge to do so: a subscription refund with no charge in hand is a broken invariant
    const charge = options.records?.charge;

    if (!charge) {
      throw new Error(`stripe getRefundDetails(): subscription ${resource?.id} has no refunded charge in hand. A Stripe subscription refund is only ever placed by placeEvent(), which reads the charge`);
    }

    const chargeUid = this.getUid(charge);

    // The charge is a SECOND record, keyed by an id the payload chose. Placement decides the
    // subscription: placeEvent put this event on the one the charge's own invoice names. A
    // uid the charge carries must still be this owner's
    if (chargeUid) {
      assertRefundLinkage({ provider: 'stripe', refundType: 'charge', refundId: charge.id, field: 'metadata.uid', found: chargeUid, expected: this.getUid(resource), resourceType: resource?.object || 'resource', resourceId: resource?.id || null, ctx: options.ctx });
    }

    return this.toRefundDetails(charge);
  },

  /**
   * Read the refund off a charge Stripe answered with
   *
   * The transform half of getRefundDetails(), split out because the test provider
   * is its own API: it holds the charge already and must never reach for Stripe's.
   *
   * @param {object} charge - A Stripe charge object
   * @returns {{ unitAmount: number|null, currency: string|null, reason: string|null }}
   */
  toRefundDetails(charge) {
    const latestRefund = charge?.refunds?.data?.[0];

    return {
      unitAmount: charge?.amount_refunded || null,
      currency: charge?.currency?.toUpperCase() || null,
      reason: latestRefund?.reason || null,
    };
  },

  /**
   * How a raw Stripe subscription stands: the two fields of the unified shape that need no
   * product of the config
   * @returns {{ status: string, cancellation: { pending: boolean, date: object } }}
   */
  toStanding(rawSubscription) {
    return { status: resolveStatus(rawSubscription), cancellation: resolveCancellation(rawSubscription) };
  },

  /**
   * The term a raw Stripe subscription is in, by which a cancel ends it now or on its last day
   * @returns {{ trial: object, expires: object }} As the unified shape has them
   */
  toTerm(rawSubscription) {
    return { trial: resolveTrial(rawSubscription), expires: resolveExpires(rawSubscription) };
  },

  /**
   * Transform a raw Stripe subscription object into the unified subscription shape
   * This produces the exact same object stored in users/{uid}.subscription
   *
   * @param {object} rawSubscription - Raw Stripe subscription object
   * @param {object} options
   * @param {object} options.config - @omega.js/backend config (must contain products array)
   * @param {string} options.eventName - Name of the webhook event (e.g., 'customer.subscription.updated')
   * @param {string} options.eventId - ID of the webhook event (e.g., 'evt_xxx')
   * @param {object} [options.ctx] - The run's Context, for the line on a price that names no amount
   * @returns {object} Unified subscription object
   */
  toUnifiedSubscription(rawSubscription, options) {
    options = options || {};
    const config = options.config || {};

    // Resolve status and cancellation
    const { status, cancellation } = Stripe.toStanding(rawSubscription);

    // Resolve trial
    const trial = resolveTrial(rawSubscription);

    // Resolve frequency
    const frequency = resolveFrequency(rawSubscription);

    // Resolve product from price
    const product = resolveProduct(rawSubscription, config);

    // Resolve expiration
    const expires = resolveExpires(rawSubscription);

    // Resolve start date
    const startDate = resolveStartDate(rawSubscription);

    // Resolve what is charged from the subscription's own price
    const charge = resolveSubscriptionCharge(chargedOn(rawSubscription), { provider: 'stripe', resourceId: rawSubscription.id, productId: product.id, frequency, config, ctx: options.ctx });

    return {
      product: product,
      status: status,
      expires: expires,
      trial: trial,
      cancellation: cancellation,
      payment: {
        provider: 'stripe',
        orderId: rawSubscription.metadata?.orderId || null,
        resourceId: rawSubscription.id || null,
        frequency: frequency,
        ...charge,
        startDate: startDate,
        updatedBy: {
          event: {
            name: options.eventName || null,
            id: options.eventId || null,
          },
          date: stamp(),
        },
      },
    };
  },

  /**
   * Find an existing Stripe customer by uid metadata, or create one
   *
   * @param {string} uid - User's UID
   * @param {string|null} email - User's email (used when creating a new customer)
   * @param {object} ctx - Assistant instance for logging
   * @returns {object} Stripe customer object
   */
  async resolveCustomer(uid, email, ctx) {
    const stripe = this.init({ env: instanceEnv(ctx.omega) });

    // Search for existing customer with this uid
    const search = await stripe.customers.search({
      query: `metadata['uid']:'${uid}'`,
      limit: 1,
    });

    if (search.data.length > 0) {
      const existing = search.data[0];
      ctx.log(`Found existing Stripe customer: ${existing.id}`);
      return existing;
    }

    // Create new customer
    // Use an idempotency key scoped to the uid so concurrent creates (e.g. user
    // double-clicks checkout) return the same customer instead of duplicates.
    // Stripe caches the response under this key for 24 hours.
    const params = {
      metadata: { uid },
    };

    if (email) {
      params.email = email;
    }

    const customer = await stripe.customers.create(params, {
      idempotencyKey: `backend-customer-create-${uid}`,
    });
    ctx.log(`Created new Stripe customer: ${customer.id}`);
    return customer;
  },

  /**
   * Resolve the Stripe price ID by fetching active prices from the Stripe product
   * and matching by interval, amount and currency.
   * @param {object} product - Product object from config (must have .unitAmount and .stripe.productId)
   * @param {string} productType - 'subscription' or 'one-time'
   * @param {string} frequency - 'monthly', 'annually', etc. (subscriptions), ignored for one-time
   * @param {object} options
   * @param {string} options.currency - What the price is in, in capital letters
   * @param {object} [options.env] - The env object init() reads the key from (default `process.env`)
   * @returns {Promise<string>} Stripe price ID
   * @throws {Error} If product is archived, missing Stripe product ID, or no matching price found
   */
  async resolvePriceId(product, productType, frequency, { currency, env }) {
    if (product.archived) {
      throw new Error(`Product ${product.id} is archived`);
    }

    const stripeProductId = product.stripe?.productId;

    if (!stripeProductId) {
      throw new Error(`No Stripe product ID for ${product.id}`);
    }

    const key = productType === 'subscription' ? frequency : 'once';
    const unitAmount = product.unitAmount?.[key];

    if (!unitAmount) {
      throw new Error(`No price configured for ${product.id}/${key}`);
    }

    // Fetch active prices from Stripe for this product
    const stripe = this.init({ env });

    // A one-time price recurs on no interval
    const interval = productType === 'subscription' ? intervalFor(frequency) : undefined;

    for await (const price of stripe.prices.list({ product: stripeProductId, active: true, limit: 100 })) {
      if (price.recurring?.interval === interval && price.unit_amount === unitAmount && price.currency === currency.toLowerCase()) {
        return price.id;
      }
    }

    throw new Error(`No active Stripe price for ${product.id}/${key} at ${moneyText(unitAmount, currency)} (product: ${stripeProductId})`);
  },

  /**
   * Resolve or create a Stripe coupon for a discount
   *
   * `duration` varies because a brand's save offer can be configured as `forever`.
   * Stripe rejects an `amount_off` coupon with no `currency` beside it, and a `name`
   * past 40 characters, so a flat one's says no more than its amount.
   *
   * @param {object} discount - A discount-codes validate() result (or the save offer as one)
   * @param {object} ctx - Assistant instance for logging + the brand's currency
   * @returns {Promise<string>} The Stripe coupon id
   */
  async resolveCoupon(discount, ctx) {
    const stripe = this.init({ env: instanceEnv(ctx.omega) });

    const isFlat = discount.unitAmount > 0;
    const duration = discount.duration || 'once';
    const currency = brandCurrency(ctx.omega?.config);
    const appliesTo = duration === 'once' ? 'first payment' : 'every payment';
    const couponId = couponIdOf(discount, currency);

    try {
      // Check if coupon already exists
      await stripe.coupons.retrieve(couponId);
      ctx.log(`Stripe coupon exists: ${couponId}`);
      return couponId;
    } catch (e) {
      // Not isAlreadyGone(): a coupon only the other mode has is made in this one like any other
      if (e.code !== 'resource_missing') {
        throw e;
      }
    }

    // Create the coupon
    // Idempotency key uses the deterministic couponId so concurrent requests for
    // the same discount don't race each other into a duplicate-create error.
    // Stripe returns the cached response for 24 hours.
    await stripe.coupons.create({
      id: couponId,
      duration: duration,
      ...(isFlat
        ? {
          amount_off: discount.unitAmount,
          currency: currency.toLowerCase(),
          name: `${discount.code} (${moneyText(discount.unitAmount, currency)} off)`,
        }
        : {
          percent_off: discount.percent,
          name: `${discount.code} (${discount.percent}% off ${appliesTo})`,
        }),
    }, {
      idempotencyKey: `backend-coupon-${couponId}`,
    });

    ctx.log(`Stripe coupon created: ${couponId}`);
    return couponId;
  },

  /**
   * Transform a raw Stripe one-time payment resource into a unified shape
   * Mirrors subscription structure: { product, status, payment: { ... } }
   *
   * @param {object} rawResource - Raw Stripe resource (session, invoice, etc.)
   * @param {object} options - toUnifiedSubscription()'s, and:
   * @param {object} [options.intent] - The checkout's payments-intents doc, for the list price
   * @returns {object} Unified one-time payment object
   */
  toUnifiedOneTime(rawResource, options) {
    options = options || {};
    const config = options.config || {};

    // Resolve the product from config, and the price from the checkout it was bought at
    const productId = rawResource.metadata?.productId;
    const product = productById(productId, config, { provider: 'stripe', resourceType: rawResource.object || 'payment', resourceId: rawResource.id });
    const charge = resolveCharge(options.intent, { productId, frequency: 'once', config });

    return {
      product: product,
      status: rawResource.status === 'complete' ? 'completed' : rawResource.status || 'unknown',
      payment: {
        provider: 'stripe',
        orderId: rawResource.metadata?.orderId || null,
        resourceId: rawResource.id || null,
        ...charge,
        updatedBy: {
          event: {
            name: options.eventName || null,
            id: options.eventId || null,
          },
          date: stamp(),
        },
      },
    };
  },
};

/**
 * The id of a Stripe reference, which is an id or the expanded object
 * @returns {string|null}
 */
function idOf(reference) {
  return typeof reference === 'string' ? reference : reference?.id || null;
}

/**
 * Place an event on the subscription an invoice was billed for, the invoice as its
 * charge; an invoice of no subscription, or none, leaves the event as it came
 */
function placeOnSubscription(event, invoice) {
  const subscriptionId = Stripe.subscriptionOfInvoice(invoice);

  if (!subscriptionId) {
    return event;
  }

  return { ...event, category: 'subscription', resourceType: 'subscription', resourceId: subscriptionId, chargeId: invoice.id };
}

/**
 * The refunded charge's id at `data.object.id`, or a PERMANENT failure: the SDK's error
 * for an `undefined` id is not a 404, so the lookup would read as unreachable and burn
 * the whole retry ladder on an envelope no retry can fix
 */
function refundedChargeId(raw, { fn, eventType }) {
  const chargeId = raw?.data?.object?.id || null;

  if (!chargeId) {
    const failure = new Error(`stripe ${fn}(): ${eventType || 'refund event'} carries no charge id at data.object.id, so Stripe cannot be asked what came back, the envelope arrived as ${describeEnvelope(raw)}`);

    failure.permanent = true;

    throw failure;
  }

  return chargeId;
}

/**
 * Say what a webhook envelope actually looked like
 *
 * A malformed envelope is a programmer/parser error, and the only thing that makes
 * one debuggable is knowing what arrived instead of what was expected: the event
 * type, and the keys the object it carried DID have.
 *
 * @param {object|null} raw - The raw Stripe webhook payload
 * @returns {string}
 */
function describeEnvelope(raw) {
  const object = raw?.data?.object;

  if (!object || typeof object !== 'object') {
    return `type=${raw?.type || 'unknown'}, data.object=${object === undefined ? 'absent' : JSON.stringify(object)}`;
  }

  return `type=${raw?.type || 'unknown'}, data.object.object=${object.object || 'unnamed'}, data.object keys=[${Object.keys(object).join(', ')}]`;
}

/**
 * Map Stripe subscription status to unified status
 * | Stripe Status        | Unified Status |
 * |----------------------|----------------|
 * | active               | active         |
 * | trialing             | active         |
 * | past_due             | suspended      |
 * | unpaid               | suspended      |
 * | canceled             | cancelled      |
 * | incomplete           | cancelled      |
 * | incomplete_expired   | cancelled      |
 */
function resolveStatus(raw) {
  const stripeStatus = raw.status;

  if (stripeStatus === 'active' || stripeStatus === 'trialing') {
    return 'active';
  }

  if (stripeStatus === 'past_due' || stripeStatus === 'unpaid') {
    return 'suspended';
  }

  // canceled, incomplete, incomplete_expired, or anything else
  return 'cancelled';
}

/**
 * Resolve cancellation state from Stripe subscription
 * Handles cancel_at_period_end for pending cancellations, and an end date alone, which newer
 * subscriptions are cancelled by
 */
function resolveCancellation(raw) {
  const periodEnd = raw.items?.data?.[0]?.current_period_end || 0;
  // A date past the paid period is no cancellation yet: Stripe charges until then
  const endsInPeriod = !!raw.cancel_at && raw.cancel_at <= periodEnd && resolveStatus(raw) !== 'cancelled';

  // Pending cancellation: active but set to cancel at period end
  if (raw.cancel_at_period_end || endsInPeriod) {
    return {
      pending: true,
      date: stamp(raw.cancel_at || periodEnd),
    };
  }

  // Already cancelled
  if (raw.canceled_at) {
    return {
      pending: false,
      date: stamp(raw.canceled_at),
    };
  }

  // No cancellation
  return {
    pending: false,
    date: stamp(0),
  };
}

/**
 * Resolve trial state from Stripe subscription
 */
function resolveTrial(raw) {
  return {
    claimed: !!(raw.trial_start && raw.trial_end),
    expires: stamp(raw.trial_end || 0),
  };
}

/**
 * Resolve billing frequency from Stripe subscription
 */
function resolveFrequency(raw) {
  // Stripe stores the interval on the item's price
  const interval = raw.items?.data?.[0]?.price?.recurring?.interval;

  if (!interval) {
    return null;
  }

  return namingResource({ provider: 'stripe', resourceType: 'subscription', resourceId: raw.id }, () => cadenceFor(interval));
}

/**
 * What the subscription's own price charges, whole numbers on both sides. A price in tiers
 * names no `unit_amount`.
 */
function chargedOn(raw) {
  const price = raw.items?.data?.[0]?.price;

  return { unitAmount: price?.unit_amount, currency: price?.currency };
}

/**
 * Resolve product by matching the Stripe product ID against config products
 * Returns { id, name }, or throws the unresolved-product failure ([../products.js](../products.js))
 */
function resolveProduct(raw, config) {
  // Get the Stripe product ID from the subscription
  const stripeProductId = raw.items?.data?.[0]?.price?.product || null;
  const resource = { provider: 'stripe', resourceType: 'subscription', resourceId: raw.id };

  if (!stripeProductId || !config.payment?.products) {
    throw unresolvedProduct({ ...resource, named: stripeProductId });
  }

  // Test-mode sentinel: the test provider synthesizes "_test_<id>" when no real
  // Stripe product is configured. Map it back to the matching @omega.js/backend product so the
  // pipeline can be exercised end-to-end without real Stripe credentials.
  if (typeof stripeProductId === 'string' && stripeProductId.startsWith('_test_')) {
    const product = config.payment.products.find((p) => p.id === stripeProductId.slice('_test_'.length));

    if (!product) {
      throw unresolvedProduct({ ...resource, named: stripeProductId });
    }

    return toProduct(product);
  }

  for (const product of config.payment.products) {
    // Match current product ID
    if (product.stripe?.productId === stripeProductId) {
      return toProduct(product);
    }

    // Match legacy product IDs (pre-migration Stripe products)
    if (product.stripe?.legacyProductIds?.includes(stripeProductId)) {
      return toProduct(product);
    }
  }

  throw unresolvedProduct({ ...resource, named: stripeProductId });
}

/**
 * Resolve subscription expiration from Stripe data
 */
function resolveExpires(raw) {
  // The period is the item's: the subscription itself carries none
  return stamp(raw.items?.data?.[0]?.current_period_end || 0);
}

/**
 * Resolve subscription start date from Stripe data
 */
function resolveStartDate(raw) {
  return stamp(raw.start_date || 0);
}

module.exports = Stripe;
