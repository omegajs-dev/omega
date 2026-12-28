// Payment Checkout Page
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { getProviders, getCapabilities, getProductById } from '__main_assets__/js/libs/payment-config.js';
import { fetchTrialEligibility, createPaymentIntent } from './modules/api.js';
import { state, buildBindingsState, resolveProvider, resolveFrequency, offeredPaymentMethods, TRIAL_ELIGIBILITY_UNKNOWN } from './modules/state.js';
import { applyDiscountCode } from './modules/discount.js';
import { initializeRecaptcha } from '../../../libs/recaptcha.js';
import { trackBeginCheckout, trackAddPaymentInfo } from './modules/tracking.js';
import omega from '@omega.js/web/runtime';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import { REMINDER_DELAYS, COLLECTION, STATUS } from '@omega.js/client/modules/abandoned-cart.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { switchAccount } from '__main_assets__/js/libs/auth/return-url.js';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';

/* @dev-only:start */
// The page's dev controls live in the dev palette, not on the page.
// Both imports are inside the block, so production strips them entirely.
import { registerDevSection } from '__main_assets__/js/core/dev-sections.js';
import { checkoutDevSection } from './modules/dev-section.js';
/* @dev-only:end */

const logger = createLogger('checkout');

// How long the trial spot may hold its skeleton before the page settles on the
// fallback answer. Past this the visitor is told something rather than watching
// a shimmer, and the money line still resolves exactly ONCE
// (docs/web/page-contract.md).
const ELIGIBILITY_TIMEOUT_MS = 8000;

// What the race hands back when the timeout beat the server
const TIMED_OUT = Symbol('trial-eligibility-timeout');

let formManager = null;

// Whether paintOrder() has run. Until it has, the order root has no honest
// value to publish (see updateUI).
let orderPainted = false;

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();
    await initializeCheckout();
    return resolve();
  });
};

// Update UI via bindings (single source of truth). Before the order half has
// landed, this redraws the build-config half ALONE: a shopper switching cadence
// would otherwise see a total that flips when the eligibility answer arrives
// (docs/web/page-contract.md).
function updateUI() {
  if (!orderPainted) {
    paintStatic();
    return;
  }

  omega.bindings.update(buildBindingsState());
}

// Everything the build config already knows: the product, the plan tiles and
// their prices, the frequency radios, the pay buttons. No user data goes into
// it, so it paints before anything is awaited (page-contract.md, rule 1).
function paintStatic() {
  const { checkout } = buildBindingsState();

  omega.bindings.update({ checkout });
}

// The half only the server can answer: the trial spot and the money line. Its
// own bindings root is what kept those skeletons up through the paint above,
// so this writes them ONCE, with the answer already in (page-contract.md, rule 3).
function paintOrder() {
  const { order } = buildBindingsState();

  orderPainted = true;
  omega.bindings.update({ order });
}

// Show fatal error and hide checkout content
function showError(message) {
  state.error = { show: true, message };
  updateUI();
}

// Open the abandoned cart tracker in Firestore, or name the product just opened on the
// one already there (fire-and-forget). Its reminders are the backend's: only a missing
// cart or one a purchase closed starts a new run, so a revisit never restarts them
// (docs/backend/payment-system.md § Abandoned cart reminders).
function trackAbandonedCart(product, state) {
  const user = omega.auth.user;
  if (!user.authenticated) {
    return;
  }

  const uid = user.uid;
  const now = stamp();
  const cart = omega.firestore.doc(`${COLLECTION}/${uid}`);
  const opened = {
    productId: product.id,
    type: product.type,
    frequency: state.frequency || null,
  };

  cart.get()
    .then((snapshot) => {
      const isNewRun = !snapshot.exists() || snapshot.data().status === STATUS.COMPLETED;

      if (!isNewRun) {
        return cart.update({ ...opened, 'metadata.updated': now });
      }

      return cart.set({
        id: uid,
        owner: uid,
        status: STATUS.PENDING,
        ...opened,
        reminderIndex: 0,
        nextReminderAt: now.timestampUNIX + REMINDER_DELAYS[0],
        metadata: { created: now, updated: now },
      });
    })
    .catch((e) => console.warn('Failed to track abandoned cart:', e));
}

