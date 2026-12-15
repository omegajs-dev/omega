/**
 * The web host of the analytics facade, the ONE way a page counts anything
 * (docs/shared/analytics.md). It supplies what only a page can: the guarded
 * transport, the consent record read LIVE, and the captured attribution. A call
 * site names a CATALOG event, never a provider.
 *
 * Reach the package through @omega.js/client, never as a bare specifier:
 * `@omega.js/analytics` never publishes, so a consumer install holds it only as
 * the copy vendored into the client's dist. Identity is a setting, not an event,
 * so it lives here too; GA4's `user_id` alone is @omega.js/client's.
 */
import omega from '@omega.js/web/runtime';

import { analytics } from '@omega.js/client/modules/analytics.js';
import { getTrackingConsent } from '__main_assets__/js/libs/tracking-consent.js';

// The captured touch's utm keys → the flat campaign params the GA4 adapter
// lifts into the event payload (query-strings.js writes the utm names).
const CAMPAIGN_PARAMS = {
  source: 'utm_source',
  medium: 'utm_medium',
  campaign: 'utm_campaign',
  term: 'utm_term',
  content: 'utm_content',
};

// The ad platforms' own cookies, and the attribution key each rides under. Read
// FRESH at fire time and never persisted: a stale `_fbc` would match the wrong
// click. The browser only ever sends real cookies; building one from a click id
// is the server's half (@omega.js/backend's match-data.js).
export const PLATFORM_COOKIES = { _fbc: 'fbc', _fbp: 'fbp', _ttp: 'ttp' };

let configured = false;

/**
 * Wire the page's three seams into the facade. Idempotent — the boot calls it,
 * and every entry point below calls it too, so a fire can never beat it.
 * @returns {void}
 */
export function configureAnalytics() {
  if (configured) {
    return;
  }

  configured = true;

  analytics.configure({
    transport: analytics.transports.browser,
    // The gate reads its provider function on every event, so nothing has to
    // re-configure when the visitor answers the banner.
    consent: analytics.createConsentGate(readTrackingConsent),
    context: {
      runtime: 'web',
      // A getter, not a snapshot: attribution is captured per visit and the
      // platform cookies appear when their pixels load, both after this runs.
      get attribution() {
        return readAttribution();
      },
    },
  });
}

/**
 * The two seams below both READ CLIENT STORAGE, and a page's storage can fail
 * for reasons that have nothing to do with us — a private window, a full quota,
 * a jar the visitor turned off. Every one of these reads sits in front of the
 * thing the customer just pressed, so a throw would take the action with it: the
 * same shape as the blocked-global bug ([#306](https://github.com/Omega-JS-Stack/omega/issues/306)),
 * one layer up. Consent that cannot be read is NO consent — the safe direction,
 * and the only one an unreadable record can honestly claim.
 */
function readTrackingConsent() {
  try {
    return getTrackingConsent();
  } catch (e) {
    return { analytics: false, marketing: false };
  }
}

/** Attribution that cannot be read is simply absent — never a raise. */
function readAttribution() {
  try {
    return buildAttributionContext();
  } catch (e) {
    return {};
  }
}

/**
 * Fire a canonical event.
 *
 * @param {string} name - A canonical event name (the catalog is the SSOT).
 * @param {object} [params] - That event's canonical params.
 * @param {object} [options] - `{ eventId, providers }` for an event whose other
 *   half fires server-side (see the purchase pixel).
 * @returns {object} The facade's per-provider result.
 */
export function event(name, params = {}, options = {}) {
  configureAnalytics();

  return analytics.event(name, params, options);
}

/**
 * Attach the signed-in identity to everything counted after it.
 *
 * Each call is guarded on its own global, because a blocker takes one provider
 * without touching the others. Never await it in production: an auth transition
 * must not wait on a digest.
 *
 * @param {object|null} user - The signed-in user (`{ uid, email, phoneNumber }`), or null.
 * @returns {Promise<void>} Resolves once the pixels have been told, even when a digest failed.
 */
export function identify(user) {
  configureAnalytics();

  const userId = user?.uid;

  if (!userId) {
    reset();
    return Promise.resolve();
  }

  const email = user?.email;

  // GA4's `user_id` is NEVER set here: @omega.js/client's `setUserId()` sends the
  // DERIVED id every other surface sends. Both run off the same auth transition,
  // so a raw uid written here could win, and GA4 would hold an id no other
  // surface ever sends.
  if (typeof gtag === 'function') {
    gtag('set', {
      user_properties: {
        email_domain: email ? email.split('@')[1] : undefined,
      },
    });
  }

  return identifyPixels(userId, email, user?.phoneNumber);
}

/**
 * The pixels' half of the identity. Each key takes the shape its platform asks
 * for, and the server's match data sends the same values: a phone hashes as bare
 * digits for Meta and as E.164 for TikTok, and `external_id` is the raw uid for
 * Meta and its SHA-256 for TikTok. One platform's key sent to the other matches
 * nobody. No consent gate: a pixel only exists after a marketing grant.
 *
 * @param {string} userId - The raw uid.
 * @param {string} [email] - The account's email address.
 * @param {string} [phone] - Auth's `phoneNumber` (E.164), when the account has one.
 * @returns {Promise<void>} Resolves even when nothing could be hashed.
 */
