/**
 * The Firebase service-account key's ONE lookup, and the ONE spelling of every path
 * under the brand's secrets folder (the Google OAuth client's included).
 *
 * The key is a FILE the cloud manage service mints, never a `.env` value. The one
 * cascade answers it at two levels, the target root and then the brand's secrets
 * folder, never the company's: a key belongs to one Firebase project. It lives here
 * because the shared secrets publisher reads it too, and devkit never requires a framework.
 */
const path = require('node:path');
const { findBrandRoot, levelFile } = require('@omega.js/config');

// The key's own name, the same at both levels.
const SERVICE_ACCOUNT_FILE = 'service-account.json';

// The brand-level home of every minted credential, and the two files in it.
const SECRETS_DIR = path.join('.omega', 'secrets');
const SERVICE_ACCOUNT_REL = path.join(SECRETS_DIR, SERVICE_ACCOUNT_FILE);
const GOOGLE_OAUTH_REL = path.join(SECRETS_DIR, 'google-oauth.json');

/**
 * The service-account key a target deploys with, or null when none is minted.
 *
 * @param {string} projectDir - The target root.
 * @returns {string|null} Absolute path to the key file.
 */
function resolveServiceAccountPath(projectDir) {
  const brandRoot = findBrandRoot(projectDir);
  const key = levelFile(SERVICE_ACCOUNT_FILE, {
    targetRoot: projectDir,
    brandRoot: brandRoot && path.join(brandRoot, SECRETS_DIR),
    companyRoot: null,
  });

  return key && key.path;
}

module.exports = { resolveServiceAccountPath, SECRETS_DIR, SERVICE_ACCOUNT_REL, GOOGLE_OAUTH_REL };