// Initialize checkout
async function initializeCheckout() {
  try {
    // Parse URL params
    const urlParams = new URLSearchParams(window.location.search);
    const productId = urlParams.get('product');
    const frequencyParam = urlParams.get('frequency');

    if (!productId) {
      throw new Error('Product ID is missing from URL.');
    }

    // Read payment config from _config.yml (available instantly via omega.config)
    state.providers = getProviders();

    // Find product
    const product = getProductById(productId);
    if (!product) {
      throw new Error(`Product "${productId}" not found.`);
    }
    state.product = product;
    state.capabilities = getCapabilities();

    // Resolve frequency: `once` for a one-time buy, otherwise the URL param if
    // valid and the longest available term if not
    state.frequency = resolveFrequency(product, frequencyParam);

    // Check payment methods are available: the same capability rows the
    // buttons read, so a crypto-only brand on a plan says so
    const hasPaymentMethods = Object.values(offeredPaymentMethods(product, false)).some(Boolean);

    if (!hasPaymentMethods) {
      showError('No payment methods are currently available. Please contact support for assistance.');
      return;
    }

    // Paint everything the build config knows, before a single wait.
    // Nothing below this line is allowed to hold the page's copy hostage.
    paintStatic();

    // Setup form and events: gated, so the pay buttons stay disabled until
    // both async answers are in (page-contract.md, rule 5)
    setupForm();

    // The trial, the price and the pay buttons are each answered once on this page (page-contract.md,
    // rules 3 and 5), so it loads again for somebody else. A sign-out is the page guard's
    omega.auth.listen({ saved: false }, ({ user }, last) => {
      if (last && user.authenticated && last.user.uid !== user.uid) {
        // What the last one typed is no reason to ask whether to leave
        formManager.setDirty(false);
        window.location.reload();
      }
    });

    // Sync radio button to match URL frequency
    formManager.setData({ frequency: state.frequency });

    // Fire-and-forget server warmup. No auth: the backend's middleware answers
    // a wakeup before it authenticates, so this costs nothing on either end
    // (docs/client/index.md § the wakeup ping).
    omega.request(WAKEUP_ROUTE, { wakeup: true });

    // reCAPTCHA loads on its own clock; the page never waits on it
    initializeRecaptcha(omega.config?.captcha?.providers?.recaptcha?.siteKey)
      .catch((error) => console.warn('reCAPTCHA initialization failed:', error))
      .then(() => formManager.resolveGate('recaptcha'));

    // The money line. Only a subscription that SELLS a trial asks the server
    // whether this visitor may take it, and that waits for auth. Everything else
    // has no trial to be eligible for, so its total is build config and paints
    // now.
    const answered = product.type === 'subscription' && product.trial?.days > 0
      ? resolveTrialEligibility(urlParams, product)
      : noTrialToAsk();

    // Two-argument then, deliberately: the rejection handler sees a failed
    // ANSWER only, never a failure inside settleOrder — which has already armed
    // the form by the time it can throw, so the gate is never resolved twice.
    answered.then(() => settleOrder(), (error) => failOrder(error));

    // The load-time tracking wants the signed-in user, which is its own wait —
    // never the money line's.
    omega.auth.getUser().then(() => {
      // Track begin_checkout
      trackBeginCheckout(state);

      // Create/reset abandoned cart tracker (fire-and-forget, authenticated only)
      trackAbandonedCart(product, state);
    });

  } catch (error) {
    console.error('Checkout initialization failed:', error);
    showError(error.message || 'Failed to load checkout. Please refresh the page and try again.');
  }
}

// Finish the order half now that its answer is in. The form arms FIRST, on
// purpose: a paint that throws must never leave a visitor looking at a pay
// button that cannot arm (page-contract.md, rule 5). Both run in the same tick, so
// nothing renders between them.
function settleOrder() {
  formManager.resolveGate('eligibility');
  paintOrder();
}

// The order half never landed at all. Arm the form anyway, then say what
// happened — an error a visitor can act on beats a dead button.
function failOrder(error) {
  formManager.resolveGate('eligibility');
  console.error('Checkout could not price the order:', error);
  showError(error.message || 'Failed to load checkout. Please refresh the page and try again.');
}

// A one-time buy has no trial to be eligible for, so the answer is a known no
// — nothing is asked and nothing waits.
async function noTrialToAsk() {
  state.trialEligibility = false;
  state.trialEligible = false;
}

// Ask the server whether this visitor may trial, bounded by ELIGIBILITY_TIMEOUT_MS.
// A timeout that wins leaves the answer UNKNOWN, which is not the same as "not
// eligible": the display below quotes no trial, and api.js's trialForPayload()
// still asks the intent route for one.
async function resolveTrialEligibility(urlParams, product) {
  let timer;
  const answer = await Promise.race([
    askTrialEligibility(urlParams),
    new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ELIGIBILITY_TIMEOUT_MS); }),
  ]);
  clearTimeout(timer);

  let trialEligibility = answer;

  if (answer === TIMED_OUT) {
    logger.warn(`Trial eligibility did not answer within ${ELIGIBILITY_TIMEOUT_MS}ms — the answer is unknown: no trial is quoted, the intent still asks for one`);
    trialEligibility = TRIAL_ELIGIBILITY_UNKNOWN;
  }

  /* @dev-only:start */
  {
    // The dev palette's trial-eligibility override, a URL param like every
    // other checkout dev control. The read lives INSIDE the block, so
    // production never looks and the literal never reaches a real bundle.
    if (omega.isDevelopment()) {
      const _dev_trialEligible = urlParams.get('_dev_trialEligible');
      if (_dev_trialEligible) {
        trialEligibility = _dev_trialEligible === 'true';
      }
    }
  }
  /* @dev-only:end */

  state.trialEligibility = trialEligibility;

  // Only a CONFIRMED yes is displayed, and only if the product sells a trial:
  // an unknown answer quotes the full amount due today, because rule 3 never
  // shows a price the server has not confirmed.
  state.trialEligible = trialEligibility === true && (product.trial?.days > 0);
}

