/**
 * May something that needs the visitor's yes run here: the one rule for all that asks,
 * Google's ads and the recordings of visits (docs/shared/analytics.md § Consent).
 *
 * The answer itself is a website's, on its instance: `getTrackingConsent()` and
 * `onTrackingConsentChange()`. An app and an extension have no banner, so nobody is asked
 * there and it runs. A website page with no record to ask is a no.
 */

/**
 * Whether the answer in effect right now allows <category>.
 * @param {object} omega - the Omega instance
 * @param {string} category - 'analytics' | 'marketing'
 * @returns {boolean}
 */
export function allowsTracking(omega, category) {
  const record = omega.getTrackingConsent?.();

  return record
    ? record[category] === true
    : omega.utilities.getRuntime() !== 'web';
}

/**
 * Hear each later answer on <category>. Where there is no record to follow, none comes.
 * @param {object} omega - the Omega instance
 * @param {string} category - 'analytics' | 'marketing'
 * @param {(allowed: boolean) => void} listener
 * @returns {Function} ends the listening
 */
export function onTrackingAnswer(omega, category, listener) {
  const stop = omega.onTrackingConsentChange?.((record) => listener(record[category] === true));

  return stop || (() => {});
}
