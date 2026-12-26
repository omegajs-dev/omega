// The website's dev palette: the shared core (dev-palette-core.js) with what is the website's
// alone: the test accounts (dev-accounts.js), its storage, its ad match keys and its links.
// Development only: main.js imports this chunk when omega.isDevelopment().

// Libraries
import { replaceChildren } from '@omega.js/client/modules/dom.js';
import omega from '@omega.js/web/runtime';
import { ACCOUNT_STYLES, buildAccounts } from '__main_assets__/js/core/dev-accounts.js';
import { createDevPalette } from '__main_assets__/js/core/dev-palette-core.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { PLATFORM_COOKIES, readPlatformCookies } from '@omega.js/client/modules/attribution.js';
import { getTrackingConsent } from '__main_assets__/js/libs/tracking-consent.js';

const logger = createLogger('dev-palette');

/**
 * Storage: the client blob QA pokes at by hand. The dropdown lists All, then
 * every top-level key, re-read from the LIVE blob each time the panel opens.
 * No confirmation on Clear, since the whole surface is development-only.
 * @param {Document} doc
 * @returns {function(): Node} builds the section: the one node, its options read again.
 */
function storageSection(doc) {
  const storage = doc.createElement('div');
  storage.className = 'omega-devbar__fields';

  const target = doc.createElement('select');
  target.className = 'omega-devbar__select';
  target.setAttribute('aria-label', 'Storage target');

  const render = () => {
    const keys = Object.keys(omega.storage.get() || {});
    const previous = target.value;
    replaceChildren(target);

    const all = doc.createElement('option');
    all.value = '';
    all.textContent = `All (${keys.length} ${keys.length === 1 ? 'key' : 'keys'})`;
    target.append(all);

    keys.forEach((key) => {
      const option = doc.createElement('option');
      option.value = key;
      option.textContent = key;
      target.append(option);
    });

    // A re-render keeps the selection while its key still exists; a cleared
    // key falls back to All, which is the empty value.
    target.value = keys.includes(previous) ? previous : '';
  };

  const log = doc.createElement('button');
  log.type = 'button';
  log.className = 'omega-devbar__btn';
  log.textContent = 'Log';
  log.addEventListener('click', () => {
    const key = target.value;
    // The parsed value, never a JSON string: devtools renders it explorable.
    // An ARRAY path, not the bare string: storage paths are lodash paths, and
    // a top-level key carrying a dot would otherwise read a nested one.
    if (key) {
      logger.log(`storage.${key}:`, omega.storage.get([key]));
    } else {
      logger.log('storage:', omega.storage.get());
    }
  });

  const clear = doc.createElement('button');
  clear.type = 'button';
  clear.className = 'omega-devbar__btn';
  clear.textContent = 'Clear';
  clear.addEventListener('click', () => {
    const key = target.value;
    if (key) {
      // The same array-path rule as Log, for the same dotted-key reason.
      omega.storage.remove([key]);
    } else {
      omega.storage.clear();
    }
    render();
  });

  const actions = doc.createElement('div');
  actions.className = 'omega-devbar__grid';
  actions.append(log, clear);
  storage.append(target, actions);

  return () => {
    render();
    return storage;
  };
}

/**
 * Ad match keys: why a conversion matched, or did not, read LIVE when the panel
 * opens (consent, loaded pixels, platform cookies, stored attribution). KEY
 * NAMES ONLY, like the backend's fire log: a match value is personal data
 * whether it is hashed or not.
 * @param {Document} doc
 * @returns {Node}
 */
function buildMatch(doc) {
  // A consent record that cannot be READ (a private window, a jar the visitor
  // turned off) is what the facade treats as no consent, and here it must not
  // take the whole panel down with it.
  let consent = {};
  try {
    consent = getTrackingConsent();
  } catch (error) {
    consent = {};
  }

  const cookies = readPlatformCookies();
  const attribution = omega.storage.get('attribution', {}) || {};
  const touch = attribution.last || attribution.first || {};
  const pixels = [['gtag', typeof gtag === 'function'], ['fbq', typeof fbq === 'function'], ['ttq', typeof ttq !== 'undefined']];
  const present = Object.values(PLATFORM_COOKIES).filter((key) => cookies[key]);
  const missing = Object.values(PLATFORM_COOKIES).filter((key) => !cookies[key]);

  const match = doc.createElement('div');
  match.className = 'omega-devbar__who';
  match.textContent = [
    `consent: ${Object.keys(consent).filter((key) => consent[key] === true).join(', ') || 'none granted'}`,
    `pixels: ${pixels.filter(([, loaded]) => loaded).map(([name]) => name).join(', ') || 'none loaded'}`,
    `cookies: ${present.join(', ') || 'none'}${missing.length ? ` (missing ${missing.join(', ')})` : ''}`,
    `attribution: ${[...Object.keys(touch.tags || {}), ...Object.keys(touch.clickIds || {})].join(', ') || 'none stored'}`,
  ].join('\n');

  return match;
}

/**
 * The quick links to the site's own dev and admin pages.
 * @param {Document} doc
 * @returns {Node}
 */
function buildLinks(doc) {
  const links = doc.createElement('div');
  links.className = 'omega-devbar__grid';

  [
    ['Styleguide', '/test/styleguide'],
    ['Components', '/test/components'],
    ['Admin', '/admin'],
    ['Account', '/dashboard/account'],
    ['Emulator UI', 'http://127.0.0.1:4050'],
  ].forEach(([label, href]) => {
    const link = doc.createElement('a');
    link.className = 'omega-devbar__btn';
    link.textContent = label;
    link.href = href;
    if (href.startsWith('http')) {
      link.target = '_blank';
      link.rel = 'noopener';
    }
    links.appendChild(link);
  });

  return links;
}

/**
 * Boot the palette (called from main.js in development only).
 */
export default function devPalette() {
  createDevPalette(omega, {
    buildAccount: (panel) => buildAccounts(omega, panel),
    sections: [
      { id: 'storage', title: 'Storage', buildNode: storageSection(document) },
      { id: 'match', title: 'Ad match keys', buildNode: buildMatch },
      { id: 'links', title: 'Go to', buildNode: buildLinks, last: true },
    ],
    styles: ACCOUNT_STYLES,
  });
}
