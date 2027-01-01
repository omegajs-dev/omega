/**
 * The page half of the billing suites: the real section over its real markup
 * with the theme's real Bootstrap, a click delivered as a visitor's is, and what
 * the card shows read back as plain data.
 */
import omega from '@omega.js/web/runtime';
import '../../../themes/bootstrap/_theme.js';
import * as billing from '../../../core/js/pages/dashboard/account/sections/billing.js';
import { signedIn } from './account.js';

// Every dialog and collapse Bootstrap opened or shut, in order: `show:<id>`, `hide:<id>`.
const moves = [];
// How many of them are still moving.
let moving = 0;

for (const kind of ['modal', 'collapse']) {
  document.addEventListener(`show.bs.${kind}`, ({ target }) => { moves.push(`show:${target.id}`); moving += 1; });
  document.addEventListener(`hide.bs.${kind}`, ({ target }) => { moves.push(`hide:${target.id}`); moving += 1; });
  document.addEventListener(`shown.bs.${kind}`, () => { moving -= 1; });
  document.addEventListener(`hidden.bs.${kind}`, () => { moving -= 1; });
}

let account = null;

/** Hand the section an account and the state before it, as the page does on an auth state, at a brand with this `payment` section. */
export async function loadAccount(stored, payment) {
  const last = account && { user: account };
  omega.config.payment = payment;
  account = signedIn(stored);
  await billing.loadData(account, last);
}

/** Boot the section the way the page does: its controls wired, then the account. */
export async function boot(stored, payment) {
  await billing.init();
  await loadAccount(stored, payment);
}

/** The page shows the section: what opens a switch the pricing page asked for. */
export async function show() {
  billing.onShow();
  await settled();
}

/** Once every dialog has stopped moving and the pressed button has its answer. */
export async function settled($button = null) {
  while (moving > 0 || ($button && $button.disabled)) {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
}

/**
 * Click an element, and wait for what it set moving.
 * @param {string} selector - the element
 * @returns {Promise<{stopped: boolean, prevented: boolean}>} whether the click never reached the
 *   document's own listeners, and whether its default action was cancelled
 */
export async function press(selector) {
  const $button = document.querySelector(selector);
  let click = null;
  let reached = false;
  const onWindow = (event) => { click = event; };
  const onDocument = () => { reached = true; };

  window.addEventListener('click', onWindow, true);
  document.addEventListener('click', onDocument);
  $button.click();
  window.removeEventListener('click', onWindow, true);
  document.removeEventListener('click', onDocument);

  await settled($button);
  return { stopped: !reached, prevented: click.defaultPrevented };
}

/**
 * Click the icon inside an element, as a visitor's pointer lands on one.
 * @param {string} selector - the element
 * @returns {Promise<boolean>} whether the icon heard its own click: a listener that stops it on
 *   the way DOWN, in the capture phase, leaves it deaf, and one that waits for the bubble does not
 */
export async function iconHears(selector) {
  const $icon = document.querySelector(`${selector} i`);
  let heard = false;

  $icon.addEventListener('click', () => { heard = true; }, { once: true });
  $icon.click();
  await settled();

  return heard;
}

/** The billing state the bindings hold: what the card renders from, and the gates read. */
export function state() {
  return omega.bindings.getContext().billing;
}

/** Everything a cancel case reads: the state, the dialogs that moved, the questionnaire, its trigger and what the visitor was told. */
export function cancelFlow() {
  const $trigger = document.getElementById('cancel-subscription-trigger-btn');

  return {
    state: state(),
    moves: [...moves],
    questionnaireOpen: document.getElementById('cancel-subscription-accordion').classList.contains('show'),
    toggle: $trigger.getAttribute('data-bs-toggle'),
    expanded: $trigger.getAttribute('aria-expanded'),
    told: [...document.querySelectorAll('body > .alert > span')].map(($text) => $text.textContent),
    discount: account.subscription.discount,
  };
}
