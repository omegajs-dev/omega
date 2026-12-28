/**
 * GET /user - Resolve user account info
 * Returns the full resolved user object for authenticated users
 */
export default async ({ ctx, user }) => {

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Return full resolved user object. Never printed: it is the person's whole record
  return ctx.respond({ user }, { log: false });
};
