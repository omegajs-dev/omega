/**
 * Profile Section JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import omega from '@omega.js/web/runtime';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';

let formManager = null;

// Initialize profile section
export function init() {
  setupProfileForm();
}

// Load profile data: at the first account, and at each change of it
export function loadData(account) {
  if (!account.authenticated) {
    return;
  }

  // What a person has typed stays until it is saved. FormManager empties the form for the next
  // one, so it is never somebody else's
  if (!formManager.isDirty()) {
    formManager.setData({
      auth: {
        email: account.email || '',
        uid: account.uid,
      },
      personal: personalFields(account.personal),
    });
    formManager.setDirty(false);
  }

  // Set form to ready state now that data is loaded, and never out of a save that is running
  if (formManager.state === 'initializing') {
    formManager.ready();
  }

  // Update join date
  updateJoinDate();

  // Update role badges
  updateRoleBadges(account);
}

// The stored `personal` part as the form's fields hold it, in their nested names
function personalFields(personal) {
  // Format birthday if it exists
  let birthdayValue = '';
  if (personal?.birthday?.timestamp && personal.birthday.timestampUNIX > 0) {
    const date = new Date(personal.birthday.timestamp);
    // Format as YYYY-MM-DD for HTML date input
    birthdayValue = date.toISOString().split('T')[0];
  }

  // Format phone country code
  let phoneCountryCode = '+1'; // Default to US/Canada
  if (personal?.telephone?.countryCode) {
    phoneCountryCode = `+${personal.telephone.countryCode}`;
  }

  return {
    name: {
      first: personal?.name?.first || '',
      last: personal?.name?.last || '',
    },
    birthday: birthdayValue,
    gender: personal?.gender || '',
    location: {
      country: personal?.location?.country || '',
      region: personal?.location?.region || '',
      city: personal?.location?.city || '',
      street: personal?.location?.street || '',
      postalCode: personal?.location?.postalCode || '',
    },
    telephone: {
      countryCode: phoneCountryCode,
      national: personal?.telephone?.national?.toString() || '',
    },
  };
}

// Setup profile form
function setupProfileForm() {
  formManager = new FormManager(omega, '#profile-form', {
    autoReady: false, // Start in initializing state until data loads
    submittingText: 'Saving...',
  });

  formManager.on('submit', async ({ data }) => {
    const { uid } = omega.auth.user;

    // Update user profile
    await updateUserProfile(data);

    // The fields show what was saved, a phone number without its spaces. The rest of the
    // page has it already: the account is followed. Somebody else's fields are their own
    if (await isStillHere(uid)) {
      formManager.setData({ personal: personalFields(data.personal) });
    }

    // Show success message
    formManager.showSuccess('Profile updated successfully!');
  });
}

// Update user profile
async function updateUserProfile(data) {
  // Data is already in nested format thanks to dot notation!
  // Just need to process special fields

  // The date field's own text; an emptied one is the epoch
  data.personal.birthday = stamp(data.personal.birthday || 0);

  // Parse phone country code (remove + sign)
  if (data.personal?.telephone?.countryCode) {
    data.personal.telephone.countryCode = parseInt(data.personal.telephone.countryCode.replace('+', '')) || 0;
  }

  // Parse phone national number (remove non-digits)
  if (data.personal?.telephone?.national) {
    data.personal.telephone.national = parseInt(data.personal.telephone.national.replace(/\D/g, '')) || 0;
  }

  // Remove auth data from update (shouldn't be updated)
  delete data.auth;

  // Get current user and update Firestore
  const user = omega.auth.user;
  const firestore = omega.firestore;
  const userDocRef = firestore.doc(`users/${user.uid}`);

  // Use merge to only update specified fields
  await userDocRef.set(data, { merge: true });

  console.log('Profile successfully updated in Firestore');
}

// Update join date from the Firebase session: the sign-up time is Firebase's
// own metadata, which neither the stored document nor the User's profile holds
function updateJoinDate() {
  const $joinDate = document.getElementById('profile-join-date');
  if (!$joinDate) {
    return;
  }

  // Get creation time from Firebase user metadata
  const creationTime = omega.firebaseAuth.currentUser?.metadata?.creationTime;

  if (creationTime) {
    const joinDate = new Date(creationTime);
    const formattedDate = joinDate.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });

    $joinDate.textContent = `Member since ${formattedDate}`;
  } else {
    // Fallback if no creation time available
    $joinDate.textContent = 'Member';
  }
}

// Update role badges based on user roles and subscription
function updateRoleBadges(account) {
  const roles = account?.roles || {};
  const subscription = account?.subscription || account?.plan;

  // Map of role to badge ID
  const roleBadgeMap = {
    admin: 'badge-admin',
    developer: 'badge-coder',
    moderator: 'badge-moderator',
    betaTester: 'badge-beta',
    vip: 'badge-vip',
  };

  // Show/hide role badges
  Object.entries(roleBadgeMap).forEach(([role, badgeId]) => {
    const $badge = document.getElementById(badgeId);
    if ($badge) {
      if (roles[role]) {
        $badge.classList.remove('d-none');
      } else {
        $badge.classList.add('d-none');
      }
    }
  });

  // Show premium badge if subscription is active AND on a paid plan
  const $premiumBadge = document.getElementById('badge-premium');
  if ($premiumBadge) {
    const productId = subscription?.product?.id || 'basic';
    const isPaid = productId !== 'basic';
    const isActive = subscription?.status === 'active';

    if (isActive && isPaid) {
      $premiumBadge.classList.remove('d-none');
    } else {
      $premiumBadge.classList.add('d-none');
    }
  }
}
