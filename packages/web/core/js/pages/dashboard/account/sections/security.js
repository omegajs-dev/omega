/**
 * Security Section JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { titleCase } from '@omega.js/client/modules/text-case.js';
import omega from '@omega.js/web/runtime';
import { providerName } from '__main_assets__/js/libs/auth/provider-name.js';
import { isSomebodyElse, isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';
import { endSessions, otherSessions } from '../modules/sessions.js';

const logger = createLogger('account:security');

// Firebase's id of the one provider that has a row here
const GOOGLE = 'google.com';

let firebaseAuth = null;
const signinMethodForms = new Map(); // Store FormManager instances for signin methods
let signoutAllFormManager = null; // FormManager instance for sign out all sessions

// What the list of sessions says until they are in: the page's own markup
let sessionsLoading = null;

// Check query string for popup parameter
const url = new URL(window.location.href);
const useAuthPopup = url.searchParams.get('authPopup') === 'true' || window !== window.top;

// Initialize security section
export function init() {
  initializeSigninMethods();
  initializeSignoutAllForm();
  initializeSigninLinkGenerator();
}

// Load security data
export function loadData(account, last) {
  if (!account.authenticated) {
    return;
  }

  logger.log(`security.js - loadData() called: uid=${account.uid}`);

  // Nothing of the person before stays: neither their sessions nor a link that signs in as them
  if (last?.user.uid !== account.uid) {
    clearSessions();
    clearSigninLink();
  }

  // CRITICAL: Update signin methods BEFORE initializing FormManagers
  // This ensures FormManager stores the correct button state from the start
  updateSigninMethods();

  // Initialize FormManagers AFTER setting correct button states
  initializeSigninMethodForms();

  // Update 2FA status
  update2FAStatus(account.security?.twoFactor);

  // Update active sessions with full account data
  updateActiveSessions(account);
}

// Initialize signin methods
async function initializeSigninMethods() {
  logger.log('security.js - initializeSigninMethods() called');

  // Get Firebase auth instance
  firebaseAuth = omega.firebaseAuth;

  // Check for redirect result (in case user is returning from Google auth)
  checkRedirectResult();

  // Update signin methods display on load
  updateSigninMethods();
}

// Check for redirect result from Google auth
async function checkRedirectResult() {
  try {
    const { getRedirectResult } = await import('@firebase/auth');
    const result = await getRedirectResult(firebaseAuth);

    if (result && result.user) {
      omega.utilities.showNotification(`${providerName(GOOGLE)} account connected successfully`, 'success');
      updateSigninMethods();
    }
  } catch (error) {
    if (error.code && error.code !== 'auth/no-auth-event') {
      // By its code alone: Firebase puts the address on the error
      console.error('Redirect result error:', error.code);
      omega.utilities.showNotification(`Failed to connect ${providerName(GOOGLE)} account`, 'danger');
    }
  }
}

// Update signin methods display
async function updateSigninMethods() {
  logger.log('security.js - updateSigninMethods() called');

  // Use Firebase auth directly for most up-to-date provider information
  const firebaseUser = firebaseAuth?.currentUser;
  if (!firebaseUser) {
    logger.log('security.js - No firebaseUser, returning');
    return;
  }

  // The User for the email, but firebaseUser for provider data: providers
  // live on the Firebase session, never on the User
  const user = omega.auth.user;
  if (!user.authenticated) {
    logger.log('security.js - No user, returning');
    return;
  }

  logger.log('security.js - sign-in services:', firebaseUser.providerData?.map(provider => provider.providerId));

  // Update password email display
  const $passwordEmail = document.getElementById('password-email');
  if ($passwordEmail) {
    // Check if user has password provider using firebaseUser for most up-to-date data
    const hasPassword = firebaseUser.providerData?.some(provider => provider.providerId === 'password');
    $passwordEmail.textContent = hasPassword ? user.email : 'Not set';
    logger.log('security.js - hasPassword:', hasPassword);
  }

  // Update Google signin display
  const $googleEmail = document.getElementById('google-email');
  const $googleForm = document.getElementById('signin-method-google-form');
  const $connectButton = $googleForm?.querySelector('button[data-action="connect"]');
  const $disconnectButton = $googleForm?.querySelector('button[data-action="disconnect"]');

  logger.log('security.js - Google DOM elements:', {
    $googleEmail: !!$googleEmail,
    $googleForm: !!$googleForm,
    $connectButton: !!$connectButton,
    $disconnectButton: !!$disconnectButton,
  });

  if ($googleEmail && $connectButton && $disconnectButton) {
    // Check if user has Google provider using firebaseUser for most up-to-date data
    const googleProvider = firebaseUser.providerData?.find(provider => provider.providerId === GOOGLE);

    logger.log('security.js - googleProvider found:', !!googleProvider);

    if (googleProvider) {
      logger.log('security.js - Showing disconnect button');

      $googleEmail.textContent = googleProvider.email || 'Connected';
      // Hide connect button, show disconnect button
      $connectButton.classList.add('d-none');
      $disconnectButton.classList.remove('d-none');
    } else {
      logger.log('security.js - Showing connect button');

      $googleEmail.textContent = 'Not connected';
      // Show connect button, hide disconnect button
      $connectButton.classList.remove('d-none');
      $disconnectButton.classList.add('d-none');
    }
  }
}

// Update 2FA status
function update2FAStatus(twoFactorData) {
  const $2faStatus = document.getElementById('2fa-status');
  const $2faBtn = document.getElementById('2fa-btn');

  if (twoFactorData?.enabled) {
    if ($2faStatus) {
      $2faStatus.innerHTML = '<span class="omega-status omega-status--ok"><span class="omega-dot omega-dot--ok"></span>Enabled</span>';
    }
    if ($2faBtn) {
      $2faBtn.textContent = 'Manage 2FA';
      $2faBtn.className = 'btn btn-outline-adaptive';
    }
  } else {
    if ($2faStatus) {
      $2faStatus.innerHTML = '<span class="omega-status"><span class="omega-dot omega-dot--muted"></span>Disabled</span>';
    }
    if ($2faBtn) {
      $2faBtn.textContent = 'Enable 2FA';
      $2faBtn.className = 'btn btn-adaptive';
    }
  }
}

// Put the list of sessions back to what the page says while it loads
function clearSessions() {
  const $sessionsList = document.getElementById('active-sessions-list');

  if ($sessionsList) {
    sessionsLoading ??= $sessionsList.innerHTML;
    $sessionsList.innerHTML = sessionsLoading;
  }
}

// Update active sessions
async function updateActiveSessions(account) {
  const $sessionsList = document.getElementById('active-sessions-list');
  if (!$sessionsList) {
    return;
  }

  const sessions = [];

  // Add current session (from current activity)
  if (account?.activity) {
    const currentSession = {
      isCurrent: true,
      device: getDeviceFromUserAgent(account.activity.client?.userAgent),
      browser: getBrowserFromUserAgent(account.activity.client?.userAgent),
      platform: account.activity.client?.platform,
      mobile: account.activity.client?.mobile,
      language: account.activity.client?.language,
      ip: account.activity.geolocation?.ip,
      city: account.activity.geolocation?.city,
      region: account.activity.geolocation?.region,
      country: account.activity.geolocation?.country,
      timestamp: account.metadata.updated.timestamp,
      timestampUNIX: account.metadata.updated.timestampUNIX,
    };
    sessions.push(currentSession);
  }

  // Add the other active sessions
  sessions.push(...await otherSessions(account.uid));

  // Somebody else has come to the page since: the answer is not theirs to see
  if (!isStillHere(account.uid)) {
    return;
  }

  // Add last activity session if different from current (fallback)
  if (account?.lastActivity) {
    const lastSession = {
      isCurrent: false,
      device: getDeviceFromUserAgent(account.lastActivity.client?.userAgent),
      browser: getBrowserFromUserAgent(account.lastActivity.client?.userAgent),
      platform: account.lastActivity.client?.platform,
      mobile: account.lastActivity.client?.mobile,
      language: account.lastActivity.client?.language,
      ip: account.lastActivity.geolocation?.ip,
      city: account.lastActivity.geolocation?.city,
      region: account.lastActivity.geolocation?.region,
      country: account.lastActivity.geolocation?.country,
      timestamp: account.lastActivity.timestamp,
      timestampUNIX: account.lastActivity.timestampUNIX,
    };

    // Only add if it's different from current session (different IP or timestamp)
    if (!sessions[0]
        || (lastSession.ip !== sessions[0].ip
        || lastSession.timestampUNIX !== sessions[0].timestampUNIX)) {
      sessions.push(lastSession);
    }
  }

  // Display active sessions
  if (sessions.length === 0) {
    $sessionsList.innerHTML = '<p class="text-muted text-center py-3">No active sessions found.</p>';
    return;
  }

  const sessionHTML = sessions.map((session, index) => {
    const deviceName = session.device || 'Unknown Device';
    const browserName = session.browser || 'Unknown Browser';
    const location = formatSessionLocation(session);
    const isLast = index === sessions.length - 1;

    return `
    <div class="px-0 py-3${isLast ? '' : ' border-bottom'}">
      <div class="d-flex justify-content-between align-items-start">
        <div class="d-flex align-items-center">
          <div class="d-flex align-items-center justify-content-center me-3 flex-shrink-0 text-muted">
            ${getDeviceIcon(session.platform || deviceName)}
          </div>
          <div>
            <strong>${omega.utilities.escapeHTML(deviceName)}</strong>
            <div class="text-muted small">${omega.utilities.escapeHTML(browserName)}${session.mobile !== undefined ? ` • ${session.mobile ? 'Mobile' : 'Desktop'}` : ''}</div>
            ${location ? `<div class="text-muted small">${omega.utilities.escapeHTML(location)}</div>` : ''}
            ${session.ip ? `<div class="text-muted small">IP: ${omega.utilities.escapeHTML(session.ip)}</div>` : ''}
          </div>
        </div>
        <div class="text-end">
          <small class="text-muted">${omega.utilities.escapeHTML(formatDate(session.timestamp || (session.timestampUNIX * 1000)))}</small>
          ${session.isCurrent ? '<span class="omega-chip omega-chip--accent ms-2">Current</span>' : ''}
        </div>
      </div>
    </div>
  `;
  }).join('');

  $sessionsList.innerHTML = sessionHTML;
}

// Initialize FormManager for signin methods
function initializeSigninMethodForms() {
  logger.log('security.js - initializeSigninMethodForms() called');

  // Initialize password form
  const $passwordForm = document.getElementById('signin-method-password-form');

  if ($passwordForm && !signinMethodForms.has('password')) {
    logger.log('security.js - Initializing password FormManager');

    const formManager = new FormManager(omega, $passwordForm, {
      allowResubmit: false,
      submittingText: 'Sending...',
      submittedText: 'Email Sent!',
    });

    signinMethodForms.set('password', formManager);

    formManager.on('submit', async () => {
      await handleChangePassword();
      formManager.showSuccess('Password reset email sent!');
    });
  }

  // Initialize Google form
  const $googleForm = document.getElementById('signin-method-google-form');

  if ($googleForm && !signinMethodForms.has('google')) {
    logger.log('security.js - About to initialize Google FormManager');
    logger.log('security.js - Google form exists:', !!$googleForm);

    const formManager = new FormManager(omega, $googleForm, {
      submittingText: 'Connecting...',
    });

    signinMethodForms.set('google', formManager);
    logger.log('security.js - Google FormManager initialized and stored');

    formManager.on('submit', async ({ $submitButton }) => {
      // Determine action from the clicked button's data-action attribute
      const action = $submitButton?.getAttribute('data-action');

      if (action === 'disconnect') {
        await disconnectGoogleProvider();
      } else if (action === 'connect') {
        await connectGoogleProvider();
      }

      // Update display after success
      updateSigninMethods();
    });
  }

  // Initialize 2FA button if exists
  const $2faBtn = document.getElementById('2fa-btn');
  if ($2faBtn) {
    $2faBtn.addEventListener('click', handle2FAClick);
  }
}

// Initialize FormManager for sign out all sessions
function initializeSignoutAllForm() {
  const $form = document.getElementById('signout-all-sessions-form');

  if ($form && !signoutAllFormManager) {
    signoutAllFormManager = new FormManager(omega, $form, {
      submittingText: 'Signing out...',
    });

    signoutAllFormManager.on('submit', async () => {
      // 1ms wait to allow form state to update and show processing
      await new Promise(resolve => setTimeout(resolve, 1));

      // Confirm sign out
      if (!confirm('Are you sure you want to sign out of all sessions? This will log you out everywhere, including this device.')) {
        throw new Error('Sign out cancelled.');
      }

      // This browser's own last: its sign-in is what asks to end the others
      const { uid } = omega.auth.user;
      await endSessions();

      // Somebody else has come to the page since: the session here is theirs now
      if (await isSomebodyElse(uid)) {
        return;
      }

      await omega.auth.signOut();

      // Show success message
      signoutAllFormManager.showSuccess('Successfully signed out of all sessions.');

      // Note: The page will likely redirect due to auth state change
    });
  }
}

// Initialize signin link generator (advanced feature).
// Creates a temporary signin URL using a Firebase custom token. The link grants
// full account access to anyone who holds it, so we gate it behind a typed
// confirmation phrase before hitting @omega.js/backend's /user/token route.
function initializeSigninLinkGenerator() {
  const $modal = document.getElementById('generate-signin-link-modal');
  if (!$modal) {
    return;
  }

  const $phrase = document.getElementById('signin-link-confirm-phrase');
  const $input = document.getElementById('signin-link-confirm-input');
  const $generateBtn = document.getElementById('signin-link-generate-btn');

  const expectedPhrase = $phrase.textContent.trim();

  // Reset modal state every time it opens. The custom token is never persisted
  // outside its input.
  $modal.addEventListener('show.bs.modal', clearSigninLink);

  // Enable Generate only when the typed phrase matches exactly.
  $input.addEventListener('input', () => {
    $generateBtn.disabled = $input.value.trim() !== expectedPhrase;
  });

  $generateBtn.addEventListener('click', async () => {
    // Defensive: the button is disabled until the phrase matches, but re-check
    // in case anything bypassed the input handler.
    if ($input.value.trim() !== expectedPhrase) {
      return;
    }

    const originalText = $generateBtn.querySelector('.button-text').textContent;
    const { uid } = omega.auth.user;
    $generateBtn.disabled = true;
    $generateBtn.querySelector('.button-text').textContent = 'Generating...';

    try {
      const data = await omega.request('/omega/user/token', {
        method: 'POST',
        timeout: 60000,
        tries: 2,
      });

      const token = data?.token;
      if (!token) {
        throw new Error('No token returned from server');
      }

      // Somebody else has come to the page since: the link would sign them in as the one before
      if (!isStillHere(uid)) {
        return;
      }

      const signinURL = new URL(siteUrl('/signin'), window.location.origin);
      signinURL.searchParams.set('authCustomToken', token);
      signinURL.searchParams.set('returnUrl', '/dashboard/account');

      document.getElementById('signin-link-output').value = signinURL.toString();
      document.getElementById('generate-signin-link-warning').classList.add('d-none');
      document.getElementById('generate-signin-link-result').classList.remove('d-none');
    } catch (error) {
      logger.error('Failed to generate signin link:', error);
      omega.utilities.showNotification(
        `Failed to generate signin link: ${error.message || 'Unknown error'}`,
        { type: 'danger', timeout: 8000 }
      );
      $generateBtn.disabled = false;
    } finally {
      $generateBtn.querySelector('.button-text').textContent = originalText;
    }
  });
}

// Put the sign-in link's dialog back to its question, with no link left in it
function clearSigninLink() {
  if (!document.getElementById('generate-signin-link-modal')) {
    return;
  }

  document.getElementById('signin-link-confirm-input').value = '';
  document.getElementById('signin-link-output').value = '';
  document.getElementById('signin-link-generate-btn').disabled = true;
  document.getElementById('generate-signin-link-warning').classList.remove('d-none');
  document.getElementById('generate-signin-link-result').classList.add('d-none');
}

// Connect Google provider
async function connectGoogleProvider() {
  // Dynamic import of Firebase auth methods
  const { GoogleAuthProvider, linkWithPopup, linkWithRedirect } = await import('@firebase/auth');

  const provider = new GoogleAuthProvider();

  // Use popup if query parameter is set, otherwise use redirect
  if (useAuthPopup) {
    try {
      const result = await linkWithPopup(firebaseAuth.currentUser, provider);
      omega.utilities.showNotification(`${providerName(GOOGLE)} account connected successfully`, 'success');

      // Force refresh of the current user to get updated provider data
      await firebaseAuth.currentUser.reload();

      return result;
    } catch (error) {
      // Check if we should fallback to redirect
      if (error.code === 'auth/popup-blocked'
          || error.code === 'auth/popup-closed-by-user'
          || error.code === 'auth/cancelled-popup-request') {

        console.log('Popup failed, falling back to redirect:', error.code);

        // Fallback to redirect
        await linkWithRedirect(firebaseAuth.currentUser, provider);
        // This will redirect the page, so no immediate result
      } else if (error.code === 'auth/credential-already-in-use') {
        throw new Error(`This ${providerName(GOOGLE)} account is already linked to another user`);
      } else {
        throw error;
      }
    }
  } else {
    // Use redirect by default
    console.log('Using redirect for Google account linking');
    await linkWithRedirect(firebaseAuth.currentUser, provider);
    // This will redirect the page, so no immediate result
  }
}

// Disconnect Google provider
async function disconnectGoogleProvider() {
  // Wait 1 ms to allow FormManager to show "Processing..." spinner
  await new Promise(resolve => setTimeout(resolve, 1));

  // Confirm disconnection
  if (!confirm(`Are you sure you want to disconnect your ${providerName(GOOGLE)} account?`)) {
    throw new Error('Disconnection cancelled.');
  }

  // Dynamic import of Firebase auth methods
  const { unlink } = await import('@firebase/auth');

  const user = firebaseAuth.currentUser;

  // Check if user has another sign-in method
  if (user.providerData.length <= 1) {
    throw new Error(`Cannot disconnect ${providerName(GOOGLE)}. You need at least one sign-in method.`);
  }

  try {
    await unlink(user, GOOGLE);
    omega.utilities.showNotification(`${providerName(GOOGLE)} account disconnected successfully`, 'success');
  } catch (error) {
    if (error.code === 'auth/no-such-provider') {
      throw new Error(`${providerName(GOOGLE)} account is not connected`);
    } else {
      throw error;
    }
  }
}

// Handle change password
async function handleChangePassword() {
  const user = omega.auth.user;
  if (!user.email) {
    throw new Error('Please log in to reset your password.');
  }

  // Import Firebase auth method
  const { sendPasswordResetEmail } = await import('@firebase/auth');

  // Send password reset email
  await sendPasswordResetEmail(firebaseAuth, user.email);
}

// Handle 2FA button click
async function handle2FAClick(event) {
  const isEnabled = event.target.textContent.includes('Enable');

  if (isEnabled) {
    // Start 2FA setup flow
    console.log('Starting 2FA setup...');
    // This would typically open a modal or redirect to 2FA setup page
  } else {
    // Manage existing 2FA
    console.log('Managing 2FA settings...');
  }
}

// Get device from user agent string
function getDeviceFromUserAgent(userAgent) {
  if (!userAgent) {
    return 'Unknown Device';
  }

  const ua = userAgent.toLowerCase();

  // Check for mobile devices first
  if (ua.includes('iphone')) return 'iPhone';
  if (ua.includes('ipad')) return 'iPad';
  if (ua.includes('android')) {
    if (ua.includes('mobile')) return 'Android Phone';
    if (ua.includes('tablet')) return 'Android Tablet';
    return 'Android Device';
  }
  if (ua.includes('windows phone')) return 'Windows Phone';

  // Check for desktop OS
  if (ua.includes('mac os x') || ua.includes('macintosh')) return 'Mac';
  if (ua.includes('windows nt')) return 'Windows PC';
  if (ua.includes('linux')) return 'Linux';
  if (ua.includes('cros')) return 'Chromebook';

  return 'Unknown Device';
}

// Get browser from user agent string
function getBrowserFromUserAgent(userAgent) {
  if (!userAgent) {
    return 'Unknown Browser';
  }

  const ua = userAgent.toLowerCase();

  // Check browsers (order matters for accurate detection)
  if (ua.includes('edg/')) return 'Microsoft Edge';
  if (ua.includes('chrome/') && !ua.includes('edg/')) return 'Chrome';
  if (ua.includes('firefox/')) return 'Firefox';
  if (ua.includes('safari/') && !ua.includes('chrome/') && !ua.includes('edg/')) return 'Safari';
  if (ua.includes('opera/') || ua.includes('opr/')) return 'Opera';
  if (ua.includes('brave/')) return 'Brave';

  return 'Unknown Browser';
}

// Get device icon based on device type. The map carries the FULL Font Awesome
// class string and the emit adds only the size: a platform mark lives in
// the brands family, which a `fa-solid` wrapper could never reach.
function getDeviceIcon(device) {
  const deviceLower = (device || '').toLowerCase();
  let iconClasses = 'fa-solid fa-desktop'; // default

  if (deviceLower.includes('iphone')
      || deviceLower.includes('ipad')
      || deviceLower.includes('ios')
      || deviceLower.includes('mac')) {
    iconClasses = 'fa-brands fa-apple';
  } else if (deviceLower.includes('android')) {
    iconClasses = 'fa-brands fa-android';
  } else if (deviceLower.includes('windows')) {
    iconClasses = 'fa-brands fa-windows';
  } else if (deviceLower.includes('linux')) {
    iconClasses = 'fa-brands fa-linux';
  } else if (deviceLower.includes('chrome')) {
    iconClasses = 'fa-brands fa-chrome';
  }

  return `<i class="${iconClasses} fa-xl"></i>`;
}

// Format location from session data
function formatSessionLocation(session) {
  const parts = [];

  if (session.city) {
    parts.push(titleCase(session.city));
  }

  if (session.region) {
    parts.push(session.region.toUpperCase());
  }

  if (session.country) {
    // Add country code or name
    parts.push(session.country.toUpperCase());
  }

  return parts.length > 0 ? parts.join(', ') : null;
}

// Format date helper
function formatDate(timestamp) {
  if (!timestamp) {
    return 'Unknown';
  }

  const date = new Date(timestamp);
  const now = new Date();
  const diff = now - date;

  // Less than 1 minute
  if (diff < 60000) {
    return 'Just now';
  }

  // Less than 1 hour
  if (diff < 3600000) {
    const minutes = Math.floor(diff / 60000);
    return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  }

  // Less than 24 hours
  if (diff < 86400000) {
    const hours = Math.floor(diff / 3600000);
    return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  }

  // Less than 7 days
  if (diff < 604800000) {
    const days = Math.floor(diff / 86400000);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  }

  // More than 7 days - show full date
  return `${date.toLocaleDateString()} at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}
