// Pure pricing calculation -- no side effects, no state mutation

// Resolve price for a frequency. A catalog price is a bare number and nothing
// else: never unwrap an object here, since the config validator refuses one and no
// backend reader would unwrap it.
function resolvePrice(prices, key) {
  return Number(prices?.[key]) || 0;
}

// A discount code comes in one of TWO shapes, and the server returns exactly
// one of them: `discountPercent` (a share of the price) or `discountAmount` (a
// flat sum, `flatDiscount` here — the RETURNED `discountAmount` is the money
// that actually came off, which is what the receipt row prices against).
export function calculatePrices({ product, frequency, discountPercent, discountAmount: flatDiscount, discountDuration, trialEligible }) {
  if (!product) {
    return { subtotal: 0, discountAmount: 0, trialDiscountAmount: 0, total: 0, recurring: 0 };
  }

  const isSubscription = product.type === 'subscription';
  const hasFreeTrial = isSubscription && trialEligible && (product.trial?.days > 0);

  // Base price directly from API product
  let basePrice;
  if (isSubscription) {
    basePrice = resolvePrice(product.prices, frequency);
  } else {
    // `once` is the only one-time key, the one every backend reader takes
    basePrice = resolvePrice(product.prices, 'once');
  }

  const subtotal = basePrice;

  // Both shapes are ONE subtraction from the same subtotal: a percent of it,
  // or a flat sum off it. Clamped to [0, subtotal] so $10 off a $4.99 product
  // is free rather than four cents owed back the other way.
  const raw = discountPercent > 0
    ? (subtotal * discountPercent) / 100
    : (flatDiscount || 0);
  const discountAmount = Math.min(Math.max(raw, 0), subtotal);
  const afterDiscount = subtotal - discountAmount;

  let trialDiscountAmount = 0;
  let total;

  if (hasFreeTrial) {
    // Free trial = $0 due today, but recurring stays
    trialDiscountAmount = afterDiscount;
    total = 0;
  } else {
    total = afterDiscount;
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
    recurring: discountRecurs ? afterDiscount : subtotal,
  };
}
