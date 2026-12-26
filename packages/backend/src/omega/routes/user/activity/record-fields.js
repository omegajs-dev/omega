/**
 * Pure helpers POST /user/activity builds its record with.
 */

// The shape of a grant or a refusal that never happened
const NEVER = { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null };

/**
 * The `personal.location` fields the request's geolocation can fill: the address
 * half of the ad-platform match keys (`libraries/analytics/match-data.js`) and the
 * email merge fields.
 *
 * The fill is per-field and never overwrites: an IP guess loses to anything the user set, in the
 * incoming settings or in the existing doc. Nothing to fill returns an EMPTY object, so the
 * write carries no `personal.location` key at all rather than a map of nulls.
 */
function locationFromGeolocation(geolocation, existingLocation) {
  const location = {};

  for (const field of ['country', 'region', 'city']) {
    if (existingLocation?.[field] || !geolocation?.[field]) {
      continue;
    }

    location[field] = geolocation[field];
  }

  return location;
}

/**
 * The canonical `consent` block of a person who just agreed (docs/backend/consent.md). A
 * marketing grant already on the record is never downgraded.
 *
 * @param {object} options
 * @param {object} options.ticks - { source, legal: { text }, marketing: { granted, text } }
 * @param {object} options.record - The stored record
 * @param {{ timestamp: string, timestampUNIX: number }} options.now
 * @param {string|null} options.ip - Where the request came from
 * @returns {{ legal: object, marketing: object }}
 */
function agreedConsent({ ticks, record, now, ip }) {
  const source = ticks.source || 'signup';
  // The server's time, never the client's. A sign-up is agreed to as the account is made,
  // the moment the users migration holds it to; the terms page takes the present
  const at = source === 'agree' ? now : (record.metadata?.created || now);
  const mark = (text) => ({ timestamp: at.timestamp, timestampUNIX: at.timestampUNIX, source, ip, text: text || null });
  const legal = { status: 'granted', grantedAt: mark(ticks.legal.text) };
  const stored = record.consent?.marketing;

  if (ticks.marketing?.granted === true) {
    return { legal, marketing: { status: 'granted', grantedAt: mark(ticks.marketing.text), revokedAt: { ...NEVER } } };
  }

  return {
    legal,
    marketing: stored?.status === 'granted' ? stored : { status: 'revoked', grantedAt: { ...NEVER }, revokedAt: mark(null) },
  };
}

module.exports = { locationFromGeolocation, agreedConsent };
