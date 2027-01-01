/**
 * Delete Account Section JavaScript
 */

// Libraries
import { setupDeleteForm, setupKeepForm } from '__main_assets__/js/libs/auth/delete-account.js';

// Initialize delete section, and the notice above all of them that keeps the account
export async function init() {
  if (document.getElementById('delete-account-form')) {
    setupDeleteForm('#delete-account-form');
  }

  // The page's own title takes the focus: the notice goes with its button, whichever section is open
  setupKeepForm({ $next: document.getElementById('account-title') });
}

// Load delete section data (if needed)
export async function loadData() {
  // No specific data to load for delete section
}

// Called when section is shown
export function onShow() {
  // Nothing needed
}
