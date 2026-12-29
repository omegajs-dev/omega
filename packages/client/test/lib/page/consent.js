/**
 * The visitor's answer as a website's runtime hands it to the client: the record in effect,
 * and each later one. The client has none of its own, so a case that needs one gives it here.
 */

/**
 * @param {object} omega - The page's instance, which takes the runtime's two words.
 * @param {{analytics: boolean, marketing: boolean}} first - The record in effect at first.
 * @returns {(next: {analytics: boolean, marketing: boolean}) => void} Give another answer.
 */
export function giveRecord(omega, first) {
  const listeners = new Set();
  let record = first;
  omega.getTrackingConsent = () => record;
  omega.onTrackingConsentChange = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return (next) => {
    record = next;
    listeners.forEach((listener) => listener(record));
  };
}
