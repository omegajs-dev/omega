/**
 * The search box of the app top bar, drawn where the brand's own top bar data asks for one: it
 * goes to the form's own `action`, with what was typed in the address.
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { addressWithFields } from '__main_assets__/js/libs/form-address.js';

export default function ({ omega }) {
  const $form = document.getElementById('topbar-search-form');

  if (!$form) {
    return;
  }

  const formManager = new FormManager(omega, $form, {
    warnOnUnsavedChanges: false,
  });

  formManager.on('submit', ({ data }) => {
    window.location.href = addressWithFields($form.getAttribute('action'), data);
  });
}
