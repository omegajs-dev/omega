/**
 * Delete Account Section JavaScript
 */

// Libraries
import { setupDeleteForm } from '__main_assets__/js/libs/auth/delete-account.js';

// Initialize delete section
export async function init() {
  if (document.getElementById('delete-account-form')) {
    setupDeleteForm('#delete-account-form');
  }
}

// Load delete section data (if needed)
export async function loadData() {
  // No specific data to load for delete section
}

// Called when section is shown
export function onShow() {
  // Nothing needed
}
