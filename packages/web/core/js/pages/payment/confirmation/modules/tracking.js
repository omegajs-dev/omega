// The confirmation page's conversion PIXEL, the browser half of the checkout
// beside the payment webhook (docs/shared/analytics.md, The placement rule). Both
// halves must send the SAME event name and id, or a platform counts two:
//
//   THE DEDUPE ID IS `<canonical>.<order id>`
//
// So a TRIAL checkout fires `trial_start`, NEVER `purchase`. GA4 hears `purchase`
// alone from here: `trial_start` is a GA4 custom event it never deduplicates.
import omega from '@omega.js/web/runtime';
import { toDecimal } from '@omega.js/client/modules/amounts.js';
import { event, getAnalyticsCapabilities } from '__main_assets__/js/libs/analytics.js';
import { FREQUENCIES, ONE_TIME_FREQUENCY } from '../../checkout/modules/state.js';

// What the conversion is worth, as the decimal the services read. A trial charges nothing,
// so it is worth 0 whatever the address says.
function saleValue(state) {
  return state.hasFreeTrial ? 0 : Number(toDecimal(state.unitAmount, state.currency));
}

// Build the canonical items array for the purchase. The redirect's `type` says what
// was bought and outranks the cadence; a URL with no type falls back to FREQUENCIES,
// never to `!!frequency`, since a one-time buy sends `once`.
export function buildItems(state) {
  const isSubscription = state.type
    ? state.type === 'subscription'
    : FREQUENCIES.includes(state.frequency);

  return [{
    item_id: state.productId,
    item_name: state.productName || state.productId,
    item_category: isSubscription ? 'subscription' : 'one-time',
    item_variant: isSubscription ? state.frequency : ONE_TIME_FREQUENCY,
    price: saleValue(state),
    quantity: 1,
  }];
}

// The providers whose row says they collapse two halves on the event id.
function eventIdDedupers() {
  return Object.values(getAnalyticsCapabilities()).filter((row) => row.dedupesOnEventId).map((row) => row.id);
}

// Fire the canonical conversion for this order — see the header for which.
function trackPurchase(state) {
  const canonical = state.hasFreeTrial ? 'trial_start' : 'purchase';

  event(canonical, {
    // The same id the webhook sends, and the key GA4 collapses the two halves on.
    transaction_id: state.orderId,
    value: saleValue(state),
    currency: state.currency,
    items: buildItems(state),
    payment_provider: state.paymentMethod,
    payment_frequency: state.frequency,
    is_trial: state.hasFreeTrial,
  }, {
    // This event's own rule: the purchase half goes to every provider (GA4
    // dedupes it on transaction_id), the trial half only to the providers that
    // dedupe on the event id, since GA4's trial_start is custom and the server's.
    providers: state.hasFreeTrial ? eventIdDedupers() : undefined,
    eventId: `${canonical}.${state.orderId}`,
  });
}

// Track purchase only if the track=true URL param is present
// Removes the param after tracking to prevent duplicates on refresh
// Also stores orderId in omega storage as a backup guard
export function trackPurchaseIfNeeded(state) {
  const urlParams = new URLSearchParams(window.location.search);
  const shouldTrack = urlParams.get('track') === 'true';

  if (!shouldTrack) {
    return;
  }

  // Track the purchase
  trackPurchase(state);

  // Remove 'track' param from URL to prevent re-tracking on refresh
  urlParams.delete('track');
  const newUrl = urlParams.toString()
    ? `${window.location.pathname}?${urlParams.toString()}`
    : window.location.pathname;
  window.history.replaceState({}, document.title, newUrl);

  // Backup: store orderId in storage
  const trackedOrders = omega.storage.get('trackedPurchases', []);
  if (!trackedOrders.includes(state.orderId)) {
    trackedOrders.push(state.orderId);

    // Keep only last 50 orders
    if (trackedOrders.length > 50) {
      trackedOrders.shift();
    }

    omega.storage.set('trackedPurchases', trackedOrders);
  }
}
