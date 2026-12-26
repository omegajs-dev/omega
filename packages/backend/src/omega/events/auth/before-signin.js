/**
 * beforeUserSignedIn: the runner of the brand's `hooks/auth/before-signin.js`, and nothing
 * else. Google waits for it on every sign-in, so it reads nothing, writes nothing and loads
 * nothing more: the last activity is the browser's to report (routes/user/activity).
 * What `user` (AuthUserRecord) and `context` (AuthEventContext) carry: docs/backend/auth-hooks.md.
 */
import { runAuthHook } from './utils.js';

export default async ({ ctx, omega, user, context }) => {
  // The UID and nothing else: the record and the context carry the email, the name,
  // the IP and the credential, and Cloud Logging keeps a line for its whole
  // retention window. Both are one level down, at debug.
  ctx.log(`beforeSignIn: ${user.uid}`);
  ctx.debug(`beforeSignIn: ${user.uid} record`, user, context);

  // The hook can throw HttpsError to block the sign-in
  await runAuthHook('before-signin', { omega, ctx, user, context });
};
