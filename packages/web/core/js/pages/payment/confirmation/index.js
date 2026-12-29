// Payment Confirmation Page
import { state, buildBindingsState } from './modules/state.js';
import { trackPurchaseIfNeeded } from './modules/tracking.js';
import { triggerCelebration } from './modules/celebration.js';
import { verifyPurchase, initialStatus } from './modules/verify.js';
import omega from '@omega.js/web/runtime';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { getCurrency } from '__main_assets__/js/libs/payment-config.js';

const logger = createLogger('confirmation');

/* Test URL
  https://localhost:3000/payment/confirmation?orderId=ORD-TRIAL-123&productId=pro&productName=Pro%20Plan&unitAmount=0&currency=USD&frequency=annually&paymentMethod=stripe&trial=true&track=true
*/

// Module export
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();
    await initializeConfirmation();
    return resolve();
  });
};

// Update UI via bindings (single source of truth)
function updateUI() {
  omega.bindings.update(buildBindingsState());
}

// Initialize confirmation page
async function initializeConfirmation() {
  // Parse URL params into state
  parseUrlParams();

  // Update UI with loaded data
  updateUI();

  // The browser half of the purchase (if the track=true param is present):
  // Meta's and TikTok's retargeting signal, deduped against the webhook's own
  // fire. The revenue TRUTH is the webhook's, always.
  trackPurchaseIfNeeded(state);

  // The redirect is the provider's CLAIM; the webhook grants entitlement, and it
  // lands after the browser does, or never. Hold the page in `processing` until the
  // account itself carries the purchase. One that opened already answered has
  // rendered its receipt above.
  if (state.status === 'processing') {
    // ONE reveal: the update that answers the page is the update that brings
    // the order details with it, and the celebration rides that same flip:
    // numbers arriving seconds before the confetti read as broken.
    state.status = await verifyPurchase(state);
    updateUI();

    if (state.status !== 'confirmed') {
      logger.warn(`Purchase not confirmed against the account state: orderId=${state.orderId}, product=${state.productId}`);
      return;
    }
  }

  // Trigger celebration animation — only for a purchase that really landed
  await triggerCelebration();

  // Nothing waits for the buyer now, so the page asks about notifications (nobody waits for it)
  omega.notifications.ask({ automatic: true });
}

// The currency of the sale. Anybody can type an address, so one that names no
// three-letter code is the brand's own.
function currencyOf(urlParams) {
  const currency = urlParams.get('currency') || '';

  return /^[a-z]{3}$/i.test(currency) ? currency : getCurrency();
}

// The sum of the sale, a whole number in the smallest unit. An address somebody typed
// anything else into names none.
function unitAmountOf(urlParams) {
  const unitAmount = Number(urlParams.get('unitAmount'));

  return Number.isInteger(unitAmount) ? unitAmount : 0;
}

// Parse URL parameters into minimal state
function parseUrlParams() {
  const urlParams = new URLSearchParams(window.location.search);

  state.orderId = urlParams.get('orderId') || '';
  state.productId = urlParams.get('productId') || '';
  state.productName = urlParams.get('productName') || '';
  state.unitAmount = unitAmountOf(urlParams);
  state.currency = currencyOf(urlParams);
  state.type = urlParams.get('type') || '';
  state.frequency = urlParams.get('frequency') || '';
  state.paymentMethod = urlParams.get('paymentMethod') || '';
  state.hasFreeTrial = urlParams.get('trial') === 'true';
  state.status = initialStatus(state);
  state.loaded = true;
}
