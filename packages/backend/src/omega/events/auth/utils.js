const jetpack = require('fs-jetpack');
const { loadHandler } = require('../../libraries/load-handler.js');
const { resolvedLimit } = require('../../helpers/resolved-config.js');

/**
 * The daily signup cap of one network the beforeUserCreated guard enforces, which a brand sets at
 * targets.backend.auth.signup.maxPerIpPerDay.
 *
 * @param {object} config - The resolved config (omega.config).
 * @returns {number} Signups allowed per client network per day.
 */
function resolveSignupLimit(config) {
  return resolvedLimit(config, 'auth.signup.maxPerIpPerDay');
}

/**
 * Run the consumer's auth hook at hooks/auth/{eventName}.js (authored under
 * src/, staged into dist/, which is omega.cwd at runtime), after the framework's
 * own work: before-create, before-signin, on-create, on-signup, on-delete. An ES
 * module through the one loader: `export default async ({ ctx, omega, user, context }) => {}`.
 *
 * A blocking hook (before-create, before-signin) may throw HttpsError to block the
 * operation. An on-signup that throws is run again; on-create's and on-delete's errors are logged.
 */
async function runAuthHook(eventName, args) {
  const { omega, ctx } = args;
  const hookPath = `${omega.cwd}/hooks/auth/${eventName}.js`;

  // Check if hook file exists
  if (!jetpack.exists(hookPath)) {
    return;
  }

  ctx.log(`${eventName}: Running consumer hook @ ${hookPath}`);

  // Load and execute: it takes the args object the @omega.js/backend handler received
  const hook = loadHandler(hookPath);
  await hook(args);

  ctx.log(`${eventName}: Consumer hook completed`);
}

module.exports = { runAuthHook, resolveSignupLimit };
