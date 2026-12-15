/**
 * Shared pixel-token machinery: ONE acquisition flow for both halves of the
 * pair, the CREATE path (lib/pixel-provision.js) and the CHECK path here.
 *
 * The pixel ID is public config, since it ships in the frontend; the access
 * token is a secret in the brand .env, under the exact name @omega.js/backend
 * reads. Neither token has a practical validation API, so this is a presence
 * check plus the shared setup ask (lib/service-input.js), or the spec's own
 * `acquire` when the token is minted rather than pasted.
 */
const chalk = require('chalk').default;

const { serviceInputSpec } = require('../../../config.js');
const { requestServiceInput } = require('../../../lib/service-input.js');

/**
 * Make sure the provider's access token is in the environment, asking for
 * it when the run can prompt. Silent when the token is already set — the
 * caller reports it (the create path stays quiet, the check path prints its
 * ✓ line).
 *
 * @param {Object} context - Handler context
 * @param {Object} spec - A pixel spec ({ key, label, envVar, acquire?, instructions? })
 * @param {Object} [options] - { gate: false } when the caller already ran the
 *   Provide / Skip / Disable gate for this provider.
 * @returns {Promise<boolean>} - Whether the token is now in the run's env
 */
async function acquirePixelToken(context, spec, options = {}) {
  const { env = process.env } = context.options || {};
  if (env[spec.envVar]) {
    return true;
  }

  if (spec.acquire) {
    return spec.acquire(context, spec, options);
  }

  const gate = await requestServiceInput(context, serviceInputSpec('analytics', {
    names: [spec.envVar],
    label: spec.label,
    instructions: spec.instructions,
    gate: options.gate,
  }));

  return gate === null;
}

/**
 * Check one provider's pixel config + access token.
 *
 * @param {Object} context - Handler context
 * @param {Object} spec - { key, label, idLabel, envVar }
 * @returns {Object} - Handler return ({ output } / warned)
 */
async function ensurePixelToken(context, spec) {
  const { brandConfig, options = {} } = context;
  const { env = process.env } = options;
  const pixelId = brandConfig.analytics?.providers?.[spec.key]?.id;

  if (!pixelId) {
    console.log(chalk.dim(`      ⊘ ${spec.label} not configured (analytics.providers.${spec.key}.id)`));
    return {};
  }

  console.log(`      ${chalk.green('✓')} ${spec.idLabel}: ${chalk.cyan(pixelId)}`);

  const alreadySet = Boolean(env[spec.envVar]);
  if (!await acquirePixelToken(context, spec)) {
    return { status: 'warned', reason: `no ${spec.envVar} — the access token is not configured`, output: { [spec.key]: { pixelId, tokenConfigured: false } } };
  }

  if (alreadySet) {
    console.log(`      ${chalk.green('✓')} Access token configured (${chalk.cyan(spec.envVar)})`);
  }

  return { output: { [spec.key]: { pixelId, tokenConfigured: true } } };
}

module.exports = { acquirePixelToken, ensurePixelToken };
