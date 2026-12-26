/**
 * POST /user/confirm-address - Mail the signed-in person the link that confirms their address
 *
 * The account page's button: the link the welcome mail carries, sent again on demand and to
 * the account's own address alone. A confirmed address gets no mail.
 */
import { mailConfirmLink } from '../../../libraries/confirm-address.js';
import rateLimits from '../../../libraries/rate-limits.js';

const { MARKETING_RATE_LIMIT } = rateLimits;

export default async ({ ctx, omega, user }) => {
  const uid = user.auth.uid;

  // Require authentication: the admin key alone is nobody
  if (!user.authenticated || !uid) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // The limit is EXPLICIT because this is a framework anti-abuse gate, not a plan feature
  try {
    await ctx.usage.consume('confirm-address', 1, { limit: MARKETING_RATE_LIMIT });
  } catch (e) {
    // Only a rate limit is a rate limit: a 500 from consume() must not come back as one
    if (e.code !== 429) {
      throw e;
    }

    return ctx.respond('Rate limit exceeded', { code: 429 });
  }

  const sent = await mailConfirmLink({ ctx, omega, uid });

  ctx.log(`confirm-address: ${uid} → ${sent ? 'sent' : 'nothing to confirm'}`);

  return ctx.respond({ sent });
};
