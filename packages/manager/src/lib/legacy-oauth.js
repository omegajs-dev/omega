/**
 * The one-time legacy OAuth-secret conversion, run when a brand is onboarded: a
 * carried `oauth.json` (`{ googleClientId, googleClientSecret }`) becomes the
 * `{ clientId, clientSecret }` file `GOOGLE_OAUTH_REL` names.
 *
 * No framework run reads an old shape beside the new one, so this is the only
 * code that knows the legacy filename and key names.
 */
const { basename, join } = require('node:path');
const jetpack = require('fs-jetpack');
const { SECRETS_DIR, GOOGLE_OAUTH_REL } = require('@omega.js/devkit/service-account');
const { writeJson } = require('@omega.js/devkit/write-json');

const LEGACY_FILE = 'oauth.json';
const CANONICAL_FILE = basename(GOOGLE_OAUTH_REL);

/**
 * Convert a carried legacy `oauth.json` into the canonical
 * `google-oauth.json`, then delete the legacy file (the conversion is
 * one-time, so a rerun finds nothing and reports a clean no-op).
 *
 * @param {string} brandRoot - The brand root directory.
 * @returns {{ converted: boolean, reason?: string }} `reason` names why a
 *   present legacy file was left alone.
 */
function convertLegacyOAuthSecret(brandRoot) {
  const legacyPath = join(brandRoot, SECRETS_DIR, LEGACY_FILE);
  const canonicalPath = join(brandRoot, GOOGLE_OAUTH_REL);

  if (!jetpack.exists(legacyPath)) {
    return { converted: false };
  }

  if (jetpack.exists(canonicalPath)) {
    return { converted: false, reason: `${CANONICAL_FILE} already exists — ${LEGACY_FILE} left for you to compare and delete` };
  }

  // A hand-carried file is external input: an unreadable or unrecognized one
  // is reported, never guessed at
  const legacy = jetpack.read(legacyPath, 'json');
  if (!legacy?.googleClientId || !legacy?.googleClientSecret) {
    return { converted: false, reason: `${LEGACY_FILE} carries no googleClientId/googleClientSecret pair` };
  }

  writeJson(canonicalPath, {
    clientId: legacy.googleClientId,
    clientSecret: legacy.googleClientSecret,
  });
  jetpack.remove(legacyPath);

  return { converted: true };
}

module.exports = { convertLegacyOAuthSecret };
