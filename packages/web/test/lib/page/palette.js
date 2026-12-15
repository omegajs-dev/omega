/** The page half of the dev palette suites: what the panel holds right now, and the waits a press needs. */
import omega from '@omega.js/web/runtime';

const $ = (selector) => document.querySelector(selector);
const optionsOf = ($select) => [...$select.options].map(({ value, textContent, title, disabled }) => ({ value, label: textContent, title, disabled }));
const buttonNamed = (label) => [...document.querySelectorAll('.omega-devbar button')].find(({ textContent }) => textContent === label);

/** The panel as it stands. */
export function look() {
  const $personas = $('[aria-label="Switch account"]');
  const $storage = $('[aria-label="Storage target"]');
  const $starting = $('.omega-devbar__starting');

  return {
    // The "Signed in as" line: the panel's one readout, and where a failed call reports itself.
    who: $('.omega-devbar__who').textContent,
    persona: $personas.value,
    personas: optionsOf($personas),
    busy: $personas.dataset.busy ?? null,
    resetShown: !buttonNamed('Reset to seed').hidden,
    // The "backend starting" indicator: whether it is on screen, not whether it says so.
    starting: getComputedStyle($starting).display !== 'none',
    startingText: $starting.textContent,
    startingPlace: [...$('.omega-devbar').children].indexOf($starting),
    spinner: Boolean($starting.querySelector('.omega-devbar__spinner')),
    // Every section heading, and every button, in order.
    labels: [...document.querySelectorAll('.omega-devbar__label')].map(({ textContent }) => textContent),
    buttons: [...document.querySelectorAll('.omega-devbar button')].map(({ textContent }) => textContent),
    storageTarget: $storage.value,
    storageOptions: optionsOf($storage),
    stored: omega.storage.get(),
  };
}

/** Resolves once the panel has stopped sliding, so a press lands where it is. */
export async function still() {
  await Promise.all($('.omega-devbar').getAnimations().map(({ finished }) => finished));
}

/** A page section with one button, as a page module would register it. */
export const oneButton = (label) => (doc) => {
  const button = doc.createElement('button');
  button.textContent = label;
  return button;
};
