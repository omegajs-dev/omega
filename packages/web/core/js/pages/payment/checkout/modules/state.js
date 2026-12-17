// State management for checkout
// Minimal mutable state -- everything else is derived by buildBindingsState()

import { calculatePrices } from './pricing.js';
import { productPrice } from '__main_assets__/js/libs/payment-config.js';
import omega from '@omega.js/web/runtime';
import { SUBSCRIPTION_CADENCES } from '@omega.js/client/modules/payment-cadences.js';

// Every billing frequency a subscription sells, in the order the checkout lists them
export const FREQUENCIES = SUBSCRIPTION_CADENCES;

// What a one-time buy bills on: `once` is not a cadence and is deliberately not in
// FREQUENCIES. Every reader downstream still keys on the word (the intent, the
// confirmation URL, the receipt, the purchase pixel), so it is spelled here once.
export const ONE_TIME_FREQUENCY = 'once';

// The third answer a trial-eligibility check can produce, NOT the same as "not
// eligible": the check timed out or failed, so nobody knows. The DISPLAY quotes no
// trial and the full amount, while the intent payload still ASKS for the trial
// (api.js trialForPayload), since the route re-checks.
export const TRIAL_ELIGIBILITY_UNKNOWN = 'unknown';

// Minimal mutable state
export const state = {
  // From config (stored once, never transformed)
  product: null,
  providers: null,
  capabilities: null,

  // User selections
  frequency: 'annually',
  discountCode: null,
  // A code takes off a PERCENT of the price or a flat AMOUNT of money — the
  // server returns one shape or the other, so exactly one of these is ever
  // non-zero
  discountPercent: 0,
  discountAmount: 0,
  // How far the code reaches: 'once' (the first payment only, what every
  // configured code is) vs a duration that rides every renewal
  discountDuration: null,
  // The server's answer: true, false, or TRIAL_ELIGIBILITY_UNKNOWN
  trialEligibility: TRIAL_ELIGIBILITY_UNKNOWN,
  // What the page DISPLAYS, which is only ever a confirmed yes
  trialEligible: false,

  // UI state
  discountUI: { loading: false, success: false, error: false, message: '' },
  error: { show: false, message: '' },
};

// Resolve which provider handles a payment method
export function resolveProvider(paymentMethod) {
  if (paymentMethod === 'card') {
    /* @dev-only:start */
    {
      // The dev palette's card-provider override, a URL param like every
      // other checkout dev control. The read lives INSIDE the block, so
      // production never looks and the literal never reaches a real bundle:
      // a visitor can't point a real checkout at another provider.
      if (omega.isDevelopment()) {
        const forced = new URLSearchParams(window.location.search).get('_dev_cardProvider');
        if (forced) return forced;
      }
    }
    /* @dev-only:end */
  }

  return methodProvider(paymentMethod);
}

// The provider a payment method pays through: a card prefers Stripe and falls
// back to Chargebee
function methodProvider(paymentMethod) {
  if (paymentMethod === 'card') {
    if (state.providers?.stripe?.publishableKey) return 'stripe';
    if (state.providers?.chargebee?.site) return 'chargebee';
    return 'stripe';
  }

  const map = { paypal: 'paypal', crypto: 'coinbase' };
  return map[paymentMethod] || paymentMethod;
}

// Whether the brand switched a provider on: each one's public datum, and
// Coinbase's explicit `enabled` (its only credential is a secret)
const CONFIGURED = {
  stripe: (providers) => !!providers.stripe?.publishableKey,
  chargebee: (providers) => !!providers.chargebee?.site,
  paypal: (providers) => !!providers.paypal?.clientId,
  coinbase: (providers) => providers.coinbase?.enabled === true,
};

/**
 * Which payment methods this checkout can be paid with. What a provider SELLS
 * and whether it takes a $0 charge are its row in the baked capability table,
 * the same rows the backend refuses by, so a button offered is a checkout the
 * intent route accepts.
 *
 * @param {object|null} product - the catalog product being bought
 * @param {boolean} fullyDiscounted - a code leaves nothing to charge today
 * @returns {object} method → offered
 */
export function offeredPaymentMethods(product, fullyDiscounted) {
  const offered = (paymentMethod) => {
    const provider = methodProvider(paymentMethod);

    if (!CONFIGURED[provider]?.(state.providers || {})) return false;

    const capability = state.capabilities[provider];

    if (!capability) {
      throw new Error(`No capability row for payment provider "${provider}" in payment.capabilities`);
    }

    const sells = product?.type === 'one-time' ? capability.oneTime : capability.subscriptions;

    return sells && (!fullyDiscounted || capability.acceptsZeroCharge);
  };

  return {
    card: offered('card'),
    paypal: offered('paypal'),
    applePay: false,
    googlePay: false,
    crypto: offered('crypto'),
  };
}

