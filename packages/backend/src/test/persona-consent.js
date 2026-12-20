/**
 * The consent an ESTABLISHED persona carries: legal granted, so the frontend
 * consent guard lets every sign-in through, and marketing revoked.
 */

const { stamp } = require('@omega.js/client/modules/stamp.js');

/**
 * Canonical seeded-consent record (mirrors buildConsentRecord's granted
 * shape, source 'seed'): legal granted (the consent guard's requirement)
 * and marketing revoked (personas never join real marketing lists; the
 * _test.* block at the providers is the second fence).
 * @returns {object} consent user-doc section
 */
function seededConsent() {
  const granted = {
    ...stamp(),
    source: 'seed',
    ip: null,
    text: null,
  };
  const emptyMeta = { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null };

  return {
    legal: { status: 'granted', grantedAt: { ...granted } },
    marketing: { status: 'revoked', grantedAt: { ...emptyMeta }, revokedAt: { ...granted } },
  };
}

module.exports = { seededConsent };
