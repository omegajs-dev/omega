// Has the purchase the redirect claims actually LANDED?
//
// Entitlement is granted by the payment webhook, which arrives AFTER the
// provider has redirected the browser here — usually a second or two later,
// sometimes never (a declined charge, an undelivered webhook in local dev). The
// redirect's URL params are the provider's claim, not proof, so the page waits
// for the account itself before it congratulates anyone.
import omega from '@omega.js/web/runtime';
import { FREQUENCIES } from '../../checkout/modules/state.js';

// How long before pointing the customer at support.
export const VERIFY_TIMEOUT_MS = 30000;

/**
 * Is this a purchase whose landing the account doc can actually prove? Only the
 * cadences checkout sells (`FREQUENCIES`) write account state to wait for; for a
 * one-time purchase the receipt is the whole answer.
 *
 * The product TYPE outranks the cadence: a one-time buy with a wrong frequency
 * would wait to the timeout on a payment that completed. A redirect with no type
 * answers on the cadence alone.
 */
export function isVerifiable(state) {
  if (state?.type && state.type !== 'subscription') {
    return false;
  }

  return FREQUENCIES.includes(state?.frequency);
}

/**
 * The moment the page OPENS in.
 *
 * A purchase the account will carry opens UNSURE: nothing about the order may
 * render until it does, or the receipt sits on screen beside a spinner and
 * reads as broken. One it never carries (a one-time buy the account doc never
 * records) is already answered, so it renders at once.
 *
 * @param {object} state - the confirmation page state (frequency)
 * @returns {'processing'|'confirmed'}
 */
export function initialStatus(state) {
  return isVerifiable(state) ? 'processing' : 'confirmed';
}

/**
 * Does this account carry the purchase that was just made?
 *
 * The account doc is the only purchase state a browser may read — `payments-orders`
 * is admin-only by security rule — and it is exactly what the subscription
 * webhook writes. The plan has to MATCH: a user who already held one plan while
 * buying another must not be confirmed by the plan they walked in with.
 *
 * @param {User|null} user - the account as it landed, or null when there is none
 * @param {string} productId - the plan the redirect says was bought
 */
export function purchaseLanded(user, productId) {
  // No account doc is no ANSWER, never a yes: a null read is never answered
  // with the plan the shopper walked in with
  if (!user) {
    return false;
  }

  if (!user.active) {
    return false;
  }

  return !productId || user.plan === productId;
}

/**
 * Listen to the buyer's account until it carries the purchase, or the time is up. The page
 * follows the record, so nothing is asked again: the account of now is heard first, then each
 * change of it. A saved account and one that could not be read are no answer, whatever plan
 * they name, and the time decides.
 *
 * @param {object} state - the confirmation page state (productId, frequency)
 * @param {object} [options]
 * @param {number} [options.timeoutMs] - how long to wait
 * @returns {Promise<'confirmed'|'timeout'>}
 */
export async function verifyPurchase(state, { timeoutMs = VERIFY_TIMEOUT_MS } = {}) {
  if (!isVerifiable(state)) {
    return 'confirmed';
  }

  let timer;
  let stop;

  const answer = await new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
    stop = omega.auth.listen({ saved: false }, ({ user, stale }) => {
      if (!stale && purchaseLanded(user, state.productId)) {
        resolve('confirmed');
      }
    });
  });

  clearTimeout(timer);
  stop();

  return answer;
}
