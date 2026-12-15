const powertools = require('node-powertools');
const fetchFailure = require('../fetch-failure.js');
const assertRefundLinkage = require('../refund-linkage.js');
const { envReader, instanceEnv } = require('../../env.js');
// The one Omega instance, read at call time: this module first loads while
// index.js is still evaluating (a circular require), when its export is not whole yet
const instance = () => require('../../../index.js');
const assertLicensedPayments = require('../license.js');

// Epoch zero timestamps (used as default/empty dates)
const EPOCH_ZERO = powertools.timestamp(new Date(0), { output: 'string' });
const EPOCH_ZERO_UNIX = powertools.timestamp(EPOCH_ZERO, { output: 'unix' });

// PayPal interval → unified frequency map
const INTERVAL_TO_FREQUENCY = { YEAR: 'annually', MONTH: 'monthly', WEEK: 'weekly', DAY: 'daily' };
const FREQUENCY_TO_INTERVAL = { annually: 'YEAR', monthly: 'MONTH', weekly: 'WEEK', daily: 'DAY' };

// PayPal API base URLs
const LIVE_URL = 'https://api-m.paypal.com';
const SANDBOX_URL = 'https://api-m.sandbox.paypal.com';

// The session of each env object: its access token, expiry, and resolved base URL
const sessions = new WeakMap();

/**
 * The session kept for an env object, empty before its first auth
 * @param {object} env - The env object the client secret is read from
 * @returns {{ token: string|null, expiresAt: number, baseUrl: string|null }}
 */
function sessionOf(env) {
  if (!sessions.has(env)) {
    sessions.set(env, { token: null, expiresAt: 0, baseUrl: null });
  }

  return sessions.get(env);
}

/**
 * Keep an auth's token on its session until it expires
 * @param {object} session - The session, from sessionOf()
 * @param {object} result - PayPal's token answer
 * @returns {string} The access token
 */
function keepToken(session, result) {
  session.token = result.access_token;
  session.expiresAt = Date.now() + (result.expires_in * 1000);

  return session.token;
}

/**
 * Try to authenticate against a specific PayPal endpoint
 * @param {string} auth - Base64-encoded client_id:secret
 * @param {string} baseUrl - PayPal API base URL
 * @returns {Promise<object|null>} Token data or null if auth failed
 */
