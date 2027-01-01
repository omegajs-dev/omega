import { latestRequest } from './_latest.js';

/**
 * GET /user/data-request - Read the caller's most recent data request
 *
 * It answers the request with its stored status, or null for somebody who never asked:
 *   pending: submitted. Once it has waited, omega_cronDaily has the copy made, and it stays pending until that is done
 *   completed: GET /user/data-request/download answers a link to the copy
 *   expired: the copy was there for 30 days, and is deleted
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
