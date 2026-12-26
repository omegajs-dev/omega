/**
 * POST /admin/users - Make an account for somebody, or for a program
 *
 * `omega.createAccount()` over HTTP, for the admin key or an admin alone in EVERY
 * environment: `kind` says who the account is for, and a browser cannot claim to be a service.
 */

// Firebase's refusals of an address, or a uid, that has an account
const TAKEN = ['auth/email-already-exists', 'auth/uid-already-exists'];

export default async ({ ctx, omega, user, data, analytics }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Require admin
  if (!user.roles.admin) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  let uid;

  try {
    ({ uid } = await omega.createAccount({
      kind: data.kind,
      email: data.email,
      password: data.password || undefined,
      displayName: data.displayName || undefined,
      emailVerified: data.emailVerified === true,
    }));
  } catch (e) {
    if (TAKEN.includes(e.code)) {
      return ctx.respond(`There is an account for ${data.email} already`, { code: 409 });
    }

    // Firebase names a password or an address it does not take; createAccount() a missing kind
    if (e.code === 400 || `${e.code}`.startsWith('auth/invalid-')) {
      return ctx.respond(e.message, { code: 400 });
    }

    throw e;
  }

  // Track analytics
  analytics.event('admin/users', { kind: data.kind });

  return ctx.respond({ uid });
};
