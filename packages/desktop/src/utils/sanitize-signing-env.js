// An empty signing env var (a .env line like CSC_LINK="") is WORSE than an unset one:
// app-builder-lib only null-checks, so '' resolves to the PROJECT ROOT and the build dies
// with "<projectRoot> not a file".
//
// So an empty or whitespace-only value on these keys is deleted, and electron-builder's own
// auto-discovery applies. Returns the removed keys, for logging.

const { ENV_SCHEMA } = require('@omega.js/config/env-schema');

// electron-builder's OWN names, which no env schema row knows: @omega.js/desktop's signer
// reads WIN_EV_TOKEN_PATH, never WIN_CSC_LINK
const ELECTRON_BUILDER_KEYS = ['CSC_NAME', 'WIN_CSC_LINK', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD'];

// The certificates service owns every key that signs or ships the app
const SIGNING_ENV_KEYS = ENV_SCHEMA
  .filter((entry) => entry.owner === 'certificates' && entry.targets.includes('desktop'))
  .map((entry) => entry.name)
  .concat(ELECTRON_BUILDER_KEYS);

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
