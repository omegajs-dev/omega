/**
 * Cover page example JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';

// Module
export default async () => {
  await omega.dom.ready();

  const formManager = new FormManager(omega, '#cover-form');

  // An example: it says that it was sent, and sends nothing
  formManager.on('submit', () => {
    formManager.showSuccess('Form submitted successfully!');
  });
};
