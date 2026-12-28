/**
 * The page half of the plan-switcher suite: the change-plan modal opened and
 * clicked as a visitor does, and what it shows read back as plain data.
 */
import { press, settled } from './billing.js';
import { errorIn } from './form-error.js';

const byId = (id) => document.getElementById(id);
const words = ($el) => ($el ? $el.textContent.replace(/\s+/g, ' ').trim() : null);
const tooltips = () => [...byId('change-plan-options').querySelectorAll('[data-bs-toggle="tooltip"]')];

// How many times a pick was announced: one click is one change.
let changes = 0;
byId('change-plan-options').addEventListener('change', () => { changes += 1; });

/** Open the modal off the card's own button. */
export function open() {
  return press('#change-plan-btn');
}

/** Move the cadence toggle; answers how many of the tooltips it replaced are still alive. */
export function flip(frequency) {
  const replaced = tooltips();

  byId('change-plan-cadence').querySelector(`input[value="${frequency}"]`).click();
  return replaced.filter(($el) => bootstrap.Tooltip.getInstance($el)).length;
}

/** Click one part of one plan's card: its `head`, its `features`, a `tooltip`, or the card's own `padding`. */
export async function clickCard(productId, area) {
  const $card = byId('change-plan-options').querySelector(`input[value="${productId}"] + .omega-plan-card`);
  const $part = {
    head: () => $card.querySelector('.omega-plan-card__head'),
    features: () => $card.querySelector('li'),
    tooltip: () => $card.querySelector('[data-bs-toggle="tooltip"]'),
    padding: () => $card,
  }[area]();

  $part.click();
  await settled();
}

/** Press the dialog's own button, which sends its form. */
export function send() {
  byId('change-plan-form').querySelector('[type="submit"]').click();
}

/** The form's own state, and the error it shows, null without one. */
export function form() {
  return { state: byId('change-plan-form').dataset.formState, error: errorIn('#change-plan-form') };
}

function readCard($option) {
  const $radio = $option.querySelector('input[type="radio"]');
  const $card = $option.querySelector('.omega-plan-card');
  const $features = $option.querySelector('ul');
  // A bullet's own words, the screen-reader copy of its definition lifted out.
  const spoken = ($item) => words($item.querySelector('.visually-hidden'));
  const bullet = ($item) => {
    const $copy = $item.cloneNode(true);
    $copy.querySelectorAll('.visually-hidden').forEach(($el) => $el.remove());
    return words($copy);
  };
  const items = $features ? [...$features.querySelectorAll('li')] : [];

  return {
    productId: $radio.value,
    frequency: $radio.dataset.frequency,
    disabled: $radio.disabled,
    badge: words($option.querySelector('.omega-plan-card__badge')),
    greyed: $card.classList.contains('omega-plan-card--current'),
    price: words($option.querySelector('.omega-plan-card__price')),
    // What the browser itself says names and describes the radio
    named: [...$radio.labels].includes($option.querySelector('.omega-plan-card__head')),
    described: Boolean($features) && $radio.getAttribute('aria-describedby') === $features.id,
    checks: $option.querySelectorAll('.fa-check').length,
    features: items.map(bullet),
    hovers: [...$option.querySelectorAll('[data-bs-title]')].map(($el) => ({ name: words($el), title: $el.dataset.bsTitle, classes: $el.className })),
    spoken: items.map(spoken).filter(Boolean),
  };
}

/** The whole modal right now. */
export function read() {
  const $cadence = byId('change-plan-cadence');
  const $toggle = $cadence.querySelector('.omega-billing-toggle');
  const $picked = document.querySelector('input[name="change_plan_option"]:checked');

  return {
    open: byId('change-plan-modal').classList.contains('show'),
    cards: [...document.querySelectorAll('.omega-plan-option')].map(readCard),
    text: words(byId('change-plan-options')),
    selection: $picked && { productId: $picked.value, frequency: $picked.dataset.frequency },
    changes,
    tooltips: tooltips().filter(($el) => bootstrap.Tooltip.getInstance($el)).length,
    cadence: {
      hidden: $cadence.classList.contains('d-none'),
      label: $toggle && $toggle.getAttribute('aria-label'),
      thumbs: $cadence.querySelectorAll('.omega-segmented__thumb').length,
      segments: [...$cadence.querySelectorAll('input[type="radio"]')].map(($radio) => ({
        frequency: $radio.value,
        checked: $radio.checked,
        label: words($radio.labels[0]),
      })),
    },
    url: `${location.pathname}${location.search}${location.hash}`,
    entries: history.length,
  };
}
