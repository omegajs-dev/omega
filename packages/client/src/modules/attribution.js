/**
 * Where a visitor came from, for a browser surface: the campaign URL parameters,
 * @omega.js/analytics's one utm list, click-id list and GA4 campaign mapping, carried to
 * the bundle through this package's build (a page reaches @omega.js/analytics only through
 * here), and the ad platforms' own cookies.
 */
export { UTM_KEYS, CLICK_ID_KEYS, campaignParams } from '@omega.js/analytics/attribution';

// The ad platforms' own cookies, and the attribution key each rides under. Read
// FRESH at fire time and never persisted: a stale `_fbc` would match the wrong
// click. The browser only ever sends real cookies; building one from a click id
// is the server's half (@omega.js/backend's match-data.js).
export const PLATFORM_COOKIES = { _fbc: 'fbc', _fbp: 'fbp', _ttp: 'ttp' };

/**
 * The platform cookies present on this document right now: the one reader behind every
 * event, the sign-up's request and the checkout's intent.
 *
 * @returns {object} `{ fbc?, fbp?, ttp? }`, only the cookies that are set.
 */
export function readPlatformCookies() {
  const cookies = {};

  (document.cookie || '').split(';').forEach((entry) => {
    const separator = entry.indexOf('=');

    if (separator === -1) {
      return;
    }

    const key = PLATFORM_COOKIES[entry.slice(0, separator).trim()];
    const value = entry.slice(separator + 1).trim();

    if (key && value) {
      cookies[key] = value;
    }
  });

  return cookies;
}

/**
 * The attribution a request about this visitor carries: what the visits stored, with the
 * platform cookies as they stand now beside it. The stored object is never changed.
 *
 * @param {object} storage - the instance's storage module
 * @returns {object}
 */
export function currentAttribution(storage) {
  const stored = storage.get('attribution', {});
  const cookies = readPlatformCookies();

  return Object.keys(cookies).length ? { ...stored, cookies } : stored;
}
