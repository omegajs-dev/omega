// Libraries
import { mergeValue } from '@omega.js/client/modules/merge.js';
import { event } from '__main_assets__/js/libs/analytics.js';

/**
 * Exit Popup Module: arm the exit-intent detection and build `omega.exitPopup`.
 * @param {object} omega - the web runtime instance (config, storage, dom, notifications, sentry).
 * @returns {{ show: function(object=): void }} the exit popup API; `show(overrides)`
 *   opens the popup with `overrides` deep-merged over the configured content.
 */
export function createExitPopup(omega) {

  // Get config
  const config = omega.config.exitPopup.config;

  // Storage key for tracking last shown time
  const STORAGE_KEY = 'exitPopup.timestamp';

  // Check if we should show the popup based on timeout
  const lastShown = omega.storage.get(STORAGE_KEY, 0);
  const now = Date.now();
  const timeSinceLastShown = now - lastShown;

  // Determine if we should show the popup
  let shouldShow = timeSinceLastShown >= config.timeout;

  // Whether leaving opens it now. The browser's own question about notifications takes the
  // pointer and the focus off the page too, and nobody leaves by it
  const isDue = () => shouldShow && !omega.notifications.isAsking();

  // Wait for DOM to be ready
  omega.dom.ready().then(() => {
    // Setup exit intent detection without needing the element yet
    setupExitIntentDetection();
  });

  function updateModalContent($modal, effectiveConfig) {
    // Update title
    const $title = $modal.querySelector('.modal-exit-title');
    if ($title && effectiveConfig.title) {
      $title.textContent = effectiveConfig.title;
    }

    // Update main message
    const $message = $modal.querySelector('.modal-exit-message');
    if ($message && effectiveConfig.message) {
      $message.textContent = effectiveConfig.message;
    }

    // Update offer title
    const $offerTitleText = $modal.querySelector('.modal-exit-offer-title-text');
    if ($offerTitleText && effectiveConfig.offerTitle) {
      $offerTitleText.textContent = effectiveConfig.offerTitle;
    }

    // Update offer description
    const $offerDesc = $modal.querySelector('.modal-exit-offer-description');
    if ($offerDesc && effectiveConfig.offerDescription) {
      $offerDesc.textContent = effectiveConfig.offerDescription;
    }

    // Update main button
    const $button = $modal.querySelector('.modal-exit-button');
    const $buttonText = $modal.querySelector('.modal-exit-button-text');
    if ($button && effectiveConfig.okButton) {
      if ($buttonText && effectiveConfig.okButton.text) {
        $buttonText.textContent = effectiveConfig.okButton.text;
      }
      if (effectiveConfig.okButton.link) {
        // Add ITM parameters to track exit popup conversions
        const url = new URL(effectiveConfig.okButton.link, window.location.origin);
        url.searchParams.set('itm_source', 'website');
        url.searchParams.set('itm_medium', 'modal');
        url.searchParams.set('itm_campaign', 'exit-popup');
        url.searchParams.set('itm_content', window.location.pathname);
        $button.href = url.toString();

        // Remove data-bs-dismiss so the link navigation works properly
        $button.removeAttribute('data-bs-dismiss');
      }
    }

    // Update "Maybe later" link text if configured
    const $dismissLink = $modal.querySelector('.modal-exit-dismiss');
    if ($dismissLink && effectiveConfig.dismissText) {
      $dismissLink.textContent = effectiveConfig.dismissText;
    }

    // Remove hidden attribute to make modal available
    $modal.removeAttribute('hidden');
  }

  function setupExitIntentDetection() {
    // 1. Mouse leave detection (desktop) - leaving from the top
    document.addEventListener('mouseleave', (e) => {
      // Only trigger if mouse is leaving from the top (Y <= 0)
      if (isDue() && e.clientY <= 0) {
        showExitPopup();
      }
    });

    // 2. Window blur detection - user switches tabs or clicks outside browser
    window.addEventListener('blur', () => {
      if (isDue()) {
        showExitPopup();
      }
    });
  }

  function showExitPopup(overrides) {
    // Check if any modal is already open - don't stack modals
    if (document.querySelector('.modal.show')) {
      return;
    }

    const effectiveConfig = mergeValue(config, overrides);

    /* @dev-only:start */
    {
      console.log('Showing exit popup:', effectiveConfig.title, 'after', timeSinceLastShown, 'ms since last shown');
    }
    /* @dev-only:end */

    // Mark as shown for this session
    shouldShow = false;

    // Store timestamp in storage
    omega.storage.set(STORAGE_KEY, Date.now());

    // Find the modal element only when needed
    const $modalElement = document.getElementById('modal-exit-popup');
    if (!$modalElement) {
      omega.sentry.captureException(new Error('Exit popup modal element not found'));
      return;
    }

    // Update modal content with effectiveConfig
    updateModalContent($modalElement, effectiveConfig);

    // Check if Bootstrap is available
    if (!window.bootstrap || !window.bootstrap.Modal) {
      omega.sentry.captureException(new Error('Bootstrap Modal not available for exit popup'));
      return;
    }

    // Initialize Bootstrap modal instance only when needed
    let modal;
    try {
      modal = new window.bootstrap.Modal($modalElement);
    } catch (error) {
      omega.sentry.captureException(new Error('Error initializing Bootstrap modal for exit popup', { cause: error }));
      return;
    }

    // Show the modal using Bootstrap
    try {
      modal.show();

      // Add fade class after modal is shown to avoid conflicts with animation-slide-up
      $modalElement.addEventListener('shown.bs.modal', () => {
        $modalElement.classList.add('fade');
      }, { once: true });

      // Track exit popup shown
      trackExitPopupShown();

      // Track button clicks on the exit popup (main CTA button)
      const $button = $modalElement.querySelector('.modal-exit-button');
      if ($button && !$button.hasAttribute('data-exit-popup-tracked')) {
        $button.setAttribute('data-exit-popup-tracked', 'true');
        $button.addEventListener('click', () => {
          trackExitPopupClick();
        });
      }

      // Remove focus from any focused element before hiding to prevent aria-hidden warning
      $modalElement.addEventListener('hide.bs.modal', () => {
        if (document.activeElement && $modalElement.contains(document.activeElement)) {
          document.activeElement.blur();
        }
      }, { once: true });

      // Track modal dismiss
      $modalElement.addEventListener('hidden.bs.modal', () => {
        trackExitPopupDismissed();
      }, { once: true });
    } catch (error) {
      omega.sentry.captureException(new Error('Error showing exit popup', { cause: error }));
    }
  }

  // Tracking functions: one canonical fire each; the catalog decides what
  // Meta and TikTok are told and in which dialect
  function trackExitPopupShown() {
    event('exit_popup_show', {
      event_category: 'engagement',
      event_label: config.title,
      page_path: window.location.pathname
    });
  }

  function trackExitPopupClick() {
    event('exit_popup_click', {
      event_category: 'engagement',
      event_label: config.okButton?.text || 'OK',
      destination_url: config.okButton?.link
    });
  }

  function trackExitPopupDismissed() {
    event('exit_popup_dismiss', {
      event_category: 'engagement',
      event_label: config.title
    });
  }

  return { show: showExitPopup };
}
