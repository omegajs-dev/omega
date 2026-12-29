import { latestRequest } from './_latest.js';

/**
 * GET /user/data-request - Read the caller's most recent data request
 *
 * It answers the request with its stored status, or null for somebody who never asked:
 *   pending: submitted, waiting to be processed (omega_cronDaily sets it to 'completed' after 14 days)
 *   completed: GET /user/data-request/download answers the data
 */
export default async ({ ctx, omega, user }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Never printed: it holds the person's own words
  return ctx.respond({
    request: await latestRequest(omega, user.auth.uid),
  }, { log: false });
};
