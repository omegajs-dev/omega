/**
 * The TRACKING consent record (docs/shared/analytics.md, Consent), stored as
 *   { analytics: bool, marketing: bool, region: 'opt-in'|'opt-out',
 *     timestamp: ISO string, version: 1 }
 *
 * NEVER store it under `consent`: there stand the ticks of a sign-up until the
 * backend has them (libs/auth/terms.js), and a tracking answer would lose them.
 *
 * A record of any other version is no decision, so the region default applies:
 * both granted when opt-out, nothing when opt-in. Bump TRACKING_CONSENT_VERSION
 * only when what a category COVERS changes, since it re-prompts everyone.
 */
import omega from '@omega.js/web/runtime';

// By path: the runtime itself reads this file, and must load outside a bundle too
import { createLogger } from './logger.js';
import { detectRegion } from './consent-region.js';

const logger = createLogger('tracking-consent');

// Storage path inside the client's `_manager` blob. NOT `consent` — that key is
// the signup form's legal consent (see the header).
export const TRACKING_CONSENT_KEY = 'trackingConsent';

// Bump to re-prompt every visitor (see the header).
export const TRACKING_CONSENT_VERSION = 1;

// The optional categories, in banner order.
export const TRACKING_CONSENT_CATEGORIES = ['analytics', 'marketing'];

const listeners = new Set();

/**
 * The stored record, or null when there is no decision this version can honor.
 * @returns {object|null}
 */
function readStored() {
  const stored = omega.storage.get(TRACKING_CONSENT_KEY);

  if (!stored || typeof stored !== 'object' || stored.version !== TRACKING_CONSENT_VERSION) {
    return null;
  }

  return {
    analytics: stored.analytics === true,
    marketing: stored.marketing === true,
    region: stored.region === 'opt-in' ? 'opt-in' : 'opt-out',
    timestamp: stored.timestamp || null,
    version: TRACKING_CONSENT_VERSION,
  };
}

/**
 * Has the visitor actually answered (under the current version)?
 * @returns {boolean}
 */
export function hasTrackingDecision() {
  return readStored() !== null;
}

/**
 * The consent in effect right now: the stored decision, or the region default.
 * @returns {{ analytics: boolean, marketing: boolean, region: string, timestamp: (string|null), version: number }}
 */
export function getTrackingConsent() {
  const stored = readStored();

  if (stored) {
    return stored;
  }

  const region = detectRegion();
  const granted = region === 'opt-out';

  return {
    analytics: granted,
    marketing: granted,
    region: region,
    timestamp: null,
    version: TRACKING_CONSENT_VERSION,
  };
}

/**
 * Record the visitor's answer and tell everyone who is listening.
 * @param {object} choices
 * @param {boolean} choices.analytics
 * @param {boolean} choices.marketing
 * @returns {object} the stored record
 */
export function setTrackingConsent(choices) {
  const record = {
    analytics: choices.analytics === true,
    marketing: choices.marketing === true,
    region: detectRegion(),
    timestamp: new Date().toISOString(),
    version: TRACKING_CONSENT_VERSION,
  };

  omega.storage.set(TRACKING_CONSENT_KEY, record);
  notify(record);

  return record;
}

/**
 * Forget the decision — the visitor reopened the banner to answer again. The
 * region default applies until they do.
 * @returns {object} the consent now in effect
 */
export function clearTrackingDecision() {
  omega.storage.remove(TRACKING_CONSENT_KEY);

  const record = getTrackingConsent();
  notify(record);

  return record;
}

/**
 * Subscribe to consent changes. Called with the record now in effect.
 * @param {Function} listener
 * @returns {Function} unsubscribe
 */
export function onTrackingConsentChange(listener) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

function notify(record) {
  listeners.forEach((listener) => {
    // One broken listener never costs the others their update — and never
    // costs the visitor the choice they just made.
    try {
      listener(record);
    } catch (e) {
      logger.error('A consent listener threw:', e);
    }
  });
}
