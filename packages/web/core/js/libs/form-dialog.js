/**
 * A dialog that goes with a form: it edits a record in it, or holds the words sent with it.
 */

import { newestOpening } from '__main_assets__/js/libs/newest-only.js';

/**
 * Close the dialog as soon as its form is emptied. FormManager empties a form when somebody else
 * signs in, so what the dialog holds is the last person's, and a "Save" from there would empty the
 * record it edits. A reset with the dialog shut closes nothing.
 * @param {FormManager} formManager
 * @param {string} dialogId
 * @returns {function(): Function} called as a save begins, answers what closes the dialog at its
 *   end. That does nothing once the dialog was closed meanwhile: another record can be open in it
 */
export function closeWhenEmptied(formManager, dialogId) {
  const close = () => bootstrap.Modal.getInstance(document.getElementById(dialogId))?.hide();
  const beginSave = newestOpening(dialogId);

  formManager.$form.addEventListener('reset', close);

  return () => {
    const isOpen = beginSave();

    return () => {
      if (isOpen()) {
        close();
      }
    };
  };
}
