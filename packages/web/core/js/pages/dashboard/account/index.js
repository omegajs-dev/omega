// Libraries
import * as profileSection from './sections/profile.js';
import * as notificationsSection from './sections/notifications.js';
import * as securitySection from './sections/security.js';
import * as confirmAddressSection from './sections/confirm-address.js';
import * as billingSection from './sections/billing.js';
import * as teamSection from './sections/team.js';
import * as referralsSection from './sections/referrals.js';
import * as apiKeysSection from './sections/api-keys.js';
import * as deleteSection from './sections/delete.js';
import * as dataRequestSection from './sections/data-request.js';
import * as connectionsSection from './sections/connections.js';
import * as refundSection from './sections/refund.js';
import * as ordersSection from './sections/orders.js';
import omega from '@omega.js/web/runtime';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import { getPaymentConfig } from '__main_assets__/js/libs/payment-config.js';
import { event } from '__main_assets__/js/libs/analytics.js';

// Module
export default () => {
  return new Promise(async function (resolve) {
    // Warm the backend the moment the page loads: every section here acts through
    // it, and each click would land on a function that may be cold.
    // Fire-and-forget and unauthenticated: the backend answers a wakeup before it
    // loads a route or authenticates.
    omega.request(WAKEUP_ROUTE, { wakeup: true });

    // Initialize when DOM is ready
    await omega.dom.ready();

    try {
      await initializeAccount();
    } catch (error) {
      omega.sentry.captureException(new Error('Failed to initialize account page', { cause: error }));
    }

    // Resolve after initialization
    return resolve();
  });
};

// Global state
let $navLinks = null;
let $sections = null;

// Config from _config.yml (available instantly, no fetch needed)
const paymentConfig = getPaymentConfig();

// Section modules map
const sectionModules = {
  profile: profileSection,
  notifications: notificationsSection,
  security: securitySection,
  'confirm-address': confirmAddressSection,
  billing: billingSection,
  team: teamSection,
  referrals: referralsSection,
  'api-keys': apiKeysSection,
  delete: deleteSection,
  'data-request': dataRequestSection,
  connections: connectionsSection,
  refund: refundSection,
  orders: ordersSection,
};

// Main initialization
async function initializeAccount() {
  // Get DOM elements
  $navLinks = document.querySelectorAll('#account-nav .nav-link');
  $sections = document.querySelectorAll('.account-section');

  // Initially hide all sections except loading
  hideAllSectionsExceptLoading();

  // Setup navigation
  setupNavigation();

  // Check if delete/data-request hash is present on initial load
  if (window.location.hash === '#delete') {
    showDeleteOption();
  }
  if (window.location.hash === '#data-request') {
    showDataRequestOption();
  }
  if (window.location.hash === '#refund') {
    showRefundOption();
  }

  // Initialize all section modules
  eachSection('start', (section) => section.init?.());

  let isShown = false;

  // Setup auth listener. The page carries NO dev control of its own: to test a
  // subscription state, sign in as a seeded emulator persona from the dev
  // palette. What it shows is what the backend seeded.
  omega.auth.listen(async (state, last) => {
    // What a saved account holds can be seen, and nothing of it pressed or typed in: a save
    // would write its old values over newer ones
    $sections.forEach(($section) => $section.toggleAttribute('inert', state.saved));

    // Each change of the account draws every section anew
    loadAllSectionData(state, last);

    // The page itself opens once, and stays where the person has gone since
    if (isShown) {
      return;
    }

    isShown = true;

    // Hide loading section and show the appropriate section
    hideLoadingSection();

    // Handle initial hash or show default section
    handleHashChange();
  });
}

// Load data for all sections, at the first account and at each change of it. The User IS the
// account: every section reads its stored fields and its getters off the one object. `last` is
// the state heard before, null at the first: by it a section knows somebody else. `saved` says
// that the server has yet to answer, and `stale` that it could not
function loadAllSectionData({ user, saved, stale }, last) {
  // What the brand decides, for the two sections that draw from it
  const configs = {
    billing: paymentConfig,
    connections: omega.config?.connections || {},
  };

  eachSection('draw', (section, name) => section.loadData?.(user, last, configs[name], saved, stale));
}

// Take one step in every section. One that fails, at once or later, is reported, and stops
// neither the others nor the page
function eachSection(verb, step) {
  Object.entries(sectionModules).forEach(async ([name, section]) => {
    try {
      await step(section, name);
    } catch (error) {
      omega.sentry.captureException(new Error(`Failed to ${verb} the account section: ${name}`, { cause: error }));
    }
  });
}

// Setup navigation between sections
function setupNavigation() {
  // Add click listeners to nav links
  $navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();

      // The hash alone opens the section, so each click shows and counts it once
      window.location.hash = link.dataset.section;
    });
  });

  // Setup mobile dropdown navigation
  const $mobileNavSelect = document.getElementById('mobile-nav-select');
  if ($mobileNavSelect) {
    $mobileNavSelect.addEventListener('change', (e) => {
      window.location.hash = e.target.value;
    });
  }

  // Listen for hash changes
  window.addEventListener('hashchange', handleHashChange);
}

