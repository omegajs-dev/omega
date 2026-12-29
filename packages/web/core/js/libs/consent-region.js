/**
 * Which consent regime this visitor gets, off the browser's own timezone, so no
 * network call runs before consent exists (docs/shared/analytics.md, Consent).
 *
 * The opt-in tier is a STRICT ROSTER: `Europe/*` plus the zones below. A country
 * joins only when its law is VERIFIED to require opt-in consent for tracking
 * cookies. Quebec's does, but America/Montreal is an ALIAS of America/Toronto.
 *
 * A timezone we cannot place is opt-in, the only safe direction: a wrong
 * "opt-out" loads a tracker on someone the law protects.
 */

// The roster's zones outside the `Europe/` prefix, grouped by the country (and
// the law) that puts them here. Lowercased, because `Intl` accepts any casing
// (`europe/berlin`), so zone names are matched case-INSENSITIVELY.
const OPT_IN_ZONES = new Set([
  // EEA reach outside Europe/: Iceland, and the parts of EU countries that
  // Europe's zones do not name.
  'atlantic/reykjavik', // Iceland (EEA)
  'atlantic/canary',    // Spain
  'africa/ceuta',       // Spain
  'atlantic/madeira',   // Portugal
  'atlantic/azores',    // Portugal
  'asia/nicosia',       // Cyprus
  'asia/famagusta',     // Cyprus
  'america/guadeloupe', // France
  'america/martinique', // France
  'america/cayenne',    // France (French Guiana)
  'america/marigot',    // France (Saint Martin)
  'indian/reunion',     // France
  'indian/mayotte',     // France

  // Brazil — LGPD + ANPD cookie guidance: prior explicit consent for
  // non-essential cookies. All sixteen zones, because the law is national.
  'america/sao_paulo',
  'america/bahia',
  'america/fortaleza',
  'america/recife',
  'america/araguaina',
  'america/maceio',
  'america/belem',
  'america/santarem',
  'america/campo_grande',
  'america/cuiaba',
  'america/boa_vista',
  'america/porto_velho',
  'america/manaus',
  'america/eirunepe',
  'america/rio_branco',
  'america/noronha',

  // China — PIPL: opt-in consent is the default legal basis for tracking,
  // analytics and ads cookies.
  'asia/shanghai',
  'asia/urumqi',

  // South Korea — PIPA: prior specific consent for behavioral/identifiable
  // cookies; letting someone opt out after the cookie is set is not enough.
  'asia/seoul',
]);

const OPT_IN_PREFIX = 'europe/';

/**
 * The browser's IANA timezone, or '' when the environment has no answer.
 * @returns {string}
 */
export function detectTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (e) {
    // Intl missing or throwing is the "we do not know" case, not a crash.
    return '';
  }
}

/**
 * Whether a timezone names a zone the runtime recognizes at all. A string that
 * is not a real IANA zone tells us nothing about where the visitor is, so it
 * reads as unknown rather than as "not Europe".
 * @param {string} timeZone - an IANA timezone name
 * @returns {boolean}
 */
function isKnownZone(timeZone) {
  try {
    Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Does this visitor need to opt IN before any provider script loads?
 * @param {string} [timeZone] - IANA timezone; defaults to the browser's own
 * @returns {boolean} true for the strict roster and for anything unplaceable
 */
export function requiresOptIn(timeZone = detectTimeZone()) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) {
    return true;
  }

  const zone = timeZone.trim().toLowerCase();

  if (zone.startsWith(OPT_IN_PREFIX) || OPT_IN_ZONES.has(zone)) {
    return true;
  }

  return !isKnownZone(timeZone.trim());
}

/**
 * The region name the consent record stores.
 * @param {string} [timeZone] - IANA timezone; defaults to the browser's own
 * @returns {'opt-in'|'opt-out'}
 */
export function detectRegion(timeZone = detectTimeZone()) {
  return requiresOptIn(timeZone) ? 'opt-in' : 'opt-out';
}
