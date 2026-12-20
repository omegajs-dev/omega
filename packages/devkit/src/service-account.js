/**
 * The Firebase service-account key's ONE lookup, and the ONE spelling of every path
 * under the brand's secrets folder (the Google OAuth client's included).
 *
 * The key is a FILE the cloud manage service mints, never a `.env` value. Two
 * candidates, in order: the target root's own, then the brand's secrets folder, and
 * never the company's: a key belongs to one Firebase project. It lives here because
 * the shared secrets publisher reads it too, and devkit never requires a framework.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { findBrandRoot } = require('@omega.js/config');

// The brand-level home of every minted credential, and the two files in it.
const SECRETS_DIR = path.join('.omega', 'secrets');
const SERVICE_ACCOUNT_REL = path.join(SECRETS_DIR, 'service-account.json');
const GOOGLE_OAUTH_REL = path.join(SECRETS_DIR, 'google-oauth.json');

/**
 * The service-account key a target deploys with, or null when none is minted.
 *
 * @param {string} projectDir - The target root.
 * @returns {string|null} Absolute path to the key file.
 */
function resolveServiceAccountPath(projectDir) {
  const brandRoot = findBrandRoot(projectDir);

  return [
    path.join(projectDir, 'service-account.json'),
    brandRoot ? path.join(brandRoot, SERVICE_ACCOUNT_REL) : null,
  ].filter(Boolean).find((candidate) => jetpack.exists(candidate) === 'file') || null;
}

module.exports = { resolveServiceAccountPath, SECRETS_DIR, SERVICE_ACCOUNT_REL, GOOGLE_OAUTH_REL };