// The cadences a product sells: only the ones its prices name are asked, so a
// cadence it does not sell is never read
export function getAvailableFrequencies(product) {
  if (!product?.prices) return [];
  return FREQUENCIES.filter(f => Object.prototype.hasOwnProperty.call(product.prices, f) && productPrice(product, f) > 0);
}

// A cadence's price, or null when the product does not sell it
function availablePrice(product, available, frequency) {
  return available.includes(frequency) ? productPrice(product, frequency) : null;
}

/**
 * What this checkout bills on, the ONE place the answer is decided. A one-time buy
 * is `once` OUTRIGHT, whatever the URL says: a cadence on it would reach the
 * confirmation page, which would then poll the account for a plan the purchase
 * never writes.
 *
 * @param {object|null} product - the catalog product being bought
 * @param {string|null} frequencyParam - the URL's `frequency`, if any
 * @returns {string} the frequency this checkout runs on
 */
export function resolveFrequency(product, frequencyParam) {
  if (product?.type !== 'subscription') {
    return ONE_TIME_FREQUENCY;
  }

  const available = getAvailableFrequencies(product);

  if (frequencyParam && FREQUENCIES.includes(frequencyParam) && available.includes(frequencyParam)) {
    return frequencyParam;
  }

  // Longest term (last in FREQUENCIES order: daily < weekly < monthly < annually)
  return available[available.length - 1] || 'annually';
}

// Build the complete bindings state from minimal state
// Returns a fresh object every time -- no mutation of shared references
export function buildBindingsState() {
  const product = state.product;
  const prices = calculatePrices(state);

  const isSubscription = product?.type === 'subscription';
  const hasFreeTrial = isSubscription && state.trialEligible && (product?.trial?.days > 0);
  const cycle = state.frequency;

  // Determine which frequencies are available for this product
  const availableFrequencies = getAvailableFrequencies(product);

  // Only a cadence the product sells is read; one it does not sell binds null
  const monthlyPrice = availablePrice(product, availableFrequencies, 'monthly');
  const annualPrice = availablePrice(product, availableFrequencies, 'annually');
  const weeklyPrice = availablePrice(product, availableFrequencies, 'weekly');
  const dailyPrice = availablePrice(product, availableFrequencies, 'daily');

  // Savings calculation (compare monthly annualized vs annual price)
  const monthlyTotal = monthlyPrice === null ? 0 : monthlyPrice * 12;
  const savingsPercent = monthlyTotal > 0 && annualPrice !== null
    ? Math.round(((monthlyTotal - annualPrice) / monthlyTotal) * 100)
    : 0;

  // Frequency display text map
  const frequencyLabels = { daily: 'daily', weekly: 'weekly', monthly: 'monthly', annually: 'annually' };

  // A discount is in force in EITHER shape. Reading only the percent reported
  // no discount for a flat code, so the receipt showed full price while the
  // backend went on to charge the discounted one.
  const hasDiscount = state.discountPercent > 0 || state.discountAmount > 0;

  // A code that covers the WHOLE price leaves nothing to charge, and a provider
  // whose row refuses a $0 charge is not offered for it. A free TRIAL is never
  // this case: nothing is charged today and the code comes off the first PAID
  // period, so it is read off the trial and the discount, never `prices.total`.
  const fullyDiscounted = hasDiscount && !hasFreeTrial && prices.subtotal > 0 && prices.subtotal - prices.discountAmount <= 0;

  // What this checkout can still be paid with, built before the bindings
  // because the page has to know when the set is EMPTY
  const paymentMethods = offeredPaymentMethods(product, fullyDiscounted);

  // A brand selling through PayPal or crypto alone has NO method left once a code
  // covers the price. The sentence goes on the discount field's own error line,
  // where the code stays removable: the page-level error HIDES the whole checkout
  // (`@hide checkout.error.show`), the discount field included.
  const noMethodsLeft = fullyDiscounted && !Object.values(paymentMethods).some(Boolean);
  const blockedMessage = noMethodsLeft
    ? `Discount code ${state.discountCode} covers the full price, and no payment method here can take a $0.00 charge. Remove the code to continue.`
    : '';

  return {
    checkout: {
      product: {
        name: product?.name || 'Loading...',
        description: product?.description || '',
        isSubscription,
      },
      // Which frequency options to show (driven by product.prices)
      frequencies: {
        daily: availableFrequencies.includes('daily'),
        weekly: availableFrequencies.includes('weekly'),
        monthly: availableFrequencies.includes('monthly'),
        annually: availableFrequencies.includes('annually'),
      },
      pricing: {
        dailyPrice: dailyPrice === null ? null : formatCurrency(dailyPrice),
        weeklyPrice: weeklyPrice === null ? null : formatCurrency(weeklyPrice),
        monthlyPrice: monthlyPrice === null ? null : formatCurrency(monthlyPrice),
        annualMonthlyRate: annualPrice === null ? null : formatCurrency(annualPrice / 12),
        savingsBadge: savingsPercent > 0 ? `Save ${savingsPercent}%` : '',
        showSavingsBadge: savingsPercent > 0,
        // calculatePrices() prices the checkout's own cadence, or `once` for a
        // one-time buy, so its subtotal is the list price either way
        frequencyPaymentText: isSubscription
          ? `${formatCurrency(prices.subtotal)} ${frequencyLabels[cycle] || cycle}`
          : `${formatCurrency(prices.subtotal)} one-time`,
        subtotal: formatCurrency(prices.subtotal),
      },
      discount: {
        hasDiscount: hasDiscount,
        // What the receipt row's parenthetical says. A percent names itself;
        // a flat code names ITSELF, because "Discount ($10.00) −$10.00" says
        // the same number twice.
        label: state.discountPercent > 0 ? `${state.discountPercent}%` : (state.discountCode || ''),
        amount: prices.discountAmount.toFixed(2),
        loading: state.discountUI.loading,
        // A code the server accepted, that this brand can then charge nobody
        // with, is not a success the buyer can act on — it reads as the
        // refusal it is, on the one line beside the field it was typed in
        success: state.discountUI.success && !noMethodsLeft,
        error: state.discountUI.error || noMethodsLeft,
        successMessage: state.discountUI.message || 'Discount applied',
        errorMessage: noMethodsLeft ? blockedMessage : (state.discountUI.message || 'Invalid discount code'),
      },
      paymentMethods: paymentMethods,
      error: {
        show: state.error.show,
        message: state.error.message,
      },
    },
    // The half the SERVER decides. Its own bindings root, because the build-config
    // paint publishes `checkout` alone: every spot below keeps its skeleton until
    // trial eligibility has answered, so it is written exactly once.
    order: {
      total: formatCurrency(prices.total),
      totalDueText: `${formatCurrency(prices.total)} due today`,
      showTerms: isSubscription,
      termsText: buildTermsText(product, cycle, hasFreeTrial, prices, hasDiscount),
      trial: {
        show: hasFreeTrial,
        hasFreeTrial: hasFreeTrial && prices.total === 0,
        // The length is the CATALOG's, never a framework constant: a
        // trial the product doesn't sell fails `hasFreeTrial` and the sentence
        // never renders, so there is no number left to invent.
        message: hasFreeTrial ? `Start your ${product.trial.days}-day free trial today!` : '',
        discountAmount: prices.trialDiscountAmount.toFixed(2),
      },
    },
    // The live User, never a copy: `auth` is one bindings key, so a plain
    // object here would replace the User every other `auth.user.*` binding reads
    auth: {
      user: omega.auth.user,
    },
  };
}