async function tryAuth(auth, baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch (e) {
    return null;
  }
}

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

      throw new Error('PayPal auth failed on both live and sandbox — check your client ID and secret');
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

    const response = await fetch(`${sessionOf(env).baseUrl}${endpoint}`, {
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

        // Fetch the plan to get product_id (subscription doesn't include it)
        if (sub.plan_id) {
          try {
            const plan = await this.request(`/v1/billing/plans/${sub.plan_id}`, { env });
            sub._plan = plan;
          } catch (e) {
            // Plan fetch failed — continue without it
          }
        }

        return sub;
      }

      if (resourceType === 'order') {
        // Capture the order to move funds, then return the captured state
        return await this.request(`/v2/checkout/orders/${resourceId}/capture`, { env, method: 'POST' });
      }

      if (resourceType === 'capture') {
        // The v2 twin of the sale branch below. A capture created by this
        // framework's own v2 Orders flow carries our custom_id directly, so
        // there is nothing to fold — one read is the whole answer
        // ([#240](https://github.com/Omega-JS-Stack/omega/issues/240)).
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
            const message = `paypal fetchResource(sale/${resourceId}) could not read parent payment ${sale.parent_payment} for identifiers: ${e?.message || e}`;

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
      // An order fetch IS the capture, so its failure also means the money never moved
      throw fetchFailure(e, {
        provider: 'paypal',
        fn: 'fetchResource',
        resourceType,
        resourceId,
        consequence: resourceType === 'order'
          ? 'the order was NOT captured, so the funds have NOT moved'
          : null,
      });
    }
  },

  /**
   * Transform a raw PayPal subscription object into the unified subscription shape
   *
   * @param {object} rawSubscription - Raw PayPal subscription object (with _plan attached)
   * @param {object} options
   * @param {object} options.config - @omega.js/backend config (must contain products array)
   * @param {string} options.eventName - Name of the webhook event
   * @param {string} options.eventId - ID of the webhook event
   * @returns {object} Unified subscription object
   */
  toUnifiedSubscription(rawSubscription, options) {
    options = options || {};
    const config = options.config || {};

    const status = resolveStatus(rawSubscription);
    const cancellation = resolveCancellation(rawSubscription);
    const trial = resolveTrial(rawSubscription);
    const frequency = resolveFrequency(rawSubscription);
    const product = resolveProduct(rawSubscription, config);
    const expires = resolveExpires(rawSubscription);
    const startDate = resolveStartDate(rawSubscription);
    const price = resolvePrice(product.id, frequency, config);

    // Parse custom_id for uid and orderId
    const customData = parseCustomId(rawSubscription.custom_id);

    const now = powertools.timestamp(new Date(), { output: 'string' });
    const nowUNIX = powertools.timestamp(now, { output: 'unix' });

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
        price: price,
        startDate: startDate,
        updatedBy: {
          event: {
            name: options.eventName || null,
            id: options.eventId || null,
          },
          date: {
            timestamp: now,
            timestampUNIX: nowUNIX,
          },
        },
      },
    };
  },

  /**
   * Transform a raw PayPal one-time payment resource into a unified shape
   *
   * @param {object} rawResource - Raw PayPal resource (capture, order, etc.)
   * @param {object} options
   * @returns {object} Unified one-time payment object
   */
  toUnifiedOneTime(rawResource, options) {
    options = options || {};
    const config = options.config || {};

    const now = powertools.timestamp(new Date(), { output: 'string' });
    const nowUNIX = powertools.timestamp(now, { output: 'unix' });

    // Resolve product from purchase_units custom_id (orders) or top-level custom_id (subscriptions)
    const purchaseCustomId = rawResource.purchase_units?.[0]?.custom_id;
    const customData = parseCustomId(purchaseCustomId || rawResource.custom_id);
    const productId = customData.productId;
    const product = resolveProductOneTime(productId, config);
    const price = resolvePrice(productId, 'once', config);

    return {
      product: product,
      status: rawResource.status === 'COMPLETED' ? 'completed' : rawResource.status?.toLowerCase() || 'unknown',
      payment: {
        provider: 'paypal',
        orderId: customData.orderId || null,
        resourceId: rawResource.id || null,
        price: price,
        updatedBy: {
          event: {
            name: options.eventName || null,
            id: options.eventId || null,
          },
          date: {
            timestamp: now,
            timestampUNIX: nowUNIX,
          },
        },
      },
    };
  },

  /**
   * Resolve a PayPal plan ID by interval + amount + TRIAL-cycle presence, the
   * manager's own matching rule. PayPal puts a trial on the PLAN, so a product with
   * trial days has twin plans per interval, and `trial` picks between them.
   *
   * A missing twin throws, never falls back to the trial one: the fix is a manage run.
   * @param {object} product - Product from config
   * @param {string} frequency - 'monthly', 'annually', etc.
   * @param {boolean} [trial=false] - Whether this checkout is taking the trial
   * @param {object} [options.env] - The env object init() reads the secret from (default `process.env`)
   * @returns {Promise<string>} PayPal plan ID
   */
  async resolvePlanId(product, frequency, trial = false, { env = process.env } = {}) {
    if (product.archived) {
      throw new Error(`Product ${product.id} is archived`);
    }

    const paypalProductId = product.paypal?.productId;

    if (!paypalProductId) {
      throw new Error(`No PayPal product ID for ${product.id}`);
    }

    const expectedAmount = product.prices?.[frequency];

    if (!expectedAmount) {
      throw new Error(`No price configured for ${product.id}/${frequency}`);
    }

    // Fetch plans with full details (Prefer header includes billing_cycles in list response)
    // TODO: Paginate — page_size=20 only returns first page. Fine for now (each product has ~2-4 plans in 1:1 model) but will break if a product ever accumulates >20 plans.
    const response = await this.request(`/v1/billing/plans?product_id=${paypalProductId}&page_size=20&total_required=true`, {
      env,
      headers: { 'Prefer': 'return=representation' },
    });
    const plans = response.plans || [];

    // Map frequency to PayPal interval unit
    const intervalUnit = FREQUENCY_TO_INTERVAL[frequency] || 'MONTH';

    // Find matching active plan by interval + amount + trial-cycle presence
    for (const plan of plans) {
      if (plan.status !== 'ACTIVE') {
        continue;
      }

      const cycle = plan.billing_cycles?.find(c => c.tenure_type === 'REGULAR');

      if (!cycle) {
        continue;
      }

      const planInterval = cycle.frequency?.interval_unit;
      const planAmount = parseFloat(cycle.pricing_scheme?.fixed_price?.value || '0');
      const planHasTrial = !!plan.billing_cycles?.find(c => c.tenure_type === 'TRIAL');

      if (planInterval === intervalUnit && planAmount === expectedAmount && planHasTrial === !!trial) {
        return plan.id;
      }
    }

    throw new Error(`No active PayPal plan for ${product.id}/${frequency} at $${expectedAmount} ${trial ? 'with' : 'without'} a trial cycle (product: ${paypalProductId}) — run the manager payment walk to mint it`);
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
   * Used to resolve UID after fetchResource() for events like PAYMENT.SALE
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
   * @returns {Promise<{ amount: string|null, currency: string, reason: string|null }>}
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

      return { amount: null, currency: 'USD', reason: null };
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

    return {
      // v1 spells the amount `total`/`currency`, v2 spells it `value`/`currency_code`
      amount: refund?.amount?.total || refund?.amount?.value || refund?.total_refunded_amount?.value || null,
      currency: refund?.amount?.currency || refund?.amount?.currency_code || 'USD',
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
};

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
    return { field: 'links[rel=up]', found: parseUpLinkId(refund?.links) };
  }

  return { field: null, found: null };
}