async function identifyPixels(userId, email, phone) {
  const { sha256, normalizeEmail, normalizeExternalId, metaPhone, tiktokPhone } = analytics.identity;

  const keys = { emailHash: null, metaPhoneHash: null, tiktokPhoneHash: null, tiktokExternalIdHash: null };

  try {
    // A page's only digest is `crypto.subtle`, which is asynchronous — the one
    // reason this half of `identify()` is not synchronous like the gtag half.
    const [emailHash, metaPhoneHash, tiktokPhoneHash, tiktokExternalIdHash] = await Promise.all([
      sha256(normalizeEmail(email)),
      sha256(metaPhone(phone)),
      sha256(tiktokPhone(phone)),
      // TikTok's rule for external_id is the trim and nothing else — the same
      // normalizer the server's `hashExternalId()` runs before it hashes.
      sha256(normalizeExternalId(userId)),
    ]);

    Object.assign(keys, { emailHash, metaPhoneHash, tiktokPhoneHash, tiktokExternalIdHash });
  } catch (e) {
    // A digest that REFUSED. On an insecure origin there is no `crypto.subtle` and
    // `sha256()` answers null without throwing. Both paths cost only the HASHED
    // keys: the `||` on TikTok's `external_id` below covers them.
  }

  // With no digest, `external_id` still goes as the raw uid: Meta's own shape, and
  // one TikTok's pixel documents as accepted. An identity with only external_id is
  // worth more than one nobody ever sent.

  // Meta's advanced matching is re-`init`ed with the match keys; the pixel id
  // is the same one the consent-gated loader initialized with.
  if (typeof fbq === 'function' && metaPixelId()) {
    fbq('init', metaPixelId(), compact({
      external_id: userId,
      em: keys.emailHash,
      ph: keys.metaPhoneHash,
    }));
  }

  if (typeof ttq !== 'undefined' && typeof ttq.identify === 'function') {
    ttq.identify(compact({
      // The digest the Events API half sends, so one person is one person
      // across the two halves; the raw uid only when no digest exists at all.
      external_id: keys.tiktokExternalIdHash || userId,
      email: keys.emailHash,
      phone_number: keys.tiktokPhoneHash,
    }));
  }
}

/**
 * Forget the identity — the visitor signed out, and nothing counted after this
 * belongs to them.
 * @returns {void}
 */
export function reset() {
  configureAnalytics();

  // GA4 is not cleared here for the same reason it is not set in `identify()`:
  // @omega.js/client's `setUserId(null)` is what tells GA4 to stop attributing
  // to the person who just signed out, and it fires off the same transition.

  if (typeof fbq === 'function' && metaPixelId()) {
    fbq('init', metaPixelId(), {});
  }

  if (typeof ttq !== 'undefined' && typeof ttq.identify === 'function') {
    ttq.identify({});
  }
}

/** The brand's Meta pixel id, or '' when Meta is not configured. */
function metaPixelId() {
  return omega.config.analytics?.providers?.meta?.id || '';
}

/**
 * Only the keys that resolved to a value — a block carrying `ph: null` is noise
 * the platforms read as a field we tried and failed to send. The same shape the
 * server's match data compacts with.
 * @param {object} block - The match or attribution block.
 * @returns {object} The block without its empty keys.
 */
function compact(block) {
  return Object.fromEntries(Object.entries(block).filter(([, value]) => value !== undefined && value !== null));
}

/**
 * The flat attribution the adapters read: GA4 takes the campaign fields as
 * event params, Meta takes `fbc`/`fbp` and TikTok `ttclid`/`ttp` into the
 * descriptor's match block. Mirrors the backend's `buildAttributionContext()`
 * ([#385](https://github.com/Omega-JS-Stack/omega/issues/385)), two deliberate
 * differences: the browser sends only REAL cookies, and it carries no
 * `url`/`referrer` ([#497](https://github.com/Omega-JS-Stack/omega/issues/497)
 * added them server-side; browser pixels read the page themselves).
 *
 * @returns {object} Only the keys that resolved to a value.
 */
function buildAttributionContext() {
  const attribution = omega.storage.get('attribution', {});
  // Last touch when there is one, else first: last is only ever written by a
  // TAGGED visit (#384), so the fallback is what gives an organic-then-direct
  // visitor their campaign back.
  const touch = attribution?.last || attribution?.first || {};
  const tags = touch.tags || {};
  const clickIds = touch.clickIds || {};
  const cookies = readPlatformCookies();

  const context = {
    ...Object.fromEntries(
      Object.entries(CAMPAIGN_PARAMS)
        .map(([param, utmKey]) => [param, tags[utmKey]])
        .filter(([, value]) => !!value)
    ),
    fbc: cookies.fbc,
    fbp: cookies.fbp,
    ttclid: clickIds.ttclid,
    ttp: cookies.ttp,
    gclid: clickIds.gclid,
  };

  return compact(context);
}

/**
 * The platform cookies present on this document right now.
 *
 * Exported because the checkout's intent payload needs the same read at the
 * same moment — one reader, so a separator quirk cannot be fixed on one path
 * and left on the other.
 *
 * @returns {object} `{ fbc?, fbp?, ttp? }` — only the cookies that are set.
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
 * The provider rows the build bakes as `analytics.capabilities`. A config
 * without them was not baked by the build, so there is nothing to fall back to.
 * @returns {object} provider id → its row.
 */
export function getAnalyticsCapabilities() {
  const capabilities = omega.config.analytics?.capabilities;

  if (!capabilities) {
    throw new Error('analytics.capabilities is missing from the build config: the page cannot tell which consent category gates each provider');
  }

  return capabilities;
}
