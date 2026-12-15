/**
 * Attribution fold fix: converts the legacy `attribution.utm` blob into the
 * `attribution.first` + `attribution.last` every current reader expects. It is
 * the server-side mirror of @omega.js/web's migrateLegacyAttribution
 * (core/js/core/query-strings.js): keep the two folds identical.
 *
 * The blob only ever held the newest tagged visit, so the true first touch is
 * unrecoverable and both slots take the same one. What it never captured stays
 * omitted or null, never invented.
 */
const { FieldValue } = require('./migration-runner.js');

/**
 * Create a migration fix that folds a legacy `attribution.utm` blob into
 * `attribution.first` / `attribution.last` and deletes the blob.
 *
 * Idempotent: a document already carrying a touch keeps it (only a leftover
 * blob is dropped), and a document with no blob is a strict no-op — nothing,
 * including `attribution` itself, is ever synthesized.
 *
 * @returns {Function} Fix function for runMigration: (data) => updates or null
 */
function createAttributionFoldFix() {
  return (data) => {
    const attribution = data.attribution;
    if (!attribution || typeof attribution !== 'object') {
      return null;
    }

    const legacy = attribution.utm;
    if (!legacy || typeof legacy !== 'object') {
      return null;
    }

    // Already folded (by an earlier run, or by the client writing through) —
    // the touches are newer than this blob, so only the blob goes.
    if (attribution.first || attribution.last) {
      return { 'attribution.utm': FieldValue.delete() };
    }

    const touch = {
      ...(legacy.tags && Object.keys(legacy.tags).length > 0 ? { tags: legacy.tags } : {}),
      referrer: null,
      url: legacy.url || null,
      page: legacy.page || null,
      timestamp: legacy.timestamp || null,
    };

    return {
      'attribution.first': touch,
      'attribution.last': { ...touch },
      'attribution.utm': FieldValue.delete(),
    };
  };
}

module.exports = { createAttributionFoldFix };
