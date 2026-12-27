/**
 * The sign-up's mailing lists: only a person who ticked the marketing box joins them.
 */
const { validate, ALL_CHECKS } = require('../email/validation.js');
const { failedProviders } = require('../email/marketing/summarize-results.js');
const { instanceEnv } = require('../env.js');
const { isCapturing } = require('../capture-gate.js');

/**
 * Check the mailbox, then add the person to each marketing provider.
 *
 * @param {object} options - What a sign-up part is run with (libraries/signup/index.js)
 * @returns {Promise<void>}
 * @throws {Error} Naming the roles whose provider did not take the contact
 */
async function joinLists({ ctx, omega, uid, user }) {
  if (user.consent.marketing.status !== 'granted') {
    ctx.log(`Marketing lists of ${uid}: skipped, consent.marketing.status is "${user.consent.marketing.status}"`);
    return;
  }

  if (isCapturing(ctx)) {
    ctx.log(`Marketing lists of ${uid}: skipped (testing mode)`);
    return;
  }

  // The one place that pays for the mailbox check (NeverBounce/ZeroBounce)
  const validation = await validate(user.email, { checks: ALL_CHECKS, env: instanceEnv(omega), ctx });

  if (!validation.valid) {
    ctx.log(`Marketing lists of ${uid}: skipped, the address did not pass its checks:`, Object.keys(validation.checks).pop());
    return;
  }

  // One entry per role, or `{ blocked }` when the library's own gate held the contact back
  const failed = failedProviders(await ctx.email.sync(uid));

  if (failed) {
    throw new Error(`The ${failed.roles.join(' and ')} provider did not take the contact: ${failed.error}`);
  }
}

module.exports = { joinLists };
