/**
 * The credential scrub: an env copy with no machine credential in reach, for
 * every test run that must prove itself without one (the journey's runtime
 * legs, the onboard seams, the brand-template first run).
 */
const path = require('node:path');
const { ENV_SCHEMA } = require('@omega.js/config/env-schema');

// The name of a variable that holds a credential, or the path of one
const CREDENTIAL_SHAPE = /(TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|APIKEY|_KEY$|CLIENT_ID|CLIENT_SECRET|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS|SERVICE_ACCOUNT|AUTH)/i;

/**
 * Strip credential-shaped variables from an env copy, point each program omega
 * starts at an empty folder for its own sign-in (`signIn.store` of its env schema
 * row, `<homeRoot>/<program>`), and point GOOGLE_APPLICATION_CREDENTIALS at a file
 * under the root that is never created: Google's auth library reads that variable
 * first and fails on the missing file instead of falling back to the one under `$HOME`.
 *
 * @param {Object} env - Source environment (not mutated)
 * @param {string} homeRoot - Throwaway root for the programs' sign-in folders
 * @returns {Object} Scrubbed copy
 */
function scrubCredentialEnv(env, homeRoot) {
  if (!homeRoot) {
    throw new Error('scrubCredentialEnv needs a home root');
  }
  const scrubbed = {};
  for (const [name, value] of Object.entries(env)) {
    if (!CREDENTIAL_SHAPE.test(name)) {
      scrubbed[name] = value;
    }
  }
  for (const { signIn } of ENV_SCHEMA.filter((entry) => entry.signIn?.store)) {
    const [program] = signIn.run.split(' ');
    scrubbed[signIn.store] = path.join(homeRoot, program);
  }
  scrubbed.GOOGLE_APPLICATION_CREDENTIALS = path.join(scrubbed.CLOUDSDK_CONFIG, 'application_default_credentials.json');
  return scrubbed;
}

module.exports = { CREDENTIAL_SHAPE, scrubCredentialEnv };
