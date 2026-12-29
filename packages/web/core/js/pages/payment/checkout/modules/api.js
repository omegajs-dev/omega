// API calls for checkout
import fetch from 'wonderful-fetch';
import { getRecaptchaToken } from '../../../../libs/recaptcha.js';
import { currentAttribution } from '@omega.js/client/modules/attribution.js';
import { getTrackingConsent } from '__main_assets__/js/libs/tracking-consent.js';
import omega from '@omega.js/web/runtime';
import { TRIAL_ELIGIBILITY_UNKNOWN } from './state.js';

// Check trial eligibility via backend endpoint. Three answers, never two: a
// check that could not run reports UNKNOWN, which the display and the payload
// read differently (see state.js's TRIAL_ELIGIBILITY_UNKNOWN and
// trialForPayload below).
export async function fetchTrialEligibility() {
  try {
    const response = await omega.request(`/omega/payments/trial-eligibility`, {
      method: 'GET',
    });

    console.log('Trial eligibility:', response);
    return response.eligible === true;
  } catch (e) {
    console.warn('Trial eligibility check failed — the answer is unknown:', e);
    return TRIAL_ELIGIBILITY_UNKNOWN;
  }
}

// Validate a discount code via backend
// `response: 'json'` is load-bearing: wonderful-fetch defaults to 'raw', and a
// raw Response has no `.valid`/`.percent`, so every code read as invalid.
export async function validateDiscountCode(code) {
  const response = await fetch(`${omega.getApiUrl()}/omega/payments/discount`, {
    query: { code },
    response: 'json',
  });

  return response;
}

// What the intent route is ASKED for, not always what the page showed. An UNKNOWN
// answer still asks for the trial: the route re-checks eligibility and silently
// downgrades a buyer who does not qualify, while NOT asking would cost a
// qualifying one their offer over a slow network.
export function trialForPayload(state) {
  if (state.trialEligibility === TRIAL_ELIGIBILITY_UNKNOWN) {
    return state.product?.trial?.days > 0;
  }

  return state.trialEligible;
}

// Create payment intent and return { url }
export async function createPaymentIntent({ state, provider, formData }) {
  // Who pressed, before the wait for Google's answer: the next person can sign in during it
  const { uid } = omega.auth.user;

  // Get reCAPTCHA token
  const recaptchaToken = await getRecaptchaToken('payment_intent');

  // Discount code from form data (validated server-side)
  const discountCode = state.discountCode || '';

  // Supplemental form data (everything except fields we handle explicitly)
  const supplemental = { ...formData };
  delete supplemental.frequency;
  delete supplemental.discount;

  // Build payload
  const payload = {
    provider,
    productId: state.product.id,
    frequency: state.frequency,
    trial: trialForPayload(state),
    // What the visits stored, plus the platform cookies as they stand right now
    attribution: currentAttribution(omega.storage),
    // The tracking consent in effect: the intent doc stores it beside attribution and the
    // order fold copies it, so a conversion knows what the user agreed to. Never the stored
    // answer alone: a visitor who gave none has their region's default, which can be a no.
    trackingConsent: getTrackingConsent(),
    verification: {
      'g-recaptcha-response': recaptchaToken || '',
    },
  };

  // Optional fields
  if (discountCode) {
    payload.discount = discountCode;
  }

  if (Object.keys(supplemental).length > 0) {
    payload.supplemental = supplemental;
  }

  /* @dev-only:start */
  {
    // The dev palette's "Decline next checkout" arm, a URL param like every
    // other checkout dev control — presence is the arm, and it lasts until the
    // palette applies it away. The read lives INSIDE the block, so production
    // never looks and the literal never reaches a real bundle.
    if (omega.isDevelopment() && new URLSearchParams(window.location.search).has('_dev_decline')) {
      payload.simulate = 'decline';
    }
  }
  /* @dev-only:end */

  // Never the payload whole: `supplemental` is what was typed
  console.log('Sending payment intent:', { provider, productId: payload.productId, frequency: payload.frequency, trial: payload.trial });

  // POST to backend (authorized — attaches Firebase ID token)
  const response = await omega.request(`/omega/payments/intent`, {
    method: 'POST',
    uid,
    tries: 1,
    body: payload,
  });

  if (!response.url) {
    throw new Error('No checkout URL returned from server');
  }

  /* @dev-only:start */
  {
    // Which of the cookies this payload sent actually ARRIVED: the route echoes
    // their key names back and nothing else. The dev palette shows the browser's
    // side of the same question.
    console.log('Payment intent match cookies (server received):', response.attribution?.cookies || []);
  }
  /* @dev-only:end */

  // Never the answer whole: whoever holds its payment link is let in
  console.log('Payment intent created:', { id: response.id, orderId: response.orderId });
  return response;
}
