/**
 * Admin Create User Page JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';

// State
let formManager = null;

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();

    omega.auth.listen({ once: true }, async (state) => {
      if (!state.user.authenticated) {
        return;
      }

      initForm();
    });

    return resolve();
  });
};

// Initialize FormManager
function initForm() {
  formManager = new FormManager(omega, '#create-user-form', {
    allowResubmit: false,
    submittingText: 'Creating...',
    submittedText: 'Created!',
  });

  formManager.on('validation', ({ data, setError }) => {
    if (data?.user?.password !== data?.user?.confirmPassword) {
      setError('user.confirmPassword', 'Passwords do not match');
    }
  });

  formManager.on('submit', async ({ data }) => {
    const email = data?.user?.email?.trim();
    const password = data?.user?.password;

    // The backend makes it: signing up here would sign this admin out. An account for a
    // person meets the terms and gets its welcome mail at their own first visit
    const { uid } = await omega.request('/omega/admin/users', {
      method: 'POST',
      timeout: 60000,
      body: { kind: 'person', email, password },
    });

    formManager.showSuccess(`User created: ${email} (${uid})`);
  });
}
