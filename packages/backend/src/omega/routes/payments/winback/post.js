import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { mergeExisting } from '../../../libraries/existing-doc.js';
import loadProvider from '../../../libraries/load-provider.js';
import { brandCurrency, currencyOf, decimalOf } from '../../../libraries/payment/money.js';
import winback from '../../../libraries/payment/winback.js';
import isTrialing from '../cancel/_is-trialing.js';

/**
 * POST /payments/winback
 * Applies the cancel-flow SAVE OFFER to the authenticated user's live subscription, as
 * a coupon on the next invoice: plan, cadence and renewal date never change.
 *
 * EVERY refusal from the confirmation on carries its own `additional.code`. The client
 * pitches the offer off the ACCOUNT alone, so it reaches states it cannot see, and a
 * refusal it cannot name leaves the customer retrying something that can never succeed.
 * The codes and what each does: docs/backend/payment-system.md § POST /payments/winback.
 */
export default async ({ ctx, user, data }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const confirmed = data.confirmed;

  // Require explicit confirmation
  if (!confirmed) {
    return ctx.respond('Accepting the offer must be confirmed', {
      code: 400,
      additional: { code: 'confirmation-required' },
    });
  }

  // The brand's own offer. A brand that turned it off has no offer to apply, and
  // the client never shows the step — so a call arriving here is a stale page or
  // a hand-rolled request, and it is refused rather than given a default.
  const offer = winback.resolveOffer(ctx.omega.config);

  if (!offer.enabled) {
    ctx.log(`Winback rejected: uid=${uid}, the save offer is disabled for this brand`);
    return ctx.respond('This offer is not available', {
      code: 400,
      additional: { code: 'offer-disabled' },
    });
  }

  const subscription = user.subscription;

  // Require an ACTIVE paid subscription — there is no next cycle to discount on
  // a suspended or already-ended one
  if (!subscription || subscription.status !== 'active' || subscription.product?.id === 'basic') {
    ctx.log(`Winback rejected: uid=${uid}, status=${subscription?.status}, product=${subscription?.product?.id}`);
    return ctx.respond('No active paid subscription found', {
      code: 400,
      additional: { code: 'no-active-subscription' },
    });
  }

  // A TRIAL is never offered this: cancelling a trial ends access immediately
  // and nothing has been paid, so "off your next cycle" is not the offer
  // that state needs. The billing card gates the same way, off the same rule.
  if (isTrialing(subscription)) {
    ctx.log(`Winback rejected: uid=${uid}, subscription is still in its free trial`);
    return ctx.respond('This offer is not available on a free trial', {
      code: 400,
      additional: { code: 'trial-not-eligible' },
    });
  }

  // The offer is made BEFORE the questionnaire, so a subscription already
  // scheduled to end is past it. Undo cancellation is the honest verb there.
  if (subscription.cancellation?.pending === true) {
    ctx.log(`Winback rejected: uid=${uid}, cancellation already pending`);
    return ctx.respond('Your subscription is already scheduled to cancel', {
      code: 400,
      additional: { code: 'cancellation-pending' },
    });
  }

  const provider = subscription.payment?.provider;
  const resourceId = subscription.payment?.resourceId;

  // A paid, active subscription can still carry NO provider details (granted by an
  // admin, imported). There is nothing to send a discount to and no retry adds them, so
  // the billing card retires the offer on this refusal.
  if (!provider || !resourceId) {
    ctx.log(`Winback rejected: uid=${uid}, missing provider=${provider} or resourceId=${resourceId}`);
    return ctx.respond('Subscription payment details not found', {
      code: 400,
      additional: { code: 'missing-payment-details' },
    });
  }

  // A flat offer is a sum in the brand's currency, and a coupon works in its own alone. One
  // in per cent works on any plan
  const billedIn = currencyOf(subscription.payment);
  const soldIn = brandCurrency(ctx.omega.config);

  if (offer.unitAmount > 0 && billedIn !== soldIn) {
    ctx.log(`Winback rejected: uid=${uid}, the plan is billed in ${billedIn} and the flat offer is in ${soldIn}`);
    return ctx.respond(`This offer is not available for a plan billed in ${billedIn}`, {
      code: 400,
      additional: { code: 'currency-changed' },
    });
  }

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, {
      code: 400,
      additional: { code: 'unknown-provider' },
    });
  }

  // The capability gate. A missing export is the provider saying it cannot discount a
  // live subscription at all: the billing card branches on the code, retires the offer
  // and lets the cancel through, rather than retrying it as an outage.
  if (typeof providerModule.applyOffer !== 'function') {
    ctx.log(`Winback not supported: uid=${uid}, provider=${provider}`);
    return ctx.respond('Your payment provider cannot apply this offer. Please use the billing portal to manage your subscription.', {
      code: 400,
      additional: { code: 'not-supported-by-provider' },
    });
  }

  // One claim per subscription, recorded on the order doc. A subscription with no order
  // (created in the provider's dashboard, imported) is refused before dispatch: an offer
  // whose claim cannot be RECORDED could be taken every time the cancel dialog opens.
  const orderId = subscription.payment?.orderId;

  if (!orderId) {
    ctx.log(`Winback rejected: uid=${uid}, the subscription carries no orderId to record the claim on`);
    return ctx.respond('This offer is not available on your subscription. Please use the billing portal to manage your subscription.', {
      code: 400,
      additional: { code: 'offer-not-claimable' },
    });
  }

  const admin = ctx.omega.firebase.admin;
  const orderRef = admin.firestore().doc(`payments-orders/${orderId}`);
  const orderDoc = await orderRef.get();

  // The order doc is the claim's memory, and the client reads only the ACCOUNT, so a past
  // claimant can still be pitched the offer. The code lets the billing card retire it
  // and open the questionnaire instead of arming a retry that can never succeed.
  if (orderDoc.exists && orderDoc.data().requests?.winback) {
    ctx.log(`Winback rejected: uid=${uid}, offer already claimed on payments-orders/${orderId}`);
    return ctx.respond('You have already claimed this offer', {
      code: 400,
      additional: { code: 'offer-already-claimed' },
    });
  }

  // The offer, in the shape every downstream reader already speaks
  const discount = winback.toDiscount(offer, ctx.omega.config);

  try {
    await providerModule.applyOffer({ resourceId, uid, subscription, discount, ctx });
  } catch (e) {
    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to apply the winback offer via ${provider}: uid=${uid}, sub=${resourceId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not apply your discount right now. Please try again shortly.', { code: 500 });
  }

  // Record the claim. This is the offer's whole memory: the refusal above reads
  // it, and it is what an analysis of the experiment counts accepts from.
  await orderRef.set({
    owner: uid,
    requests: {
      winback: {
        discount: discount,
        date: stamp(),
      },
    },
  }, { merge: true });

  ctx.log(`Stored winback claim on payments-orders/${orderId}: code=${discount.code}`);

  // The ACCOUNT's half of the claim, which the billing card reads. EVERY field is written:
  // a percent merging onto a stored amount would be read as the older, wrong number. Only
  // `source` tells it from a checkout code, and `resourceId` is what lets the webhook
  // pipeline clear it once the account's subscription is a different one.
  await mergeExisting(admin.firestore().doc(`users/${uid}`), {
    subscription: {
      discount: {
        valid: true,
        code: discount.code,
        percent: discount.percent || 0,
        unitAmount: discount.unitAmount || 0,
        duration: discount.duration,
        source: 'winback',
        resourceId: resourceId,
      },
    },
  });

  ctx.log(`Stored the applied discount on users/${uid}: code=${discount.code}, sub=${resourceId}`);

  // The ACCEPT is recorded server-side, where the webhook pipeline's events go: the offer
  // is measured against their `subscription-winback` baseline. The client counts shown and
  // declined, which never reach a server at all.
  ctx.analytics.event('payments/winback', {
    code: discount.code,
    percent: discount.percent || null,
    amount: discount.unitAmount ? decimalOf({ unitAmount: discount.unitAmount, currency: billedIn }) : null,
    currency: billedIn,
    duration: discount.duration,
    payment_provider: provider,
    product_id: subscription.product?.id || null,
    payment_frequency: subscription.payment?.frequency || null,
  });

  ctx.log(`Winback offer applied: uid=${uid}, provider=${provider}, sub=${resourceId}, code=${discount.code}, duration=${discount.duration}`);

  return ctx.respond({ success: true, discount: discount });
};