// Handle hash changes
function handleHashChange() {
  const hash = window.location.hash.slice(1);

  // Show hidden nav items based on hash
  if (hash === 'delete') {
    showDeleteOption();
  }
  if (hash === 'data-request') {
    showDataRequestOption();
  }
  if (hash === 'refund') {
    showRefundOption();
  }

  if (hash) {
    // Check if the section exists
    const $targetSection = document.getElementById(`${hash}-section`);
    if ($targetSection) {
      showSection(hash);
    } else {
      // Section doesn't exist, default to profile
      console.warn(`Section "${hash}" not found, defaulting to profile`);
      omega.sentry.captureException(new Error(`Invalid account section hash: ${hash}`));

      // The new hash opens it by itself (the hashchange listener), so it is shown and counted once
      window.location.hash = '#profile';
    }
  } else {
    // No hash, show profile by default
    showSection('profile');
  }
}

// Show delete option in navigation
function showDeleteOption() {
  // Show desktop nav item
  const $deleteNavItem = document.getElementById('delete-nav-item');
  if ($deleteNavItem) {
    $deleteNavItem.classList.remove('d-none');
  }

  // Add mobile dropdown option if not exists
  const $mobileNavSelect = document.getElementById('mobile-nav-select');
  if ($mobileNavSelect) {
    const deleteOption = $mobileNavSelect.querySelector('option[value="delete"]');
    if (!deleteOption) {
      const option = document.createElement('option');
      option.value = 'delete';
      option.textContent = 'Delete Account';
      option.className = 'text-danger';
      $mobileNavSelect.appendChild(option);
    }
  }
}

// Show data request option in navigation
function showDataRequestOption() {
  // Show desktop nav item
  const $dataRequestNavItem = document.getElementById('data-request-nav-item');
  if ($dataRequestNavItem) {
    $dataRequestNavItem.classList.remove('d-none');
  }

  // Add mobile dropdown option if not exists
  const $mobileNavSelect = document.getElementById('mobile-nav-select');
  if ($mobileNavSelect) {
    const dataRequestOption = $mobileNavSelect.querySelector('option[value="data-request"]');
    if (!dataRequestOption) {
      const option = document.createElement('option');
      option.value = 'data-request';
      option.textContent = 'Data Request';
      $mobileNavSelect.appendChild(option);
    }
  }
}

// Show refund option in navigation
function showRefundOption() {
  // Show desktop nav item
  const $refundNavItem = document.getElementById('refund-nav-item');
  if ($refundNavItem) {
    $refundNavItem.classList.remove('d-none');
  }

  // Add mobile dropdown option if not exists
  const $mobileNavSelect = document.getElementById('mobile-nav-select');
  if ($mobileNavSelect) {
    const refundOption = $mobileNavSelect.querySelector('option[value="refund"]');
    if (!refundOption) {
      const option = document.createElement('option');
      option.value = 'refund';
      option.textContent = 'Refund';
      $mobileNavSelect.appendChild(option);
    }
  }
}

// Hide all sections except loading
function hideAllSectionsExceptLoading() {
  $sections.forEach(section => {
    if (section.id !== 'loading-section') {
      section.classList.add('d-none');
    }
  });
}

// Hide loading section
function hideLoadingSection() {
  const $loadingSection = document.getElementById('loading-section');
  if ($loadingSection) {
    $loadingSection.classList.add('d-none');
  }
}

// Show specific section
function showSection(sectionId) {
  // Don't show sections while loading
  const $loadingSection = document.getElementById('loading-section');
  if ($loadingSection && !$loadingSection.classList.contains('d-none')) {
    // Still loading, don't switch sections yet
    return;
  }

  // Hide all sections
  $sections.forEach(section => {
    section.classList.add('d-none');
  });

  // Show selected section
  const $targetSection = document.getElementById(`${sectionId}-section`);
  if ($targetSection) {
    $targetSection.classList.remove('d-none');
  }

  // Update nav active state
  $navLinks.forEach(link => {
    const isOpen = link.dataset.section === sectionId;
    link.classList.toggle('active', isOpen);
    // Said by a screen reader too: "false" is the same as none
    link.setAttribute('aria-current', isOpen);
  });

  // Update mobile dropdown to match
  const $mobileNavSelect = document.getElementById('mobile-nav-select');
  if ($mobileNavSelect) {
    $mobileNavSelect.value = sectionId;
  }

  if ($targetSection) {
    showWithAccount(sectionId, $targetSection);
  }
}

// What a section that is shown does once the server's account is there. The page guard has told
// analytics who is here by then, so the view is counted as theirs
async function showWithAccount(sectionId, $section) {
  await omega.auth.getUser();

  trackAccountSectionView(sectionId);

  // It opens dialogs and asks for more of the person, who can be on another section by now
  if (!$section.classList.contains('d-none')) {
    sectionModules[sectionId]?.onShow?.();
  }
}

// Tracking functions
function trackAccountSectionView(sectionId) {
  event('user_section_view', {
    section_name: sectionId
  });
}
