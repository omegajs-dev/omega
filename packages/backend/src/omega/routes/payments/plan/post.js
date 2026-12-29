import path from 'path';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import loadProvider from '../../../libraries/load-provider.js';
import { brandCurrency, currencyOf } from '../../../libraries/payment/money.js';

/**
 * POST /payments/plan
 * Moves the authenticated user's LIVE subscription to another product and/or billing
 * frequency (docs/backend/payment-system.md § POST /payments/plan). The route writes no
 * subscription state: the provider swaps the price and its webhook drives the pipeline.
 *
 * A switch NEVER grants, resets, or extends a trial: a mid-trial switch keeps the
 * original end date, and each provider's switchPlan() is what preserves it.
 */
export default async ({ ctx, omega, user, data }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const productId = data.productId;
  const frequency = data.frequency;

  // Require explicit confirmation
  if (!data.confirmed) {
    return ctx.respond('Plan change must be confirmed', { code: 400 });
  }

  const subscription = user.subscription;

  // Require an active paid subscription — there is nothing to move otherwise
  if (!subscription || subscription.status !== 'active' || subscription.product?.id === 'basic') {
    ctx.log(`Plan change rejected: uid=${uid}, status=${subscription?.status}, product=${subscription?.product?.id}`);
    return ctx.respond('No active paid subscription found', { code: 400 });
  }

  // A cancellation already in flight is a decision of its own. The providers
  // swap the PRICE, never the schedule, so a switch here would land the caller
  // on a new plan still set to end at period end — silently. Undo the
  // cancellation first; that is the honest button.
  if (subscription.cancellation?.pending === true) {
    ctx.log(`Plan change rejected: uid=${uid}, cancellation pending`);
    return ctx.respond('Your subscription is scheduled to cancel. Undo the cancellation before changing plans.', {
      code: 400,
      additional: { code: 'cancellation-pending' },
    });
  }

  // Validate the target product against the brand's own config — the same
  // resolution the intent route does, over the same products array
  const product = (omega.config.payment?.products || []).find(p => p.id === productId);

  if (!product) {
    ctx.log(`Plan change rejected: uid=${uid}, product "${productId}" not found (available: ${(omega.config.payment?.products || []).map(p => p.id).join(', ')})`);
    return ctx.respond(`Product '${productId}' not found`, { code: 400 });
  }

  const productType = product.type;

  // A subscription can only move to another subscription plan
  if (productType !== 'subscription' || productId === 'basic') {
    ctx.log(`Plan change rejected: uid=${uid}, target product=${productId} is type=${productType}`);
    return ctx.respond(`Product '${productId}' is not a subscription plan`, { code: 400 });
  }

  // The target has to be a plan the brand actually sells at that frequency —
  // catching it here keeps a client-fault input from surfacing as a 500 out of
  // the provider's price lookup
  if (!product.unitAmount?.[frequency]) {
    ctx.log(`Plan change rejected: uid=${uid}, no ${frequency} price for product=${productId}`);
    return ctx.respond(`Product '${productId}' is not sold ${frequency}`, { code: 400 });
  }

  // Same product at the same frequency is a no-op that would still cost a real provider
  // call and webhook. An UNRECORDED current frequency refuses the whole product: a
  // pair comparison would read it as a switch. Never lean on the client's filter here.
  const currentProductId = subscription.product?.id;
  const currentFrequency = subscription.payment?.frequency;

  if (productId === currentProductId && (!currentFrequency || frequency === currentFrequency)) {
    ctx.log(`Plan change rejected: uid=${uid}, already on product=${productId}, frequency=${frequency} (current frequency: ${currentFrequency || 'unrecorded'})`);
    return ctx.respond('You are already on that plan', {
      code: 400,
      additional: { code: 'already-on-plan' },
    });
  }

  const provider = subscription.payment?.provider;
  const resourceId = subscription.payment?.resourceId;

  if (!provider || !resourceId) {
    ctx.log(`Plan change rejected: uid=${uid}, missing provider=${provider} or resourceId=${resourceId}`);
    return ctx.respond('Subscription payment details not found', { code: 400 });
  }

  // Stripe and Chargebee never move a running plan into another currency
  const billedIn = currencyOf(subscription.payment);
  const soldIn = brandCurrency(omega.config);

  if (billedIn !== soldIn) {
    ctx.log(`Plan change rejected: uid=${uid}, the plan is billed in ${billedIn} and the brand sells in ${soldIn}`);
    return ctx.respond(`Your plan is billed in ${billedIn}, and our plans are sold in ${soldIn} now. Cancel your plan, and choose a new one when it has ended.`, {
      code: 400,
      additional: { code: 'currency-changed' },
    });
  }

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  // The capability gate. A missing export is the provider saying it cannot do
  // this at all — a CLIENT fault to be branched on, not an outage to retry, so
  // the code rides the response properties where every 4xx carries its
  // machine-readable half, and the sentence points at the fallback that works.
  if (typeof providerModule.switchPlan !== 'function') {
    ctx.log(`Plan change not supported: uid=${uid}, provider=${provider}`);
    return ctx.respond('Your payment provider cannot change plans here. Please use the billing portal to manage your subscription.', {
      code: 400,
      additional: { code: 'not-supported-by-provider' },
    });
  }

  // Swap the plan via the provider
  try {
    await providerModule.switchPlan({ resourceId, uid, subscription, product, productType, frequency, ctx });
  } catch (e) {
    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to change plan via ${provider}: uid=${uid}, sub=${resourceId}, product=${productId}, frequency=${frequency}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not change your plan right now. Please try again shortly.', { code: 500 });
  }

  ctx.log(`Plan change requested: uid=${uid}, provider=${provider}, sub=${resourceId}, ${currentProductId}/${currentFrequency} → ${productId}/${frequency}`);

  return ctx.respond({ success: true });
};
