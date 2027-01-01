const fetchFailure = require('../fetch-failure.js');
const fetchService = require('../fetch-service.js');
const assertRefundLinkage = require('../refund-linkage.js');
const { toProduct, productById, unresolvedProduct, resolveCharge, resolveSubscriptionCharge } = require('../products.js');
const { envReader, instanceEnv } = require('../../env.js');
// The one Omega instance, read at call time: this module first loads while
// index.js is still evaluating (a circular require), when its export is not whole yet
const instance = () => require('../../../index.js');
const assertLicensedPayments = require('../license.js');
const { cadenceFor, cadenceOfItemPrice } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const namingResource = require('../naming-resource.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

// The config of each env object, built on its first init()
const cachedConfigs = new WeakMap();

/**
 * Chargebee shared library
 * Provides API helpers, resource fetching, and unified transformations
 */
const Chargebee = {
  /**
   * Initialize or return the Chargebee config
   * API key from CHARGEBEE_API_KEY env; site from payment.providers.chargebee.site in config
   * @param {object} [options]
   * @param {object} [options.env] - The env object the key is read from (default `process.env`)
   * @returns {{ apiKey: string, site: string, baseUrl: string }}
   */
  init({ env = process.env } = {}) {
    // A keyless deploy runs no live payments: asked before the config, and
    // before the cache below can hand one back
    assertLicensedPayments('Chargebee', { env });

    if (cachedConfigs.has(env)) {
      return cachedConfigs.get(env);
    }

    const apiKey = envReader({ env }).get('CHARGEBEE_API_KEY');

    if (!apiKey) {
      throw new Error('CHARGEBEE_API_KEY environment variable is required');
    }

    // The site name is PUBLIC (it is in every Chargebee URL), so config is its
    // one home and this reads it straight
    const site = instance().config?.payment?.providers?.chargebee?.site;

    if (!site) {
      throw new Error('payment.providers.chargebee.site is required in config/omega.json5');
    }

    cachedConfigs.set(env, {
      apiKey,
      site,
      baseUrl: `https://${site}.chargebee.com/api/v2`,
    });

    return cachedConfigs.get(env);
  },

  /**
   * Make an authenticated Chargebee API request
   * Chargebee uses Basic auth (apiKey as username, empty password)
   * POST/PUT bodies use application/x-www-form-urlencoded
   * Responses are JSON wrapped in a type key (e.g., { subscription: {...} })
   *
   * @param {string} endpoint - API path (e.g., '/subscriptions/sub_xxx')
   * @param {object} [options] - { method, body (object to form-encode), headers }
   * @param {object} [options.env] - The env object init() reads the key from (default `process.env`)
   * @returns {Promise<object>} Parsed JSON response
   */
  async request(endpoint, { env = process.env, ...options } = {}) {
    const config = this.init({ env });
    const auth = Buffer.from(`${config.apiKey}:`).toString('base64');

    const fetchOptions = {
      method: options.method || 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        ...options.headers,
      },
    };

    // Encode body as form data for POST/PUT
    if (options.body && typeof options.body === 'object') {
      fetchOptions.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      fetchOptions.body = encodeFormData(options.body);
    } else if (options.body) {
      fetchOptions.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      fetchOptions.body = options.body;
    }

    const response = await fetchService(`${config.baseUrl}${endpoint}`, fetchOptions);

    // 204 No Content
    if (response.status === 204) {
      return {};
    }

    const data = await response.json();

    if (!response.ok) {
      const msg = data.message || data.error_description || JSON.stringify(data);
      const err = new Error(`Chargebee API ${response.status}: ${msg}`);
      err.statusCode = response.status;
      throw err;
    }

    return data;
  },

  /**
   * Fetch the latest resource from Chargebee's API
   * Chargebee's answer is the only trusted source — a lookup that fails throws the
   * classified failure ([../fetch-failure.js](../fetch-failure.js)) instead of
   * degrading to the webhook payload
   *
   * @param {string} resourceType - 'subscription' or 'invoice'
   * @param {string} resourceId - Chargebee resource ID
   * @param {object} context - Additional context ({ ctx }: the ctx's instance names the env)
   * @returns {object} Full Chargebee resource object
   */
  async fetchResource(resourceType, resourceId, context) {
    const env = instanceEnv(context?.ctx?.omega);

    try {
      if (resourceType === 'subscription') {
        const result = await this.request(`/subscriptions/${resourceId}`, { env });
        return result.subscription || result;
      }

      if (resourceType === 'invoice') {
        const result = await this.request(`/invoices/${resourceId}`, { env });
        return result.invoice || result;
      }

      throw new Error(`Unknown resource type: ${resourceType}`);
    } catch (e) {
      throw fetchFailure(e, { provider: 'chargebee', fn: 'fetchResource', resourceType, resourceId });
    }
  },

  /**
   * Resolve UID from a Chargebee hosted page's pass_thru_content
   * Searches recent hosted pages for one whose subscription matches the given resourceId
   *
   * @param {string} resourceId - Chargebee subscription ID to match
   * @param {object} ctx - Assistant instance for logging
   * @returns {Promise<{ uid: string, orderId: string }|null>}
   */
  async resolveUidFromHostedPage(resourceId, ctx) {
    try {
      const result = await this.request('/hosted_pages?limit=25&sort_by[desc]=created_at', { env: instanceEnv(ctx.omega) });
      const pages = result?.list || [];

      for (const entry of pages) {
        const hp = entry.hosted_page;

        // Match by subscription ID in the hosted page content
        if (hp.content?.subscription?.id !== resourceId) {
          continue;
        }

        if (!hp.pass_thru_content) {
          continue;
        }

        try {
          const parsed = typeof hp.pass_thru_content === 'string'
            ? JSON.parse(hp.pass_thru_content)
            : hp.pass_thru_content;

          if (parsed.uid) {
            return { uid: parsed.uid, orderId: parsed.orderId || null };
          }
        } catch (e) {
          // Invalid JSON in pass_thru_content — skip this page, but never silently:
          // a malformed pass_thru is why a checkout's UID went unresolved
          ctx.error(`resolveUidFromHostedPage(): Invalid JSON in pass_thru_content on hosted page ${hp.id || 'unknown'} (skipping): ${redactTextForLog(e.message)}`);
        }
      }

      return null;
    } catch (e) {
      ctx.log(`resolveUidFromHostedPage failed: ${redactTextForLog(e.message)}`);
      return null;
    }
  },

  /**
   * Set meta_data on a Chargebee subscription and its customer via direct API calls
   * Backfills meta_data after resolving UID from pass_thru_content,
   * so future webhooks (renewals, cancellations) can resolve UID directly
   *
   * @param {object} resource - Fetched subscription resource (has .id and .customer_id)
   * @param {object} meta - { uid, orderId } to backfill on the subscription + customer
   * @param {object} [options]
   * @param {object} [options.env] - The env object init() reads the key from (default `process.env`)
   */
  async setMetaData(resource, meta = {}, { env = process.env } = {}) {
    const metaBody = { meta_data: JSON.stringify(meta) };

    // Backfill subscription
    await this.request(`/subscriptions/${resource.id}`, {
      env,
      method: 'POST',
      body: metaBody,
    });

    // Backfill customer
    if (resource.customer_id) {
      await this.request(`/customers/${resource.customer_id}`, {
        env,
        method: 'POST',
        body: metaBody,
      });
    }
  },

  /**
   * Extract the resource a Chargebee webhook envelope carries
   * Identifiers only — the payload never drives state ([../fetch-failure.js](../fetch-failure.js))
   *
   * Chargebee nests it under `content`, keyed by type, and the key varies by event:
   * subscription events carry content.subscription (alongside the invoice + customer
   * of the same event), a non-recurring invoice event carries only content.invoice.
   * Subscription-first is the precedence the webhook parser categorizes on.
   *
   * @param {object} raw - Raw Chargebee webhook payload
   * @returns {object|null}
   */
  extractResource(raw) {
    const content = raw?.content || {};

    return content.subscription || content.invoice || null;
  },

  /**
   * Extract the internal orderId from a Chargebee resource
   * Checks meta_data JSON first (new), then cf_clientorderid (legacy)
   *
   * @param {object} resource - Raw Chargebee resource
   * @returns {string|null}
   */
  getOrderId(resource) {
    const meta = parseMetaData(resource);

    if (meta.orderId) {
      return meta.orderId;
    }

    // Legacy: cf_clientorderid custom field
    return resource.cf_clientorderid || null;
  },

  /**
   * Extract the UID from a Chargebee resource
   * Checks meta_data JSON first (new), then cf_uid (legacy)
   *
   * @param {object} resource - Raw Chargebee resource
   * @returns {string|null}
   */
  getUid(resource) {
    const meta = parseMetaData(resource);

    if (meta.uid) {
      return meta.uid;
    }

    // Legacy: cf_uid custom field
    return resource.cf_uid || null;
  },

  /**
   * What a Chargebee refund actually moved, read back from Chargebee's own record:
   * the credit note, or the transaction for a gateway refund issued without one.
   *
   * The envelope gives the lookup KEY only, never an amount: a forged payload could
   * name any total. The record must link back ([refund-linkage.js](../refund-linkage.js)).
   *
   * @param {object} resource - The resource already fetched from Chargebee (the record the refund must link back to)
   * @param {object} [options] - { raw, resourceType, ctx }
   * @returns {Promise<{ unitAmount: number|null, currency: string|null, reason: string|null }>}
   */
  async getRefundDetails(resource, options = {}) {
    const creditNoteId = options.raw?.content?.credit_note?.id || null;
    const transactionId = creditNoteId ? null : (options.raw?.content?.transaction?.id || null);

    if (!creditNoteId && !transactionId) {
      const message = `chargebee getRefundDetails(): the event carries no credit note id and no transaction id, so Chargebee cannot be asked what came back — the refund is recorded with no amount rather than with the payload's`;

      if (options.ctx?.warn) {
        options.ctx.warn(message);
      } else {
        console.warn(`[@omega.js/backend:payment:chargebee] ${message}`);
      }

      return { unitAmount: null, currency: null, reason: null };
    }

    const refundType = creditNoteId ? 'credit_note' : 'transaction';
    const refundId = creditNoteId || transactionId;
    const endpoint = creditNoteId ? `/credit_notes/${creditNoteId}` : `/transactions/${transactionId}`;

    let record;

    try {
      const result = await this.request(endpoint, { env: instanceEnv(options.ctx?.omega) });
      record = result[refundType] || result;
    } catch (e) {
      throw fetchFailure(e, { provider: 'chargebee', fn: 'getRefundDetails', resourceType: refundType, resourceId: refundId });
    }

    assertRefundLinkage({
      provider: 'chargebee',
      refundType: refundType,
      refundId: refundId,
      resourceType: options.resourceType || 'resource',
      resourceId: resource?.id || null,
      expected: resource?.id || null,
      ctx: options.ctx,
      ...refundLink(record, options.resourceType, resource?.id || null),
    });

    return {
      // A credit note says `total`, a transaction `amount`
      unitAmount: record.total || record.amount || null,
      currency: record.currency_code?.toUpperCase() || null,
      reason: record.reason_code || null,
    };
  },

  /**
   * Whether a charge (its invoice id) was the subscription's first: the invoice Chargebee
   * marks `first_invoice`. Throws when Chargebee cannot answer.
   * @returns {Promise<boolean>}
   */
  async isFirstCharge(subscription, chargeId, { ctx } = {}) {
    const result = await this.request(`/invoices/${chargeId}`, { env: instanceEnv(ctx?.omega) });

    return result.invoice.first_invoice === true;
  },

  /**
   * How a raw Chargebee subscription stands: the two fields of the unified shape that need no
   * product of the config
   * @returns {{ status: string, cancellation: { pending: boolean, date: object } }}
   */
  toStanding(rawSubscription) {
    return { status: resolveStatus(rawSubscription), cancellation: resolveCancellation(rawSubscription) };
  },

  /**
   * The term a raw Chargebee subscription is in, by which a cancel ends it now or on its last day.
   * Chargebee keeps a plan whose payment failed `active` and only counts its open invoice, so
   * `hasPaidTime` says there that the term is not paid.
   * @returns {{ trial: object, expires: object, hasPaidTime: (boolean|undefined) }} The first two as the unified shape has them
   */
  toTerm(rawSubscription) {
    return {
      trial: resolveTrial(rawSubscription),
      expires: resolveExpires(rawSubscription),
      ...(rawSubscription.due_invoices_count > 0 && { hasPaidTime: false }),
    };
  },

  /**
   * Transform a raw Chargebee subscription object into the unified subscription shape
   *
   * @param {object} rawSubscription - Raw Chargebee subscription object
   * @param {object} options
   * @param {object} options.config - @omega.js/backend config (must contain products array)
   * @param {string} options.eventName - Name of the webhook event
   * @param {string} options.eventId - ID of the webhook event
   * @param {object} [options.ctx] - The run's Context, for the line on a price that names no amount
   * @returns {object} Unified subscription object
   */
  toUnifiedSubscription(rawSubscription, options) {
    options = options || {};
    const config = options.config || {};

    const { status, cancellation } = Chargebee.toStanding(rawSubscription);
    const trial = resolveTrial(rawSubscription);
    const frequency = resolveFrequency(rawSubscription);
    const product = resolveProduct(rawSubscription, config);
    const expires = resolveExpires(rawSubscription);
    const startDate = resolveStartDate(rawSubscription);
    const charge = resolveSubscriptionCharge(chargedOn(rawSubscription), { provider: 'chargebee', resourceId: rawSubscription.id, productId: product.id, frequency, config, ctx: options.ctx });

    const meta = parseMetaData(rawSubscription);

    return {
      product: product,
      status: status,
      expires: expires,
      trial: trial,
      cancellation: cancellation,
      payment: {
        provider: 'chargebee',
        orderId: meta.orderId || rawSubscription.cf_clientorderid || null,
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
   * Transform a raw Chargebee one-time payment resource into a unified shape
   * One-time payments come through as non-recurring invoices
   *
   * @param {object} rawResource - Raw Chargebee invoice resource
   * @param {object} options - toUnifiedSubscription()'s, and:
   * @param {object} [options.intent] - The checkout's payments-intents doc, for the list price
   * @returns {object} Unified one-time payment object
   */
  toUnifiedOneTime(rawResource, options) {
    options = options || {};
    const config = options.config || {};

    // Try to resolve product from line items or meta_data
    const meta = parseMetaData(rawResource);
    const productId = meta.productId || null;
    const product = productById(productId, config, { provider: 'chargebee', resourceType: 'invoice', resourceId: rawResource.id });
    const charge = resolveCharge(options.intent, { productId, frequency: 'once', config });

    // Resolve status from invoice status
    let status = 'unknown';
    if (rawResource.status === 'paid') {
      status = 'completed';
    } else if (rawResource.status === 'payment_due' || rawResource.status === 'not_paid') {
      status = 'failed';
    } else if (rawResource.status) {
      status = rawResource.status;
    }

    return {
      product: product,
      status: status,
      payment: {
        provider: 'chargebee',
        orderId: meta.orderId || rawResource.cf_clientorderid || null,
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
   * Build the meta_data JSON string for Chargebee subscriptions
   *
   * @param {string} uid - User's Firebase UID
   * @param {string} orderId - Our internal order ID
   * @param {string} [productId] - Product ID (used for one-time payments)
   * @returns {string} JSON string
   */
  buildMetaData(uid, orderId, productId) {
    const data = { uid, orderId };

    if (productId) {
      data.productId = productId;
    }

    return JSON.stringify(data);
  },
};

/**
 * The back-pointer a Chargebee refund record carries to the resource it credits
 *
 * A record can name both a subscription and its invoices: which one is the answer
 * depends on what the EVENT resolved to ([refund-linkage.js](../refund-linkage.js)).
 *
 * @param {object} record - The fetched credit note or transaction
 * @param {string} resourceType - The event's resource type ('subscription' | 'invoice')
 * @param {string|null} expected - The event's resource id, for the multi-invoice case
 * @returns {{ field: string|null, found: string|null }}
 */
function refundLink(record, resourceType, expected) {
  if (resourceType === 'subscription') {
    return { field: 'subscription_id', found: record.subscription_id || null };
  }

  if (resourceType === 'invoice') {
    if (record.reference_invoice_id) {
      return { field: 'reference_invoice_id', found: record.reference_invoice_id };
    }

    // A refund transaction settles one or more invoices — the event's own counts
    // as the link when it is among them
    const invoices = (record.linked_invoices || []).map((entry) => entry.invoice_id).filter(Boolean);

    return { field: 'linked_invoices', found: invoices.includes(expected) ? expected : (invoices[0] || null) };
  }

  return { field: null, found: null };
}

/**
 * Parse the meta_data JSON from a Chargebee resource
 * Falls back to cf_* custom fields for legacy subscriptions
 *
 * @param {object} resource - Chargebee resource
 * @returns {{ uid: string|null, orderId: string|null, productId: string|null }}
 */
function parseMetaData(resource) {
  if (!resource) {
    return { uid: null, orderId: null, productId: null };
  }

  // Try meta_data JSON (new approach)
  const metaData = resource.meta_data;

  if (metaData) {
    try {
      const parsed = typeof metaData === 'string' ? JSON.parse(metaData) : metaData;
      return {
        uid: parsed.uid || null,
        orderId: parsed.orderId || null,
        productId: parsed.productId || null,
      };
    } catch (e) {
      // Invalid JSON — fall through to legacy, but say so: a malformed meta_data
      // is why a resource's uid/orderId came back empty
      console.error(`[@omega.js/backend:payment:chargebee] parseMetaData(): Invalid JSON in meta_data on ${resource.id || 'unknown'} (falling back to cf_* fields): ${redactTextForLog(e.message)}`);
    }
  }

  // Legacy: cf_* custom fields
  return {
    uid: resource.cf_uid || null,
    orderId: resource.cf_clientorderid || null,
    productId: null,
  };
}

/**
 * Encode an object as application/x-www-form-urlencoded with bracket notation
 * Handles nested objects: { subscription: { plan_id: 'x' } } → subscription[plan_id]=x
 *
 * @param {object} params - Parameters to encode
 * @param {string} [prefix] - Parent key prefix
 * @returns {string} URL-encoded string
 */
function encodeFormData(params, prefix) {
  const parts = [];

  for (const [key, value] of Object.entries(params)) {
    const fullKey = prefix ? `${prefix}[${key}]` : key;

    if (value === null || value === undefined) {
      continue;
    }

    if (isPlainObject(value)) {
      parts.push(encodeFormData(value, fullKey));
    } else if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (typeof value[i] === 'object') {
          parts.push(encodeFormData(value[i], `${fullKey}[${i}]`));
        } else {
          parts.push(`${encodeURIComponent(`${fullKey}[${i}]`)}=${encodeURIComponent(value[i])}`);
        }
      }
    } else {
      parts.push(`${encodeURIComponent(fullKey)}=${encodeURIComponent(value)}`);
    }
  }

  return parts.filter(Boolean).join('&');
}

/**
 * Map Chargebee subscription status to unified status
 * | Chargebee Status | Unified Status |
 * |------------------|----------------|
 * | active           | active         |
 * | in_trial         | active         |
 * | non_renewing     | active         |
 * | future           | active         |
 * | paused           | suspended      |
 * | cancelled        | cancelled      |
 * | transferred      | cancelled      |
 */
function resolveStatus(raw) {
  const status = raw.status;

  if (status === 'active' || status === 'in_trial' || status === 'non_renewing' || status === 'future') {
    return 'active';
  }

  if (status === 'paused') {
    return 'suspended';
  }

  // cancelled, transferred, or anything else
  return 'cancelled';
}

/**
 * Resolve cancellation state from Chargebee subscription
 * non_renewing = pending cancellation (cancel at period end)
 * cancelled + cancelled_at = completed cancellation
 */
function resolveCancellation(raw) {
  // Pending cancellation: non_renewing status
  if (raw.status === 'non_renewing') {
    return {
      pending: true,
      date: resolveExpires(raw),
    };
  }

  // Already cancelled
  if (raw.cancelled_at) {
    return {
      pending: false,
      date: stamp(raw.cancelled_at),
    };
  }

  // No cancellation
  return {
    pending: false,
    date: stamp(0),
  };
}

/**
 * Resolve trial state from Chargebee subscription
 * Uses trial_start/trial_end unix timestamps (same pattern as Stripe)
 */
function resolveTrial(raw) {
  return {
    claimed: !!(raw.trial_start && raw.trial_end),
    expires: stamp(raw.trial_end || 0),
  };
}

/**
 * Resolve billing frequency from Chargebee subscription
 *
 * Items model: read back out of the deterministic item_price_id
 *   e.g., "somiibo-pro-monthly" or "somiibo-pro-monthly-eur" → "monthly"
 *
 * Legacy Plans model: use billing_period_unit
 *   e.g., "month" → "monthly"
 */
function resolveFrequency(raw) {
  const itemPriceId = raw.subscription_items?.[0]?.item_price_id;
  const cadence = itemPriceId ? cadenceOfItemPrice(itemPriceId) : null;

  if (cadence) {
    return cadence;
  }

  // Legacy Plans model: use billing_period_unit
  const unit = raw.billing_period_unit;

  if (!unit) {
    return null;
  }

  return namingResource({ provider: 'chargebee', resourceType: 'subscription', resourceId: raw.id }, () => cadenceFor(unit));
}

/**
 * What the subscription charges, a whole number as Chargebee counts it too: its item's
 * price, or an old plan's own
 */
function chargedOn(raw) {
  return {
    unitAmount: raw.subscription_items?.[0]?.unit_price ?? raw.plan_unit_price,
    currency: raw.currency_code,
  };
}

/**
 * Resolve product by matching Chargebee subscription against config products
 *
 * Items model: subscription_items[0].item_price_id starts with product.chargebee.itemId + '-',
 *   and the longest such id wins: "pro-plus-monthly" is "pro-plus", never "pro". A price made
 *   by hand, "pro-monthly-2024", has its product by the same rule
 *
 * Legacy Plans model: plan_id matches product.chargebee.legacyPlanIds[]
 *   e.g., "somiibo-premium-monthly-1" in legacyPlanIds → match
 *
 * No match throws the unresolved-product failure ([../products.js](../products.js))
 */
function resolveProduct(raw, config) {
  const itemPriceId = raw.subscription_items?.[0]?.item_price_id;
  const planId = raw.plan_id;
  const products = config.payment?.products || [];

  // Items model takes priority: check all products first
  if (itemPriceId) {
    const [product] = products
      .filter(({ chargebee }) => chargebee?.itemId && itemPriceId.startsWith(`${chargebee.itemId}-`))
      .sort((a, b) => b.chargebee.itemId.length - a.chargebee.itemId.length);

    if (product) {
      return toProduct(product);
    }
  }

  // Legacy Plans model, the fallback
  if (planId) {
    for (const product of products) {
      if (product.chargebee?.legacyPlanIds?.includes(planId)) {
        return toProduct(product);
      }
    }
  }

  throw unresolvedProduct({ provider: 'chargebee', resourceType: 'subscription', resourceId: raw.id, named: itemPriceId || planId });
}

/**
 * Resolve subscription expiration from Chargebee data
 * Uses current_term_end (unix timestamp). Chargebee names none before the first paid term, so a
 * trial ends with its trial_end, also one set to end (non_renewing) or yet to begin (future).
 * An active plan without its term gets no day: that is a hole in the data, never a trial.
 */
function resolveExpires(raw) {
  if (raw.status === 'in_trial') {
    return stamp(raw.trial_end || 0);
  }

  const mayBeATrial = raw.status === 'non_renewing' || raw.status === 'future';

  return stamp(raw.current_term_end || (mayBeATrial && raw.trial_end) || 0);
}

/**
 * Resolve subscription start date from Chargebee data
 * Uses started_at or created_at (unix timestamps)
 */
function resolveStartDate(raw) {
  return stamp(raw.started_at || raw.created_at || 0);
}

module.exports = Chargebee;
