// The question why, as the radio buttons of a form: for the plan's cancellation and for a refund.

// Libraries
import { shuffle } from '@omega.js/client/modules/shuffle.js';
import omega from '@omega.js/web/runtime';

/**
 * Draw the reasons to pick from, in an order of their own each time, so that none is picked for
 * its place. The last of the list, "Other", stays the last.
 * @param {HTMLElement|null} $container - what holds them; a layout without it draws none
 * @param {string[]} reasons
 * @param {object} options
 * @param {string} options.name - the radios' name, `cancel_reason` say
 * @param {boolean} [options.isRequired] - whether the form needs an answer
 */
export function drawReasons($container, reasons, { name, isRequired = false }) {
  if (!$container) {
    return;
  }

  const escape = omega.utilities.escapeHTML;
  const id = name.replace('_', '-');

  $container.innerHTML = [...shuffle(reasons.slice(0, -1)), ...reasons.slice(-1)].map((reason, i) => `
    <div class="form-check mb-2">
      <input class="form-check-input" type="radio" name="${name}" id="${id}-${i}" value="${escape(reason)}"${isRequired ? ' required' : ''}>
      <label class="form-check-label" for="${id}-${i}">${escape(reason)}</label>
    </div>
  `).join('');
}
