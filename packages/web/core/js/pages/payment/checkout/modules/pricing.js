// Pure pricing calculation -- no side effects, no state mutation

import { afterDiscount } from '@omega.js/client/modules/amounts.js';
import { productAmount } from '__main_assets__/js/libs/payment-config.js';

// Every sum in and out is a whole number in the smallest unit of the brand's currency.
// The server returns a code in ONE of two shapes, `discountPercent` or a flat
// `discountAmount` (`flatDiscount` here); the RETURNED `discountAmount` is what really
// came off, which the receipt row prices against.
export function calculatePrices({ product, frequency, discountPercent, discountAmount: flatDiscount, discountDuration, trialEligible }) {
  if (!product) {
    return { subtotal: 0, discountAmount: 0, trialDiscountAmount: 0, total: 0, recurring: 0 };
  }

  const isSubscription = product.type === 'subscription';
  const hasFreeTrial = isSubscription && trialEligible && (product.trial?.days > 0);

  // `once` is the only one-time key, the one every backend reader takes
  const subtotal = productAmount(product, isSubscription ? frequency : 'once');

  // The backend's own sum, so the page names what the provider is asked for, and what
  // came off is the rest
  const firstCharge = afterDiscount(subtotal, { percent: discountPercent, unitAmount: flatDiscount });
  const discountAmount = subtotal - firstCharge;

  let trialDiscountAmount = 0;
  let total;

  if (hasFreeTrial) {
    // Free trial = $0 due today, but recurring stays
    trialDiscountAmount = firstCharge;
    total = 0;
  } else {
    total = firstCharge;
  }

  // The code's `duration` decides how far the discount reaches. A `once` code
  // discounts the FIRST charge only, so reducing the recurring line would promise a
  // renewal price nobody honors. An absent duration reads as 'once', the
  // conservative side of a promise.
  const discountRecurs = !!discountDuration && discountDuration !== 'once';

  return {
    subtotal,
    discountAmount,
    trialDiscountAmount,
    total,
    recurring: discountRecurs ? firstCharge : subtotal,
  };
}
