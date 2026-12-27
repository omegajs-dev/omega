/**
 * The Firebase service-account key a target deploys with.
 *
 * The key is a FILE the cloud manage service mints, never a `.env` value, and its env schema
 * row says where it is kept: the target root and then the brand's secrets folder, never the
 * company's, since a key belongs to one Firebase project. This lives here because the shared
 * secrets publisher reads it too, and devkit never requires a framework.
 */
const { findBrandRoot, envSchemaEntry, heldFile } = require('@omega.js/config');

const KEY = 'OMEGA_SERVICE_ACCOUNT_JSON';

// The key's name in a target root, and in the stage made from it
const SERVICE_ACCOUNT_FILE = envSchemaEntry(KEY).heldAt.target;

/**
 * The service-account key a target deploys with, or null when none is minted.
 *
 * @param {string} projectDir - The target root.
 * @returns {string|null} Absolute path to the key file.
 */
function resolveServiceAccountPath(projectDir) {
  return heldFile(KEY, { targetRoot: projectDir, brandRoot: findBrandRoot(projectDir) }).path;
}

module.exports = { resolveServiceAccountPath, SERVICE_ACCOUNT_FILE };
