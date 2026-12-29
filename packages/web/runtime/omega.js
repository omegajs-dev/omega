/**
 * The web runtime instance: `import omega from '@omega.js/web/runtime'`.
 *
 * @omega.js/client exports a base class and no instance; this is web's ONE
 * instance, shared by every bundle a page loads (runtime/boot.js initializes it).
 *
 * Web adds its page chrome as properties, set once the client has booted:
 *   omega.appearance  - the dark/light/system switcher (core/js/core/appearance.js)
 *   omega.shell       - the .omega-shell sidebar and drawer (core/js/core/app-shell.js)
 *   omega.motion      - the first-paint motion engine (core/js/core/motion.js)
 *   omega.exitPopup   - `{ show }` from core/js/main.js, null when not enabled
 */
import { Omega as ClientOmega } from '@omega.js/client';
import { createAppearance } from '../core/js/core/appearance.js';
import { createShell } from '../core/js/core/app-shell.js';
import { adoptMotion } from '../core/js/core/motion.js';
import { signInAddress } from '../core/js/libs/auth/sign-in-address.js';
// A cycle, and a safe one: it reads this instance inside its functions alone
import { getTrackingConsent, onTrackingConsentChange } from '../core/js/libs/tracking-consent.js';

/**
 * The web runtime: the @omega.js/client base class plus web's page chrome.
 */
class Omega extends ClientOmega {
  constructor() {
    super();

    // Web's page chrome, built by initialize()
    this.appearance = null;
    this.shell = null;

    // Assigned by core/js/main.js when `exitPopup.enabled`
    this.exitPopup = null;
  }

  /**
   * Boot the client, then build web's page chrome on the instance.
   * @param {object} configuration - the page's OMEGA_BUILD_JSON.config.
   * @returns {Promise<Omega>} the instance.
   */
  async initialize(configuration) {
    await super.initialize(configuration);

    this.appearance = createAppearance(this);
    this.shell = createShell(this);
    this.motion = adoptMotion();

    return this;
  }

  // `omega.auth.signIn()`: the brand's sign-in page opens in place of this one, and leads back
  // to this whole address. Resolves the address it opened.
  async _signIn() {
    const { href } = signInAddress();

    window.location.href = href;

    return href;
  }

  /**
   * The visitor's answer on tracking: the stored one, else the region's default
   * (core/js/libs/tracking-consent.js). On the class, since the client's sender
   * (modules/activity.js) asks as soon as the first account state lands.
   * @returns {{ analytics: boolean, marketing: boolean, region: string, timestamp: (string|null), version: number }}
   */
  getTrackingConsent() {
    return getTrackingConsent();
  }

  /**
   * Hear each later change of that answer, the record now in effect given each time.
   * @param {Function} listener
   * @returns {Function} ends the listening
   */
  onTrackingConsentChange(listener) {
    return onTrackingConsentChange(listener);
  }
}

const omega = new Omega();

export default omega;
export { Omega };
