// An empty signing env var (a .env line like CSC_LINK="") is WORSE than an unset one:
// app-builder-lib only null-checks, so '' resolves to the PROJECT ROOT and the build dies
// with "<projectRoot> not a file".
//
// So an empty or whitespace-only value on these keys is deleted, and electron-builder's own
// auto-discovery applies. Returns the removed keys, for logging.

const { SIGNING_FILE_KEYS } = require('@omega.js/devkit/signing-env');

const SIGNING_ENV_KEYS = [
  ...SIGNING_FILE_KEYS,
  'CSC_KEY_PASSWORD',
  'CSC_INSTALLER_KEY_PASSWORD',
  'CSC_NAME',
  // electron-builder's OWN Windows cert name — @omega.js/desktop's signer reads
  // WIN_EV_TOKEN_PATH.
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'WIN_EV_TOKEN_PATH',
  'WIN_TIMESTAMP_URL',
  'SIGNTOOL_PATH',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
];

function sanitizeSigningEnv(env) {
  const removed = [];

  for (const key of SIGNING_ENV_KEYS) {
    if (typeof env[key] === 'string' && env[key].trim() === '') {
      delete env[key];
      removed.push(key);
    }
  }

  return removed;
}

module.exports = sanitizeSigningEnv;
module.exports.SIGNING_ENV_KEYS = SIGNING_ENV_KEYS;
