const { stamp } = require('@omega.js/client/modules/stamp.js');
const { paypalIntervalFor, intervalFromPaypal, cadenceFor, addInterval } = require('@omega.js/config');
const { toUnitAmount, moneyText } = require('@omega.js/config/amounts');
const fetchFailure = require('../fetch-failure.js');
const fetchService = require('../fetch-service.js');
const assertRefundLinkage = require('../refund-linkage.js');
const { toProduct, productById, unresolvedProduct, resolveCharge, resolveSubscriptionCharge } = require('../products.js');
const { envReader, instanceEnv } = require('../../env.js');
// The one Omega instance, read at call time: this module first loads while
// index.js is still evaluating (a circular require), when its export is not whole yet
const instance = () => require('../../../index.js');
const assertLicensedPayments = require('../license.js');
const { LIVE_URL, SANDBOX_URL, sessionOf, keepToken, tryAuth } = require('../paypal-session.js');
const namingResource = require('../naming-resource.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

// The statuses of a subscription transaction that took money, refunded since or not
const PAID_TRANSACTION_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'];

/**
 * PayPal shared library
 * Provides API helpers, resource fetching, and unified transformations
 */
const PayPal = {
  /**
   * Initialize or return a PayPal access token
   * Tries both live and sandbox endpoints in parallel on first auth
   * @param {object} [options]
   * @param {object} [options.env] - The env object the secret is read from (default `process.env`)
   * @returns {Promise<string>} Access token
   */
  async init({ env = process.env } = {}) {
    // A keyless deploy runs no live payments: asked before the token, and
    // before the cache below can hand one back
    assertLicensedPayments('PayPal', { env });

    const session = sessionOf(env);

    // Return cached token if still valid (with 60s buffer)
    if (session.token && Date.now() < session.expiresAt - 60000) {
      return session.token;
    }

    // The client id is PUBLIC (every checkout page ships it), so config is its
    // one home and this reads it straight; the secret half stays in .env
    const clientId = instance().config?.payment?.providers?.paypal?.clientId;
    const clientSecret = envReader({ env }).get('PAYPAL_CLIENT_SECRET');

    if (!clientId) {
      throw new Error('payment.providers.paypal.clientId is required in config/omega.json5');
    }

    if (!clientSecret) {
      throw new Error('PAYPAL_CLIENT_SECRET environment variable is required');
    }

    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    // First auth — try both endpoints in parallel to detect environment
    if (!session.baseUrl) {
      const [live, sandbox] = await Promise.all([
        tryAuth(auth, LIVE_URL),
        tryAuth(auth, SANDBOX_URL),
      ]);

      if (live || sandbox) {
        session.baseUrl = live ? LIVE_URL : SANDBOX_URL;
        return keepToken(session, live || sandbox);
      }

      throw new Error('PayPal auth failed on both live and sandbox: check your client ID and secret, unless PayPal does not answer at all');
    }

    // Subsequent auths — use the resolved endpoint
    const result = await tryAuth(auth, session.baseUrl);

    if (!result) {
      throw new Error(`PayPal auth failed (${session.baseUrl})`);
    }

    return keepToken(session, result);
  },

  /**
   * Make an authenticated PayPal API request
   * @param {string} endpoint - API path (e.g., '/v1/billing/subscriptions/I-xxx')
   * @param {object} [options] - fetch options (method, body, etc.)
   * @param {object} [options.env] - The env object init() reads the secret from (default `process.env`); never sent on
   * @returns {Promise<object>} Parsed JSON response
   */
  async request(endpoint, { env = process.env, ...options } = {}) {
    const token = await this.init({ env });

    const response = await fetchService(`${sessionOf(env).baseUrl}${endpoint}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    // 204 No Content
    if (response.status === 204) {
      return {};
    }

    const data = await response.json();

    if (!response.ok) {
      const msg = data.message || data.error_description || JSON.stringify(data);
      throw new Error(`PayPal API ${response.status}: ${msg}`);
    }

    return data;
  },

  /**
   * A subscription's transactions from `startTime` until now, as PayPal answers them: the
   * `transactions` list beside `total_pages`. The list takes no page number.
   * @returns {Promise<{ transactions: object[], total_items: number, total_pages: number }>}
   */
  async listTransactions(subscriptionId, { startTime, env = process.env }) {
    const start = new Date(startTime).toISOString();
    const end = new Date().toISOString();

    return this.request(`/v1/billing/subscriptions/${subscriptionId}/transactions?start_time=${start}&end_time=${end}`, { env });
  },

  /**
   * Whether a sale was its subscription's first: the earliest transaction that took money.
   * A list past one page cannot show the earliest and is long past it, so it answers false.
   * Throws when PayPal cannot answer.
   */
  async isFirstCharge(subscription, chargeId, { ctx } = {}) {
    const startTime = subscription.create_time || subscription.start_time;

    if (!startTime) {
      throw new Error(`PayPal subscription ${subscription.id} names no create_time or start_time, so its transactions cannot be listed`);
    }

    const list = await this.listTransactions(subscription.id, { startTime, env: instanceEnv(ctx?.omega) });

    if (list.total_pages > 1) {
      return false;
    }

    const paid = (list.transactions || [])
      .filter((transaction) => PAID_TRANSACTION_STATUSES.includes(transaction.status))
      .sort((a, b) => new Date(a.time) - new Date(b.time));

    return paid[0]?.id === chargeId;
  },

  /**
   * Fetch the latest resource from PayPal's API; a lookup that fails throws the
   * classified failure ([../fetch-failure.js](../fetch-failure.js))
   *
   * For orders: captures the payment first (moves funds), then returns the captured order
   *
   * @param {string} resourceType - 'subscription', 'order', or 'sale'
   * @param {string} resourceId - PayPal resource ID (e.g., 'I-xxx', an order ID, or a sale ID)
   * @param {object} context - Additional context ({ ctx }: the ctx's instance names the env)
   * @returns {object} Full PayPal resource object
   */
  async fetchResource(resourceType, resourceId, context) {
    const env = instanceEnv(context?.ctx?.omega);

    try {
      if (resourceType === 'subscription') {
        const sub = await this.request(`/v1/billing/subscriptions/${resourceId}`, { env });

        // The plan names the product (the subscription does not), so a plan PayPal
        // cannot answer fails the lookup, classified by the plan it could not read
        if (sub.plan_id) {
          sub._plan = await this.request(`/v1/billing/plans/${sub.plan_id}`, { env })
            .catch((e) => { throw fetchFailure(e, { provider: 'paypal', fn: 'fetchResource', resourceType: 'plan', resourceId: sub.plan_id }); });
        }

        return sub;
      }

      if (resourceType === 'order') {
        // Capture the order to move funds, then return the captured state
        return await captureOrder(resourceId, env);
      }

      if (resourceType === 'capture') {
        // The v2 twin of the sale branch below. A capture created by this
        // framework's own v2 Orders flow carries our custom_id directly, so
        // there is nothing to fold: one read is the whole answer.
        return await this.request(`/v2/payments/captures/${resourceId}`, { env });
      }

      if (resourceType === 'sale') {
        // The refund of a one-time purchase names the SALE it reversed. A v1 sale
        // can lack our custom_id, and then the parent payment's transaction is the
        // only place uid/orderId/productId live, so fold it onto the sale.
        const sale = await this.request(`/v1/payments/sale/${resourceId}`, { env });

        // v1 sometimes spells the field `custom` — normalize before deciding a
        // second read is needed, so identifiers already in hand are never dropped
        if (!sale.custom_id && sale.custom) {
          sale.custom_id = sale.custom;
        }

        if (!sale.custom_id && sale.parent_payment) {
          try {
            const payment = await this.request(`/v1/payments/payment/${sale.parent_payment}`, { env });
            const transaction = payment.transactions?.[0];
            const custom = transaction?.custom_id || transaction?.custom || null;

            if (custom) {
              sale.custom_id = custom;
            }
          } catch (e) {
            // Parent payment fetch failed — the sale itself is still the live
            // answer, but without a folded custom_id the pipeline cannot name the
            // order this refund hits, so the miss must be visible in the logs.
            const message = `paypal fetchResource(sale/${resourceId}) could not read parent payment ${sale.parent_payment} for identifiers: ${redactTextForLog(e?.message || e)}`;

            if (context?.ctx?.warn) {
              context.ctx.warn(message);
            } else {
              console.warn(`[@omega.js/backend:payment:paypal] ${message}`);
            }
          }
        }

        return sale;
      }

      throw new Error(`Unknown resource type: ${resourceType}`);
    } catch (e) {
      // A failure already classified (the subscription's plan) keeps its own verdict.
      // An order fetch IS the capture, so its failure is about money, too
      throw typeof e.notFound === 'boolean' ? e : fetchFailure(e, {
        provider: 'paypal',
        fn: 'fetchResource',
        resourceType,
        resourceId,
        consequence: resourceType === 'order'
          ? 'the order counts as NOT captured until a next try'
          : null,
      });
    }
  },

  /**
   * How a raw PayPal subscription stands (with _plan attached): the two fields of the unified
   * shape that need no product of the config
   * @returns {{ status: string, cancellation: { pending: boolean, date: object } }}
   */
  toStanding(rawSubscription) {
    return { status: resolveStatus(rawSubscription), cancellation: resolveCancellation(rawSubscription) };
  },

  /**
   * The term a raw PayPal subscription is in. PayPal has one cancel, so `hasPaidTime` says what
   * it leaves: access to the end of the paid period, or none
   * @returns {{ trial: object, expires: object, hasPaidTime: boolean }} The first two as the unified shape has them
   */
  toTerm(rawSubscription) {
    return {
      trial: resolveTrial(rawSubscription),
      expires: resolveExpires(rawSubscription),
      hasPaidTime: calculatePeriodEnd(rawSubscription) > new Date(),
    };
  },

  /**
   * Transform a raw PayPal subscription object into the unified subscription shape
   *
   * @param {object} rawSubscription - Raw PayPal subscription object (with _plan attached)
   * @param {object} options
   * @param {object} options.config - @omega.js/backend config (must contain products array)
   * @param {string} options.eventName - Name of the webhook event
   * @param {string} options.eventId - ID of the webhook event
   * @param {object} [options.ctx] - The run's Context, for the line on a plan that names no amount
   * @returns {object} Unified subscription object
   */
  toUnifiedSubscription(rawSubscription, options) {
    options = options || {};
    const config = options.config || {};

    const { status, cancellation } = PayPal.toStanding(rawSubscription);
    const trial = resolveTrial(rawSubscription);
    const frequency = resolveFrequency(rawSubscription);
    const product = resolveProduct(rawSubscription, config);
    const expires = resolveExpires(rawSubscription);
    const startDate = resolveStartDate(rawSubscription);
    const charge = resolveSubscriptionCharge(fixedPrice(planOf(rawSubscription)), { provider: 'paypal', resourceId: rawSubscription.id, productId: product.id, frequency, config, ctx: options.ctx });

    // Parse custom_id for uid and orderId
    const customData = parseCustomId(rawSubscription.custom_id);

    return {
      product: product,
      status: status,
      expires: expires,
      trial: trial,
      cancellation: cancellation,
      payment: {
        provider: 'paypal',
        orderId: customData.orderId || null,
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
   * Transform a raw PayPal one-time payment resource into a unified shape
   *
   * @param {object} rawResource - Raw PayPal resource (capture, order, etc.)
   * @param {object} options - toUnifiedSubscription()'s, and:
   * @param {object} [options.intent] - The checkout's payments-intents doc, for the list price:
   *   what PayPal answers has the code off already
   * @returns {object} Unified one-time payment object
   */
  toUnifiedOneTime(rawResource, options) {
    options = options || {};
    const config = options.config || {};

    // Resolve product from purchase_units custom_id (orders) or top-level custom_id (subscriptions)
    const purchaseCustomId = rawResource.purchase_units?.[0]?.custom_id;
    const customData = parseCustomId(purchaseCustomId || rawResource.custom_id);
    const productId = customData.productId;
    const product = productById(productId, config, { provider: 'paypal', resourceType: 'payment', resourceId: rawResource.id });
    const charge = resolveCharge(options.intent, { productId, frequency: 'once', config });

    return {
      product: product,
      status: rawResource.status === 'COMPLETED' ? 'completed' : rawResource.status?.toLowerCase() || 'unknown',
      payment: {
        provider: 'paypal',
        orderId: customData.orderId || null,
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

  /**
   * Resolve a PayPal plan ID by interval, amount, currency and TRIAL-cycle presence, the
   * manager's own matching rule. PayPal puts a trial on the PLAN, so a product with trial
   * days has twin plans per interval, and `trial` picks between them. A missing twin
   * throws, never falls back to the trial one: the fix is a manage run.
   * @param {object} product - Product from config
   * @param {string} frequency - 'monthly', 'annually', etc.
   * @param {boolean} trial - Whether this checkout is taking the trial
   * @param {object} options
   * @param {string} options.currency - What the plan is in, in capital letters
   * @param {object} [options.env] - The env object init() reads the secret from (default `process.env`)
   */
  async resolvePlanId(product, frequency, trial, { currency, env = process.env }) {
    if (product.archived) {
      throw new Error(`Product ${product.id} is archived`);
    }

    const paypalProductId = product.paypal?.productId;

    if (!paypalProductId) {
      throw new Error(`No PayPal product ID for ${product.id}`);
    }

    const unitAmount = product.unitAmount?.[frequency];

    if (!unitAmount) {
      throw new Error(`No price configured for ${product.id}/${frequency}`);
    }

    const intervalUnit = paypalIntervalFor(frequency);

    // An active plan by interval, amount, currency and trial-cycle presence
    const fits = (plan) => {
      const price = plan.status === 'ACTIVE' ? fixedPrice(plan) : null;

      return regularCycle(plan)?.frequency?.interval_unit === intervalUnit
        && price?.unitAmount === unitAmount
        && price.currency === currency
        && plan.billing_cycles.some((cycle) => cycle.tenure_type === 'TRIAL') === !!trial;
    };

    // Page after page: a plan taken off sale stays in the list, so the one on sale can stand
    // behind the first 20, the most PayPal puts on a page. The Prefer header brings each
    // plan's billing cycles
    for (let page = 1, pages = 1; page <= pages; page++) {
      const response = await this.request(`/v1/billing/plans?product_id=${paypalProductId}&page_size=20&page=${page}&total_required=true`, {
        env,
        headers: { 'Prefer': 'return=representation' },
      });
      const plan = response.plans?.find(fits);

      if (plan) {
        return plan.id;
      }

      pages = response.total_pages || 1;
    }

    throw new Error(`No active PayPal plan for ${product.id}/${frequency} at ${moneyText(unitAmount, currency)} ${trial ? 'with' : 'without'} a trial cycle (product: ${paypalProductId}): run the manager payment walk to mint it`);
  },

  /**
   * Extract the resource a PayPal webhook envelope carries
   * Identifiers only — the payload never drives state ([../fetch-failure.js](../fetch-failure.js))
   *
   * @param {object} raw - Raw PayPal webhook payload
   * @returns {object|null}
   */
  extractResource(raw) {
    return raw?.resource || null;
  },

  /**
   * Extract the internal orderId from a PayPal resource
   * Stripe stores orderId in resource.metadata.orderId, but PayPal stores it in custom_id
   *
   * @param {object} resource - Raw PayPal resource (subscription or order)
   * @returns {string|null}
   */
  getOrderId(resource) {
    const purchaseCustomId = resource.purchase_units?.[0]?.custom_id;
    const customData = parseCustomId(purchaseCustomId || resource.custom_id);
    return customData.orderId || null;
  },

  /**
   * Extract the UID from a PayPal resource's custom_id
   * Resolves the UID after fetchResource() for events like PAYMENT.SALE
   * where the initial webhook payload doesn't carry custom_id
   *
   * @param {object} resource - Raw PayPal resource (subscription or order)
   * @returns {string|null}
   */
  getUid(resource) {
    const purchaseCustomId = resource.purchase_units?.[0]?.custom_id;
    const customData = parseCustomId(purchaseCustomId || resource.custom_id);
    return customData?.uid || null;
  },

  /**
   * What a PayPal refund actually moved, read back from PayPal's own refund record
   *
   * Only the refund id comes from the event, never an amount. The sale or capture in
   * hand is the ORIGINAL payment, so its amount is wrong for a partial refund.
   * The record must link back to it ([../refund-linkage.js](../refund-linkage.js)).
   *
   * @param {object} resource - The resource the refund reversed, as PayPal answered for it (the record it must link back to)
   * @param {object} [options] - { refundId, eventType, resourceType, raw, ctx }
   * @returns {Promise<{ unitAmount: number|null, currency: string|null, reason: string|null }>}
   */
  async getRefundDetails(resource, options = {}) {
    // A doc stored before the parser threaded the id still names the refund in the
    // envelope it carries — an identifier, read the same way resourceId is
    const refundId = options.refundId || options.raw?.resource?.id || null;

    if (!refundId) {
      const message = `paypal getRefundDetails(): ${options.eventType || 'refund event'} names no refund id, so PayPal cannot be asked what came back — the refund is recorded with no amount rather than with the payload's`;

      if (options.ctx?.warn) {
        options.ctx.warn(message);
      } else {
        console.warn(`[@omega.js/backend:payment:paypal] ${message}`);
      }

      return { unitAmount: null, currency: null, reason: null };
    }

    const endpoint = options.eventType === 'PAYMENT.CAPTURE.REFUNDED'
      ? `/v2/payments/refunds/${refundId}`
      : `/v1/payments/refund/${refundId}`;

    let refund;

    try {
      refund = await this.request(endpoint, { env: instanceEnv(options.ctx?.omega) });
    } catch (e) {
      throw fetchFailure(e, { provider: 'paypal', fn: 'getRefundDetails', resourceType: 'refund', resourceId: refundId });
    }

    // The refund is a SECOND record, keyed by an id the payload chose: without a
    // link back to the sale or capture this event is about, an unrelated refund
    // from the same account would book its amount onto this order.
    assertRefundLinkage({
      provider: 'paypal',
      refundType: 'refund',
      refundId: refundId,
      resourceType: options.resourceType || 'resource',
      resourceId: resource?.id || null,
      expected: resource?.id || null,
      ctx: options.ctx,
      ...refundLink(refund, options.resourceType),
    });

    // v1 spells the amount `total`/`currency`, v2 spells it `value`/`currency_code`
    const refunded = refund?.amount || refund?.total_refunded_amount;
    const total = refunded?.total || refunded?.value;
    const currency = refunded?.currency || refunded?.currency_code || null;

    return {
      unitAmount: total ? toUnitAmount(total, currency) : null,
      currency: currency,
      reason: refund?.reason_code || null,
    };
  },

  /**
   * Build the custom_id string for PayPal subscriptions and orders
   * Format: uid:{uid},orderId:{orderId} or uid:{uid},orderId:{orderId},productId:{productId}
   *
   * @param {string} uid - User's Firebase UID
   * @param {string} orderId - Our internal order ID
   * @param {string} [productId] - Product ID (used for one-time payments)
   * @returns {string}
   */
  buildCustomId(uid, orderId, productId) {
    let customId = `uid:${uid},orderId:${orderId}`;

    if (productId) {
      customId += `,productId:${productId}`;
    }

    return customId;
  },

  /**
   * The id a v2 record points `up` at, read off its HATEOAS links
   *
   * PayPal names a v2 refund's parent capture with a link whose `rel` is `up`, and
   * the id is that URL's last segment: the only back-pointer a v2 refund carries.
   *
   * @param {Array|undefined} links - The record's HATEOAS links
   * @returns {string|null}
   */
  parseUpLinkId(links) {
    const up = (links || []).find((link) => link?.rel === 'up');

    if (!up?.href) {
      return null;
    }

    return up.href.split('/').filter(Boolean).pop() || null;
  },

  /**
   * The end of a PayPal plan's billing period: its REGULAR cycle's interval added
   * to the start, in UTC. Every PayPal period end is read here.
   *
   * @param {object} plan - The PayPal plan resource
   * @param {Date|string} start - When the period starts
   * @returns {Date}
   * @throws {Error} naming the plan, when it has no REGULAR cycle or bills by a unit we do not know
   */
  planPeriodEnd(plan, start) {
    const cycle = regularCycle(plan);

    if (!cycle) {
      throw new Error(`PayPal plan "${plan.id}" has no REGULAR billing cycle: the billing period cannot be derived`);
    }

    return addInterval(start, planUnit(plan, cycle.frequency.interval_unit), cycle.frequency.interval_count || 1);
  },
};

/**
 * Capture an order. PayPal takes one capture for each and refuses a second. An earlier try can
 * have moved the money, its answer lost, so after a refusal the order itself is asked.
 * @param {string} orderId - PayPal's own number of it
 * @param {object} env
 * @returns {Promise<object>} The captured order
 * @throws {Error} What the capture failed with, for an order that is not captured
 */
async function captureOrder(orderId, env) {
  const order = `/v2/checkout/orders/${orderId}`;

  try {
    // PayPal's short answer, the default, leaves out the order's custom_id: the buyer and the product
    return await PayPal.request(`${order}/capture`, { env, method: 'POST', headers: { Prefer: 'return=representation' } });
  } catch (e) {
    const stored = await PayPal.request(order, { env }).catch(() => null);

    if (stored?.status === 'COMPLETED') {
      return stored;
    }

    throw e;
  }
}

// The cycle a plan bills by once any trial is over
function regularCycle(plan) {
  return plan?.billing_cycles?.find((cycle) => cycle.tenure_type === 'REGULAR');
}

// What a plan's regular cycle charges, null for one with no fixed price (a price in tiers)
function fixedPrice(plan) {
  const { value, currency_code: currency } = regularCycle(plan)?.pricing_scheme?.fixed_price ?? {};

  return value && currency ? { unitAmount: toUnitAmount(value, currency), currency } : null;
}

// The plan a subscription is on: the one fetchResource() attached, else the inline one
function planOf(raw) {
  return regularCycle(raw._plan) ? raw._plan : raw.plan;
}

// A plan's PayPal billing unit read back as ours, a failure naming the plan
function planUnit(plan, paypalUnit) {
  return namingResource({ provider: 'paypal', resourceType: 'plan', resourceId: plan.id }, () => intervalFromPaypal(paypalUnit));
}

/**
 * The back-pointer a PayPal refund record carries to the payment it reversed
 *
 * A v1 refund names its `sale_id`; a v2 refund links `up` to its capture. The
 * refund of a SUBSCRIPTION's sale names the sale, never the billing agreement the
 * event resolved to, so that path has nothing to compare and says so
 * ([refund-linkage.js](../refund-linkage.js)).
 *
 * @param {object} refund - The fetched refund record
 * @param {string} resourceType - The event's resource type ('sale' | 'capture')
 * @returns {{ field: string|null, found: string|null }}
 */
function refundLink(refund, resourceType) {
  if (resourceType === 'sale') {
    return { field: 'sale_id', found: refund?.sale_id || null };
  }

  if (resourceType === 'capture') {
    return { field: 'links[rel=up]', found: PayPal.parseUpLinkId(refund?.links) };
  }

  return { field: null, found: null };
}

/**
 * Parse the custom_id string from a PayPal subscription
 * Format: uid:{uid},orderId:{orderId}
 *
 * @param {string} customId - The custom_id string
 * @returns {{ uid: string|null, orderId: string|null, productId: string|null }}
 */
function parseCustomId(customId) {
  if (!customId) {
    return { uid: null, orderId: null, productId: null };
  }

  const result = { uid: null, orderId: null, productId: null };

  for (const part of customId.split(',')) {
    const [key, ...valueParts] = part.split(':');
    const value = valueParts.join(':'); // Handle values that contain colons

    if (key === 'uid') {
      result.uid = value || null;
    } else if (key === 'orderId') {
      result.orderId = value || null;
    } else if (key === 'productId') {
      result.productId = value || null;
    }
  }

  return result;
}

/**
 * Is this subscription still INSIDE its free trial?
 *
 * The trial WINDOW is the answer, not the payment record: a plan with a setup fee
 * charges on day zero, and that fee is not a paid billing period.
 * A trial with no computable end (no `start_time`) reads FALSE: this decides whether
 * access is revoked, and missing data must never revoke it.
 *
 * @param {object} raw - Raw PayPal subscription (with _plan attached)
 * @returns {boolean}
 */
function isInTrial(raw) {
  const trial = resolveTrial(raw);

  return !!(trial.claimed && trial.expires.timestampUNIX > Math.floor(Date.now() / 1000));
}

/**
 * Has the payment failed, with none that worked since? PayPal's docs do not say that its count
 * goes back to 0 after one, and paid time is never taken from somebody who has paid.
 *
 * @param {object} raw - Raw PayPal subscription
 * @returns {boolean}
 */
function hasFailedPayment(raw) {
  const { failed_payments_count: failures, last_payment: paid, last_failed_payment: failed } = raw.billing_info || {};
  const hasPaidSince = !!paid?.time && !!failed?.time && new Date(paid.time) > new Date(failed.time);

  return failures > 0 && !hasPaidSince;
}

/**
 * Calculate when the current billing period ends based on last payment + interval
 * Used for cancelled subs to determine remaining access time
 *
 * @param {object} raw - Raw PayPal subscription (with _plan attached)
 * @returns {Date|null} Period end date, or null inside a trial, before any payment or once one failed
 */
function calculatePeriodEnd(raw) {
  // A TRIAL has no paid period to serve out, so cancelling one ends access NOW
  // (we do not keep serving a trial we know will not
  // convert). This is the ONE place the three cancelled-subscription readers
  // below share, so status, cancellation and expiry can never disagree about it.
  if (isInTrial(raw)) {
    return null;
  }

  if (hasFailedPayment(raw)) {
    return null;
  }

  const lastPayment = raw.billing_info?.last_payment?.time;

  if (!lastPayment) {
    return null;
  }

  return PayPal.planPeriodEnd(raw._plan, lastPayment);
}

/**
 * Map PayPal subscription status to unified status
 * | PayPal Status   | Unified Status |
 * |------------------|----------------|
 * | ACTIVE           | active         |
 * | SUSPENDED        | suspended      |
 * | CANCELLED (period remaining) | active (with cancellation.pending) |
 * | CANCELLED (period ended)     | cancelled      |
 * | EXPIRED          | cancelled      |
 * | APPROVAL_PENDING | cancelled      |
 * | APPROVED         | active         |
 */
function resolveStatus(raw) {
  const status = raw.status;

  if (status === 'ACTIVE' || status === 'APPROVED') {
    return 'active';
  }

  if (status === 'SUSPENDED') {
    return 'suspended';
  }

  // CANCELLED — check if user still has paid time remaining
  if (status === 'CANCELLED') {
    const periodEnd = calculatePeriodEnd(raw);

    if (periodEnd && periodEnd > new Date()) {
      // User still has access until period end — treat as active with pending cancellation
      return 'active';
    }

    return 'cancelled';
  }

  // EXPIRED, APPROVAL_PENDING, or anything else
  return 'cancelled';
}

/**
 * Resolve cancellation state from PayPal subscription
 *
 * PayPal has no cancel_at_period_end like Stripe. When cancelled:
 * - If billing period hasn't ended: pending=true, date=period end (user keeps access)
 * - If billing period has ended: pending=false, date=cancellation time (fully cancelled)
 */
function resolveCancellation(raw) {
  if (raw.status === 'CANCELLED') {
    const periodEnd = calculatePeriodEnd(raw);

    // Period still active — pending cancellation (user keeps access until period end)
    if (periodEnd && periodEnd > new Date()) {
      return {
        pending: true,
        date: stamp(periodEnd),
      };
    }

    // Period has ended: fully cancelled, dated by the status change when PayPal names one
    if (raw.status_update_time) {
      return {
        pending: false,
        date: stamp(raw.status_update_time),
      };
    }
  }

  return {
    pending: false,
    date: stamp(0),
  };
}

/**
 * Resolve trial state from PayPal subscription
 * PayPal trials are represented as billing_cycles with tenure_type === 'TRIAL'
 */
function resolveTrial(raw) {
  // Check if the plan has a trial cycle
  const plan = raw._plan || {};
  const trialCycle = plan.billing_cycles?.find(c => c.tenure_type === 'TRIAL');

  if (!trialCycle) {
    return {
      claimed: false,
      expires: stamp(0),
    };
  }

  // PayPal doesn't expose exact trial start/end dates on the subscription
  // We can calculate from start_time + trial duration
  const startTime = raw.start_time ? new Date(raw.start_time) : null;

  if (!startTime) {
    return {
      claimed: true,
      expires: stamp(0),
    };
  }

  // Calculate trial end based on trial cycle frequency
  const trialFreq = trialCycle.frequency;
  const trialCount = trialCycle.total_cycles || 1;
  const trialEnd = addInterval(startTime, planUnit(plan, trialFreq.interval_unit), (trialFreq.interval_count || 1) * trialCount);

  return {
    claimed: true,
    expires: stamp(trialEnd),
  };
}

/**
 * Resolve billing frequency from PayPal subscription
 */
function resolveFrequency(raw) {
  const plan = planOf(raw);
  const unit = regularCycle(plan)?.frequency?.interval_unit;

  return unit ? cadenceFor(planUnit(plan, unit)) : null;
}

/**
 * Resolve product by matching the PayPal product ID against config products
 * Uses: sub._plan.product_id → match config product.paypal.productId
 * Also checks paypal.legacyProductIds[] for migrated products
 * No match throws the unresolved-product failure ([../products.js](../products.js))
 */
function resolveProduct(raw, config) {
  // Get PayPal product ID from the plan (attached during fetchResource)
  const paypalProductId = raw._plan?.product_id || null;
  const resource = { provider: 'paypal', resourceType: 'subscription', resourceId: raw.id };

  if (!paypalProductId || !config.payment?.products) {
    throw unresolvedProduct({ ...resource, named: paypalProductId });
  }

  for (const product of config.payment.products) {
    // Check current product ID
    if (product.paypal?.productId === paypalProductId) {
      return toProduct(product);
    }

    // Check legacy product IDs (for migrated products)
    if (product.paypal?.legacyProductIds?.includes(paypalProductId)) {
      return toProduct(product);
    }
  }

  throw unresolvedProduct({ ...resource, named: paypalProductId });
}

/**
 * Resolve subscription expiration from PayPal data
 *
 * For cancelled subs with remaining time, uses calculated period end.
 * For active subs, uses next_billing_time.
 */
function resolveExpires(raw) {
  // Cancelled subs with remaining time — use calculated period end
  if (raw.status === 'CANCELLED') {
    const periodEnd = calculatePeriodEnd(raw);

    if (periodEnd && periodEnd > new Date()) {
      return stamp(periodEnd);
    }
  }

  // Active subs: PayPal's billing_info.next_billing_time is the closest to "period end"
  const nextBilling = raw.billing_info?.next_billing_time;

  return stamp(nextBilling || 0);
}

/**
 * Resolve subscription start date from PayPal data
 */
function resolveStartDate(raw) {
  return stamp(raw.start_time || raw.create_time || 0);
}

module.exports = PayPal;
