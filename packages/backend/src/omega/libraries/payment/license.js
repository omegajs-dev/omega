/**
 * The payment half of the OMEGA license: a published install needs one to run the
 * payment system live. The CLI checks it at DEPLOY time (@omega.js/devkit/license)
 * and writes the verdict into the artifact's .env as OMEGA_LICENSE_STATUS; this
 * runtime never phones home.
 *
 * Only `keyless` refuses. ABSENT changes nothing, since only a deploy writes the key:
 * every local lane keeps working. The `test` provider is never gated either.
 */
const { envReader } = require('../env.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

/**
 * Refuse live payment processing on a keyless deploy.
 *
 * @param {string} provider - The provider being initialized (names the refusal).
 * @param {object} [options]
 * @param {object} [options.env] - The env object the verdict is read from (default `process.env`).
 * @throws {Error} UnlicensedPaymentsError (code 500) when the deploy was keyless.
 */
function assertLicensedPayments(provider, { env } = {}) {
  if (envReader({ env }).get('OMEGA_LICENSE_STATUS') !== 'keyless') { return; }

  const error = errorWithCode(
    `${provider} is disabled: this backend was deployed WITHOUT an OMEGA license, so live payment processing is off. `
    + 'A license is a subscription on omegajs.dev; put its account API key in the brand .env as OMEGA_LICENSE_KEY and deploy again. '
    + 'Test-mode payments keep working without one.',
    500,
  );
  error.name = 'UnlicensedPaymentsError';
  throw error;
}

module.exports = assertLicensedPayments;
