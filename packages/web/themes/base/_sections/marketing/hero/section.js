/**
 * The example form of the hero (`demo.type` "input" and "form"): it goes to the page the brand
 * named, with what was typed in the address. The presence init calls this once per rendered hero
 * with its root element, so the form works in every theme, and on any page that has one.
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { addressWithFields } from '__main_assets__/js/libs/form-address.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

// Where a form goes that names no page, or one it may not go to
const DEFAULT_REDIRECT = '/dashboard/account';

export default (el, { omega }) => {
  const $form = el.querySelector('#hero-demo-form');
  if (!$form) {
    return;
  }

  const formManager = new FormManager(omega, $form, {
    submittingText: 'Processing...',
  });

  formManager.on('submit', ({ data }) => {
    // What was typed goes along, so there is nothing to ask about on the way out
    formManager.setDirty(false);

    // Zero-trust: whoever can inject markup could write a `javascript:` address here
    const page = omega.utilities.sanitizeURL($form.dataset.redirect) || DEFAULT_REDIRECT;
    window.location.href = addressWithFields(siteUrl(page), data);
  });
};