/**
 * The id a v2 record points `up` at, read off its HATEOAS links
 *
 * PayPal names a v2 refund's parent capture with a link whose `rel` is `up`, and
 * the id is that URL's last segment — the only back-pointer a v2 refund carries
 * ([#532](https://github.com/Omega-JS-Stack/omega/issues/532)).
 *
 * @param {Array|undefined} links - The record's HATEOAS links
 * @returns {string|null}
 */
function parseUpLinkId(links) {
  const up = (links || []).find((link) => link?.rel === 'up');

  if (!up?.href) {
    return null;
  }

  return up.href.split('/').filter(Boolean).pop() || null;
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
 * Calculate when the current billing period ends based on last payment + interval
 * Used for cancelled subs to determine remaining access time
 *
 * @param {object} raw - Raw PayPal subscription (with _plan attached)
 * @returns {Date|null} Period end date, or null if cannot be calculated
 */
function calculatePeriodEnd(raw) {
  // A TRIAL has no paid period to serve out, so cancelling one ends access NOW
  // (Ian's ruling, 2026-08-15 — we do not keep serving a trial we know will not
  // convert). This is the ONE place the three cancelled-subscription readers
  // below share, so status, cancellation and expiry can never disagree about it.
  if (isInTrial(raw)) {
    return null;
  }

  const lastPayment = raw.billing_info?.last_payment?.time;

  if (!lastPayment) {
    return null;
  }

  const plan = raw._plan;
  const regularCycle = plan?.billing_cycles?.find(c => c.tenure_type === 'REGULAR');

  if (!regularCycle) {
    return null;
  }

  const unit = regularCycle.frequency.interval_unit;
  const count = regularCycle.frequency.interval_count || 1;
  const lastDate = new Date(lastPayment);

  if (unit === 'YEAR') {
    lastDate.setFullYear(lastDate.getFullYear() + count);
  } else if (unit === 'MONTH') {
    lastDate.setMonth(lastDate.getMonth() + count);
  } else if (unit === 'WEEK') {
    lastDate.setDate(lastDate.getDate() + (count * 7));
  } else if (unit === 'DAY') {
    lastDate.setDate(lastDate.getDate() + count);
  }

  return lastDate;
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
      const periodEndStr = powertools.timestamp(periodEnd, { output: 'string' });

      return {
        pending: true,
        date: {
          timestamp: periodEndStr,
          timestampUNIX: powertools.timestamp(periodEndStr, { output: 'unix' }),
        },
      };
    }

    // Period has ended — fully cancelled
    const cancelDate = raw.status_update_time
      ? powertools.timestamp(new Date(raw.status_update_time), { output: 'string' })
      : EPOCH_ZERO;

    return {
      pending: false,
      date: {
        timestamp: cancelDate,
        timestampUNIX: cancelDate !== EPOCH_ZERO
          ? powertools.timestamp(cancelDate, { output: 'unix' })
          : EPOCH_ZERO_UNIX,
      },
    };
  }

  return {
    pending: false,
    date: {
      timestamp: EPOCH_ZERO,
      timestampUNIX: EPOCH_ZERO_UNIX,
    },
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
      expires: { timestamp: EPOCH_ZERO, timestampUNIX: EPOCH_ZERO_UNIX },
    };
  }

  // PayPal doesn't expose exact trial start/end dates on the subscription
  // We can calculate from start_time + trial duration
  const startTime = raw.start_time ? new Date(raw.start_time) : null;

  if (!startTime) {
    return {
      claimed: true,
      expires: { timestamp: EPOCH_ZERO, timestampUNIX: EPOCH_ZERO_UNIX },
    };
  }

  // Calculate trial end based on trial cycle frequency
  const trialFreq = trialCycle.frequency;
  const trialCount = trialCycle.total_cycles || 1;
  const trialEnd = new Date(startTime);

  if (trialFreq?.interval_unit === 'DAY') {
    trialEnd.setDate(trialEnd.getDate() + (trialFreq.interval_count || 1) * trialCount);
  } else if (trialFreq?.interval_unit === 'MONTH') {
    trialEnd.setMonth(trialEnd.getMonth() + (trialFreq.interval_count || 1) * trialCount);
  }

  const trialEndStr = powertools.timestamp(trialEnd, { output: 'string' });

  return {
    claimed: true,
    expires: {
      timestamp: trialEndStr,
      timestampUNIX: powertools.timestamp(trialEndStr, { output: 'unix' }),
    },
  };
}

