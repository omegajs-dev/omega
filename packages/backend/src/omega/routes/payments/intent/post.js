import path from 'path';
import loadProvider from '../../../libraries/load-provider.js';
import OrderId from '../../../libraries/payment/order-id.js';
import recaptcha from '../../../libraries/recaptcha.js';
import { instanceEnv } from '../../../libraries/env.js';
import discountCodes from '../../../libraries/payment/discount-codes.js';
import { brandCurrency } from '../../../libraries/payment/money.js';
import { resolveUnitAmount } from '../../../libraries/payment/products.js';
import registry from '../../../libraries/payment/providers/index.js';
import { hasAuthUser } from '../../../libraries/auth-user.js';
import { updateExisting } from '../../../libraries/existing-doc.js';
import { COLLECTION as CART_COLLECTION } from '@omega.js/client/modules/abandoned-cart.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { buildConfirmationUrl } from './confirmation-url.js';

/**
 * POST /payments/intent
 * Creates a payment intent (e.g., Stripe Checkout Session) for subscription or one-time purchase
 * Requires authentication
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // A purchaser has to BE a user of this project: an auth user AND a user doc. A
  // checkout begun without either ends as a webhook with nowhere to write, so refuse
  // before a provider session exists. The omega-admin-key lane authenticates with no
  // user at all, so this is its only gate.
  const missing = await findMissingPurchaser(admin, user.auth.uid);

  if (missing) {
    ctx.warn(`Checkout refused: uid=${user.auth.uid} has ${missing} in this project — a purchase requires both an auth user and a user doc`);
    return ctx.respond('Your account could not be verified. Please sign out, sign back in, and try again.', { code: 403 });
  }

  // Verify reCAPTCHA (skip during automated tests). Never pre-check the token here:
  // verify() passes a brand with no RECAPTCHA_SECRET_KEY, the key being optional,
  // and an empty-token 403 ahead of it would reject all of that brand's checkouts.
  if (!ctx.isTesting()) {
    const recaptchaToken = data.verification?.['g-recaptcha-response'];
    const recaptchaValid = await recaptcha.verify(recaptchaToken, { env: instanceEnv(omega), ctx });
    if (!recaptchaValid) {
      return ctx.respond('Request could not be verified', { code: 403 });
    }
  }

  const uid = user.auth.uid;
  const provider = data.provider;
  const productId = data.productId;
  const attribution = data.attribution;
  const trackingConsent = data.trackingConsent;
  const discount = data.discount;
  const supplemental = data.supplemental;
  const simulate = data.simulate;
  let trial = data.trial;
  let frequency = data.frequency;

  ctx.log(`Intent request: uid=${uid}, provider=${provider}, product=${productId}, frequency=${frequency}, trial=${trial}, simulate=${simulate || 'none'}`);

  // Validate product exists in config
  const product = (omega.config.payment?.products || []).find(p => p.id === productId);
  if (!product) {
    ctx.log(`Product "${productId}" not found (available: ${(omega.config.payment?.products || []).map(p => p.id).join(', ')})`);
    return ctx.respond(`Product '${productId}' not found`, { code: 400 });
  }

  const productType = product.type;

  ctx.log(`Product resolved: id=${product.id}, name=${product.name}, type=${productType}, trialDays=${product.trial?.days || 'none'}`);

  // The provider gate: what a provider sells is its registry row's answer,
  // refused here before an order id is minted or a provider module runs
  const capability = registry.paymentProvider(provider);

  if (!capability) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  if (!(productType === 'subscription' ? capability.subscriptions : capability.oneTime)) {
    ctx.log(`Checkout refused: provider=${provider} does not sell type=${productType}`);
    return ctx.respond(`${capability.name} cannot sell ${productType === 'subscription' ? 'a subscription' : 'a one-time purchase'}. Choose another payment method.`, { code: 400 });
  }

  // Subscription-specific guards
  if (productType === 'subscription') {
    // Require frequency for subscriptions
    if (!frequency) {
      return ctx.respond('Frequency is required for subscription products', { code: 400 });
    }

    // Block checkout unless user has no subscription or is fully cancelled
    const subProductId = user.subscription?.product?.id || 'basic';
    const subStatus = user.subscription?.status;
    if (subProductId !== 'basic' && subStatus !== 'cancelled') {
      ctx.log(`User ${uid} has existing subscription: product=${subProductId}, status=${subStatus}, resourceId=${user.subscription.payment?.resourceId}`);
      return ctx.respond('You already have a subscription. Please cancel your existing subscription before purchasing a new one.', { code: 400 });
    }

    // A provider with no trials sells the plan without one, downgraded the
    // same silent way an ineligible buyer is below
    if (trial && !capability.trials) {
      ctx.log(`Provider ${provider} offers no trials, continuing without trial`);
      trial = false;
    }

    // Resolve trial eligibility: if requested but user has subscription history, silently downgrade
    if (trial) {
      const historySnapshot = await admin.firestore()
        .collection('payments-orders')
        .where('owner', '==', uid)
        .where('type', '==', 'subscription')
        .limit(1)
        .get();

      if (!historySnapshot.empty) {
        ctx.log(`User ${uid} not eligible for trial (has subscription history), continuing without trial`);
        trial = false;
      }
    }
  } else {
    // Written here, never taken from the caller: an `annually` asked for on a one-time
    // product would reach the intent doc, the provider call and the confirmation URL
    trial = false;
    frequency = 'once';
  }

  // Validate discount code (if provided)
  let resolvedDiscount = null;
  if (discount) {
    const discountResult = discountCodes.validate(discount, user);
    if (!discountResult.valid) {
      return ctx.respond(`Invalid discount code: ${discount}`, { code: 400 });
    }
    resolvedDiscount = discountResult;
    ctx.log(`Discount validated: code=${resolvedDiscount.code}, percent=${resolvedDiscount.percent}, unitAmount=${resolvedDiscount.unitAmount}, duration=${resolvedDiscount.duration}`);
  }

  const currency = brandCurrency(omega.config);

  // Mint the order id against the intents that already exist. The id keys the
  // intent doc written below, so an unchecked repeat would overwrite another
  // customer's checkout.
  const orderId = await OrderId.mint({ admin, ctx });

  ctx.log(`Generated orderId=${orderId}`);

  // Build redirect URLs
  const confirmationUrl = buildConfirmationUrl(omega.project.websiteUrl, { product, productId, productType, frequency, provider, trial, orderId, discount: resolvedDiscount, currency });
  const cancelUrl = buildCancelUrl(omega.project.websiteUrl, { productId, frequency });

  // Every registry row has an intent module (provider-registry.test.js), so a
  // load that throws here is a framework bug, never the caller's
  const providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);

  const now = stamp();

  // The intent is written whole BEFORE the provider is called: the call can set off
  // the webhook, and the pipeline folds this doc's checkout context onto the order.
  // Keyed by orderId for consistent lookup with payments-orders.
  const intentRef = admin.firestore().doc(`payments-intents/${orderId}`);
  const created = await intentRef.set({
    id: orderId,
    provider: provider,
    owner: uid,
    status: 'pending',
    productId: productId,
    type: productType,
    frequency: frequency,
    // The list price at the moment of the sale: the order of a thing bought once takes both
    // from here, since what PayPal and Coinbase answer has the code off already
    unitAmount: resolveUnitAmount(productId, frequency, omega.config),
    currency: currency,
    trial: trial,
    attribution: attribution,
    trackingConsent: trackingConsent,
    // The CUSTOMER's request context: the webhook that completes the order comes
    // from the provider's servers, so this is the one moment the backend hears
    // their browser. Meta and TikTok match a server conversion on this pair, and
    // the order fold copies it off the intent.
    request: {
      ip: ctx.request.geolocation?.ip || null,
      userAgent: ctx.request.client?.userAgent || null,
    },
    discount: resolvedDiscount,
    supplemental: supplemental,
    metadata: {
      created: now,
    },
  });

  ctx.log(`Saved payments-intents/${orderId}: uid=${uid}, product=${productId}, type=${productType}, frequency=${frequency}, trial=${trial}`);

  // Create the intent via the provider
  let result;
  try {
    result = await providerModule.createIntent({
      uid,
      orderId,
      product,
      productId,
      frequency,
      trial,
      discount: resolvedDiscount,
      simulate,
      confirmationUrl,
      cancelUrl,
      ctx,
    });
  } catch (e) {
    await discardIntent({ intentRef, created, orderId, provider, ctx });

    // A REFUSAL the framework itself wrote is the one thing said out loud: a discount
    // code that covers the whole price, on a provider that cannot charge $0
    // (`chargeableAmount()` in libraries/payment/discount-codes.js codes it 400)
    if (e.code === 400) {
      return ctx.respond(e.message, { code: 400 });
    }

    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to create ${provider} intent: uid=${uid}, product=${productId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not start your checkout right now. Please try again shortly.', { code: 500 });
  }

  ctx.log(`${provider} intent created: id=${result.id}`);

  // Only the provider's own ids are added now, never the status: the webhook may
  // already have completed this intent
  await intentRef.update({
    intentId: result.id,
    raw: result.raw,
  });

  ctx.log(`Updated payments-intents/${orderId}: intentId=${result.id}`);

  // Tell the abandoned-cart sweep this shopper is mid-checkout, so it never mails them
  // about the cart they are paying for: waited for, since a function that has answered may do
  // nothing more. A checkout without the page's cart tracker has no cart, and this must never
  // CREATE one the sweep would then chase.
  const cartPath = `${CART_COLLECTION}/${uid}`;
  await updateExisting(admin.firestore().doc(cartPath), { lastActivityAt: now.timestampUNIX })
    .then((written) => written && ctx.log(`Updated ${cartPath}: lastActivityAt=${now.timestampUNIX}`))
    .catch((e) => ctx.error(`Failed to stamp checkout activity on ${cartPath}: ${e.message}`));

  // Never printed: whoever holds the link can open the checkout. The lines above name its ids
  return ctx.respond({
    id: result.id,
    orderId: orderId,
    url: result.url,
    // What the server RECEIVED to match this conversion with: key NAMES only, never a
    // value. It is the dev palette's only way to see which of the browser's cookies
    // survived the trip, which is where a blocked pixel shows up.
    attribution: {
      cookies: Object.keys(attribution?.cookies || {}),
    },
  }, { log: false });
};

/**
 * Which half of the purchaser is missing, if either
 *
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The authenticated caller's uid
 * @returns {Promise<string|null>} What is missing, phrased for the log line, or null when both exist
 */