// Format a number as currency, or return placeholder. Exported because it is
// the page's ONE money format: the discount module's success message speaks it
// too ("$10.00 off"), rather than growing a second one.
export function formatCurrency(amount) {
  if (amount == null || isNaN(amount)) return '$--';
  return `$${Number(amount).toFixed(2)}`;
}

// Map frequency to renewal period in days
const FREQUENCY_DAYS = { daily: 1, weekly: 7, monthly: 30, annually: 365 };

// Build subscription terms text
function buildTermsText(product, cycle, hasFreeTrial, prices, hasDiscount) {
  if (!product || product.type !== 'subscription') return '';

  const periodAdjectiveMap = { daily: 'daily', weekly: 'weekly', monthly: 'monthly', annually: 'annual' };
  const periodText = periodAdjectiveMap[cycle] || cycle;
  const renewalDate = new Date();
  // Same catalog number the trial message states: the date the first
  // charge lands on is the trial's own length, not a default one.
  const daysToAdd = hasFreeTrial
    ? product.trial.days
    : (FREQUENCY_DAYS[cycle] || 30);
  renewalDate.setDate(renewalDate.getDate() + daysToAdd);

  const formatted = renewalDate.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  // PayPal takes a code too (a discounted first period, charged as the plan's
  // setup fee), so the note says the one thing true of every code: it comes off once.
  const discountNote = hasDiscount ? ' Discount code applies to first payment only.' : '';

  if (hasFreeTrial) {
    // The charge that lands when the trial ends is the FIRST invoice, the one a
    // first-payment code is attached to (the backend's intent/providers/stripe.js).
    // So this line prices it DISCOUNTED and names the renewal price separately.
    const firstCharge = prices.subtotal - prices.discountAmount;
    const renewalNote = firstCharge !== prices.recurring
      ? ` It renews at ${formatCurrency(prices.recurring)} after that.`
      : '';

    return `You won't be charged for your free trial. On ${formatted}, your ${periodText} subscription will start and you'll be charged ${formatCurrency(firstCharge)} plus applicable tax.${renewalNote} Cancel anytime before then.${discountNote}`;
  }

  return `Your ${periodText} subscription will start today and renew on ${formatted} for ${formatCurrency(prices.recurring)} plus applicable tax. Cancel anytime.${discountNote}`;
}
