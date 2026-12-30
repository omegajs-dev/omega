/**
 * Appearance Module
 * The switcher (dark, light, system) as `omega.appearance`: the visitor's saved choice and
 * the page's buttons. What the page then looks like is @omega.js/client's one rule, which
 * the head has run already, before the first paint.
 */

// Libraries
import { APPEARANCES, pickAppearance, followAppearance } from '@omega.js/client/modules/appearance.js';

// Constants
const STORAGE_KEY = 'appearance.preference';

/**
 * Build the appearance API for `omega.appearance` and wire its page controls.
 * @param {object} omega - the web runtime instance (its storage holds the preference).
 * @returns {object} the appearance API: get, getResolved, set, toggle, cycle, clear.
 */
export function createAppearance(omega) {
  // Create appearance API
  const appearanceAPI = {
    /**
     * Get the current saved preference
     * @returns {string|null} 'dark', 'light', 'system', or null if not set
     */
    get: () => omega.storage.get(STORAGE_KEY) || null,

    /**
     * Get the resolved (actual) theme being displayed
     * @returns {string} 'dark' or 'light'
     */
    getResolved: () => document.documentElement.getAttribute('data-bs-theme') || 'dark',

    /**
     * Set the appearance preference
     * @param {string} value - 'dark', 'light', or 'system'
     */
    set: (value) => {
      // Validate
      if (!APPEARANCES.includes(value)) {
        console.warn(`Invalid appearance value: ${value}. Must be one of: ${APPEARANCES.join(', ')}`);
        return;
      }

      // Save preference
      omega.storage.set(STORAGE_KEY, value);

      // Show it
      paint();
    },

    /**
     * Toggle between dark and light (skips system)
     */
    toggle() {
      const current = this.getResolved();
      const next = current === 'dark' ? 'light' : 'dark';
      this.set(next);
    },

    /**
     * Cycle through all three modes: dark → light → system → dark
     */
    cycle() {
      const current = this.get() || this.getResolved();
      const currentIndex = APPEARANCES.indexOf(current);
      const nextIndex = (currentIndex + 1) % APPEARANCES.length;
      this.set(APPEARANCES[nextIndex]);
    },

    /**
     * Clear saved preference (the page shows the brand's own look at once)
     */
    clear: () => {
      omega.storage.remove(STORAGE_KEY);
      paint();
    }
  };

  // Initialize UI event listeners
  initializeUI(appearanceAPI);

  // Follow the visitor's choice, else the brand's word, with the buttons after each paint
  const paint = followAppearance(
    window,
    () => pickAppearance(appearanceAPI.get(), omega.config.theme?.appearance),
    () => updateUI(appearanceAPI.get()),
  );

  console.log('Appearance module loaded');

  return appearanceAPI;
}

/**
 * Initialize UI event listeners
 * @param {object} appearanceAPI - The appearance API the controls drive
 */
const initializeUI = (appearanceAPI) => {
  // Use event delegation for appearance controls
  document.addEventListener('click', (event) => {
    const $target = event.target.closest('[data-appearance-set]');

    if (!$target) {
      return;
    }

    event.preventDefault();

    const value = $target.getAttribute('data-appearance-set');
    appearanceAPI.set(value);
  });
};

/**
 * Update UI elements to reflect current state
 * @param {string|null} preference - Current preference
 */
const updateUI = (preference) => {
  const resolved = document.documentElement.getAttribute('data-bs-theme');
  const displayValue = preference || resolved;

  // Update [data-appearance-current] elements with the preference
  document.querySelectorAll('[data-appearance-current]').forEach(($el) => {
    const format = $el.getAttribute('data-appearance-current') || 'preference';
    $el.textContent = format === 'resolved' ? resolved : displayValue;
  });

  // Update [data-appearance-icon] elements - show/hide based on current mode
  // Icons should have data-appearance-icon="light|dark|system" attribute
  document.querySelectorAll('[data-appearance-icon]').forEach(($el) => {
    const iconMode = $el.getAttribute('data-appearance-icon');
    $el.hidden = iconMode !== displayValue;
  });

  // Update active state on [data-appearance-set] elements
  document.querySelectorAll('[data-appearance-set]').forEach(($el) => {
    const value = $el.getAttribute('data-appearance-set');
    const isActive = value === preference || (!preference && value === resolved);

    $el.classList.toggle('active', isActive);
    $el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
};