/**
 * Resolve billing frequency from PayPal subscription
 */
function resolveFrequency(raw) {
  // Try _plan first (fetched separately)
  const plan = raw._plan || {};
  const regularCycle = plan.billing_cycles?.find(c => c.tenure_type === 'REGULAR');

  if (regularCycle?.frequency?.interval_unit) {
    return INTERVAL_TO_FREQUENCY[regularCycle.frequency.interval_unit] || null;
  }

  // Fallback: try inline plan info from ?fields=plan
  const inlinePlan = raw.plan;
  if (inlinePlan?.billing_cycles) {
    const cycle = inlinePlan.billing_cycles.find(c => c.tenure_type === 'REGULAR');
    if (cycle?.frequency?.interval_unit) {
      return INTERVAL_TO_FREQUENCY[cycle.frequency.interval_unit] || null;
    }
  }

  return null;
}

/**
 * Resolve product by matching the PayPal product ID against config products
 * Uses: sub._plan.product_id → match config product.paypal.productId
 * Also checks paypal.legacyProductIds[] for migrated products
 */
function resolveProduct(raw, config) {
  // Get PayPal product ID from the plan (attached during fetchResource)
  const paypalProductId = raw._plan?.product_id || null;

  if (!paypalProductId || !config.payment?.products) {
    return { id: 'basic', name: 'Basic' };
  }

  for (const product of config.payment.products) {
    // Check current product ID
    if (product.paypal?.productId === paypalProductId) {
      return { id: product.id, name: product.name || product.id };
    }

    // Check legacy product IDs (for migrated products)
    if (product.paypal?.legacyProductIds?.includes(paypalProductId)) {
      return { id: product.id, name: product.name || product.id };
    }
  }

  return { id: 'basic', name: 'Basic' };
}

/**
 * Resolve product for one-time payments
 */
function resolveProductOneTime(productId, config) {
  if (!productId || !config.payment?.products) {
    return { id: productId || 'unknown', name: 'Unknown' };
  }

  const product = config.payment.products.find(p => p.id === productId);

  if (!product) {
    return { id: productId, name: productId };
  }

  return { id: product.id, name: product.name || product.id };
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
      const expiresStr = powertools.timestamp(periodEnd, { output: 'string' });

      return {
        timestamp: expiresStr,
        timestampUNIX: powertools.timestamp(expiresStr, { output: 'unix' }),
      };
    }
  }

  // Active subs: PayPal's billing_info.next_billing_time is the closest to "period end"
  const nextBilling = raw.billing_info?.next_billing_time;

  if (!nextBilling) {
    return {
      timestamp: EPOCH_ZERO,
      timestampUNIX: EPOCH_ZERO_UNIX,
    };
  }

  const expiresDate = powertools.timestamp(new Date(nextBilling), { output: 'string' });

  return {
    timestamp: expiresDate,
    timestampUNIX: powertools.timestamp(expiresDate, { output: 'unix' }),
  };
}

/**
 * Resolve subscription start date from PayPal data
 */
function resolveStartDate(raw) {
  const startTime = raw.start_time || raw.create_time;

  if (!startTime) {
    return {
      timestamp: EPOCH_ZERO,
      timestampUNIX: EPOCH_ZERO_UNIX,
    };
  }

  const startDate = powertools.timestamp(new Date(startTime), { output: 'string' });

  return {
    timestamp: startDate,
    timestampUNIX: powertools.timestamp(startDate, { output: 'unix' }),
  };
}

/**
 * Resolve the display price for a product/frequency from config
 */
function resolvePrice(productId, frequency, config) {
  const product = config.payment?.products?.find(p => p.id === productId);

  if (!product || !product.prices) {
    return 0;
  }

  return product.prices[frequency] || 0;
}

module.exports = PayPal;