// The request half of the answer above: the auth wait plus the route call.
async function askTrialEligibility(urlParams) {
  /* @dev-only:start */
  {
    // The slow-backend rehearsal, applied to the ONE wait the page still
    // has: the trial spot and the money line hold their skeletons this long, and
    // a delay past ELIGIBILITY_TIMEOUT_MS rehearses the fallback too.
    const _dev_preDelay = urlParams.get('_dev_preDelay');
    if (_dev_preDelay) {
      const delayMs = parseInt(_dev_preDelay, 10) || 5000;
      logger.warn(`Artificial pre-delay: ${delayMs}ms`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
      logger.warn('Pre-delay complete');
    }
  }
  /* @dev-only:end */

  // Wait until it is known who is signed in before any authorized calls
  await omega.auth.getUser();

  return fetchTrialEligibility();
}

// Setup FormManager and event listeners
function setupForm() {
  formManager = new FormManager(omega, '#checkout-form', {
    autoReady: false,
    allowResubmit: false,
    submittingText: 'Processing...',
    submittedText: 'Redirecting...',
  });

  // Nothing may be paid for until the page knows what it is charging: the
  // trial answer prices the order, and reCAPTCHA is what the intent route
  // verifies. ready() below is held until both land (page-contract.md, rule 5).
  formManager.addGate('eligibility');
  formManager.addGate('recaptcha');

  // Frequency changes
  formManager.on('change', ({ name, value }) => {
    if (name !== 'frequency') return;
    if (!value || value === state.frequency) return;

    state.frequency = value;
    updateUI();
  });

  // Form submission (payment)
  formManager.on('submit', async ({ $submitButton }) => {
    // Fall back to first visible payment button if Enter was pressed without clicking one
    const $btn = $submitButton
      || document.querySelector('#checkout-form button[data-payment-method]:not([hidden])');
    const paymentMethod = $btn?.getAttribute('data-payment-method');
    if (!paymentMethod) {
      throw new Error('Please choose a payment method.');
    }

    // Track payment info
    trackAddPaymentInfo(state, paymentMethod);

    // Resolve provider (card -> stripe/chargebee, paypal -> paypal, etc.)
    const provider = resolveProvider(paymentMethod);

    // Create payment intent and redirect
    const { uid } = omega.auth.user;
    const response = await createPaymentIntent({
      state,
      provider,
      formData: formManager.getData(),
    });

    // An answer for somebody who has left sends nobody to pay: the page loads again for the next one
    if (await isStillHere(uid)) {
      // Clear dirty state so FormManager doesn't trigger "leave site" prompt
      formManager.setDirty(false);

      // Redirect to provider checkout
      window.location.href = response.url;
    }

    // Never resolves -- we're navigating away
    return new Promise(() => {});
  });

  // Discount button
  const $applyDiscountBtn = document.querySelector('[data-action="apply-discount"]');
  const $discountInput = document.getElementById('discount-code');
  if ($applyDiscountBtn) {
    $applyDiscountBtn.addEventListener('click', () => {
      const data = formManager.getData();
      applyDiscountCode(data.discount, updateUI);
    });
  }
  if ($discountInput) {
    $discountInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') {
        return;
      }
      e.preventDefault();
      $applyDiscountBtn?.click();
    });
  }

  // Switch account link
  const $switchAccountLink = document.getElementById('switch-account');
  if ($switchAccountLink) {
    $switchAccountLink.addEventListener('click', (e) => {
      e.preventDefault();
      switchAccount();
    });
  }

  // Help button: the pay-stack capture renders once per viewport, so
  // the id appears twice and getElementById would leave the phone copy dead.
  document.querySelectorAll('#checkout-help-button').forEach(($helpButton) => {
    $helpButton.addEventListener('click', (e) => {
      e.preventDefault();
      omega._chatsy?.open();
    });
  });

  // Set form ready
  formManager.ready();

  /* @dev-only:start */
  // Dev mode: expose debug helpers + hand the palette this page's controls
  if (omega.isDevelopment()) {
    window._checkout = {
      get state() { return JSON.parse(JSON.stringify(state)); },
      get formData() { return formManager.getData(); },
      get bindings() { return buildBindingsState(); },
      resolveProvider: (method) => resolveProvider(method || 'card'),
    };
    // The tag rides INSIDE the format string here — %c styles only what follows
    // it in the first argument, so a separate tag arg would print a literal %c.
    console.log(`%c${logger.tag} window._checkout available`, 'color: #2563EB');

    // The palette renders this when the panel opens, so registering after it
    // booted is fine — it renders as its own section in the panel's extras.
    registerDevSection('checkout', checkoutDevSection);
  }
  /* @dev-only:end */
}
