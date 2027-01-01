import { keepAccount } from '../../../libraries/person/deletion-request.js';

/**
 * DELETE /user/deletion - Take back the deletion the caller has asked for: "Keep my account"
 * It acts on the caller alone, and is a success where nothing waited too. Once the account is
 * being deleted it is a 409.
 */
export default async ({ ctx, omega, user }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const { uid } = user.auth;

  if (!await keepAccount({ omega, uid })) {
    return ctx.respond('Your account is being deleted now. This cannot be taken back.', { code: 409 });
  }

  ctx.log(`Account kept: ${uid}`);

  return ctx.respond({ success: true });
};