async function findMissingPurchaser(admin, uid) {
  // The omega-admin-key lane authenticates with no user token, so there may be no
  // uid to look up at all — getUser('') throws, which would answer a 500 where the
  // whole point is a loud 403
  if (!uid) {
    return 'no auth user';
  }

  if (!await hasAuthUser(admin, uid)) {
    return 'no auth user';
  }

  const userDoc = await admin.firestore().doc(`users/${uid}`).get();

  return userDoc.exists ? null : 'no user doc';
}

/**
 * Remove the intent a failed provider call left with no checkout behind it. A call
 * can fail after its provider fired a webhook, so the delete holds only while the
 * doc is still the route's own write; a doc the pipeline wrote since stands.
 *
 * @param {object} options
 * @param {object} options.intentRef - The payments-intents doc the route wrote
 * @param {object} options.created - The WriteResult of that write
 * @param {string} options.orderId - The order id, for the log line
 * @param {string} options.provider - The provider id, for the log line
 * @param {object} options.ctx - The request's Context
 */
async function discardIntent({ intentRef, created, orderId, provider, ctx }) {
  try {
    await intentRef.delete({ lastUpdateTime: created.writeTime });
    ctx.log(`Deleted payments-intents/${orderId}: the ${provider} call failed`);
  } catch (e) {
    // FAILED_PRECONDITION: the pipeline wrote the doc after the route did
    if (e.code === 9) {
      ctx.warn(`Kept payments-intents/${orderId} after the failed ${provider} call: the webhook pipeline has written it`);
      return;
    }

    ctx.error(`Failed to delete payments-intents/${orderId} after the failed ${provider} call: ${e.message}`);
  }
}

/**
 * Build the cancel/back redirect URL
 */
function buildCancelUrl(baseUrl, { productId, frequency }) {
  const url = new URL('/payment/checkout', baseUrl);
  url.searchParams.set('product', productId);

  if (frequency) {
    url.searchParams.set('frequency', frequency);
  }

  url.searchParams.set('payment', 'cancelled');

  return url.toString();
}
