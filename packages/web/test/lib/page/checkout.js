/**
 * The page half of the checkout suites: the real page module over the real
 * client, each thing it painted recorded on its way to the screen, and what the
 * buyer has in front of them read back as plain data.
 */
import omega from '@omega.js/web/runtime';
import startPage from '../../../core/js/pages/payment/checkout/index.js';
import { install, told } from './pixels.js';
import { answerAccount, hearPaints } from './recorders.js';

// Each bindings update the checkout published, in order.
const paints = [];

/**
 * Boot the client and start the page on it, as a page load does.
 * @param {object} config - the client's
 * @param {{email: string, password: string}} [buyer] - An account on the client's Auth, signed in before the page starts
 * @returns {Promise<void>} resolves once the page module says it is initialized
 */
export async function boot(config, buyer) {
  // This buyer has no account document written yet
  answerAccount(async () => ({}));
  omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
  install();
  await omega.initialize(config);

  if (buyer) await omega.auth.signInWithEmailAndPassword(buyer.email, buyer.password);

  hearPaints(['checkout', 'order'], (data) => paints.push(data));

  await startPage();
}

/** The page right now: what it painted, its form, its error panel and the funnel events GA4 was told. */
export function look() {
  const $form = document.getElementById('checkout-form');
  const $error = document.getElementById('checkout-error-container');

  return {
    paints,
    form: $form.dataset.formState,
    // Every pay button, both viewports' stacks
    armed: [...$form.querySelectorAll('button[data-payment-method]')].every(($button) => !$button.disabled),
    cadence: $form.querySelector('[name="frequency"]:checked')?.value ?? null,
    error: $error.hidden ? null : $error.querySelector('[data-omega-bind="@text checkout.error.message"]').textContent,
    funnel: Object.fromEntries(told.filter(([provider]) => provider === 'gtag').map(([, , name, params]) => [name, params])),
  };
}
