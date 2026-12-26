/**
 * The sign-up's last part: the brand's own `hooks/auth/on-signup.js`, when there is one.
 */
const { runAuthHook } = require('../../events/auth/utils.js');

/**
 * Run the hook with the finished record. A hook that throws is this part's failure, so the
 * sweep runs it again: a brand writes it so that a second run does no harm.
 *
 * @param {object} options - What a sign-up part is run with (libraries/signup/index.js)
 * @returns {Promise<void>}
 */
async function runSignupHook({ ctx, omega, user, context }) {
  await runAuthHook('on-signup', { ctx, omega, user, context });
}

module.exports = { runSignupHook };
