const jetpack = require('fs-jetpack');
const { loadHandler } = require('../../libraries/load-handler.js');

/**
 * Resolve the per-IP daily signup cap the beforeUserCreated guard enforces.
 *
 * Config home: targets.backend.auth.signup.maxPerIpPerDay, which the config
 * loader overlays at the top level like every other target key. Its default
 * lives in the @omega.js/config schema, which the loader merges lowest, so a
 * resolved config always carries the value; a config without it was never
 * resolved, and the guard refuses to run on a guess.
 *
 * @param {object} config - The resolved config (omega.config).
 * @returns {number} Signups allowed per client IP per day.
 */
function resolveSignupLimit(config) {
  const limit = config?.auth?.signup?.maxPerIpPerDay;

  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`[@omega.js/backend:auth] auth.signup.maxPerIpPerDay must resolve to a positive integer, got ${JSON.stringify(limit)}; the config was not loaded through @omega.js/config`);
  }

  return limit;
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
