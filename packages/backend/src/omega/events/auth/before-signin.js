/**
 * beforeUserSignedIn: update last activity + send sign-in analytics. Fires on every
 * sign-in, including right after account creation. What `user` (AuthUserRecord) and
 * `context` (AuthEventContext) carry: docs/backend/auth-hooks.md.
 *
 * TODO: Add mailer.sync(uid) here with 1x/day rate limit to keep marketing
 * contact data (name, country, subscription fields) fresh between sessions.
 */
import { runAuthHook } from './utils.js';

export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const admin = omega.firebase.admin;

  // The UID and nothing else: the record and the context carry the email, the name,
  // the IP and the credential, and Cloud Logging keeps a line for its whole
  // retention window. Both are one level down, at debug.
  ctx.log(`beforeSignIn: ${user.uid}`);
  ctx.debug(`beforeSignIn: ${user.uid} record`, user, context);

  const now = new Date();

  // Update last activity and geolocation
  const update = await admin.firestore().doc(`users/${user.uid}`)
    .set({
      metadata: {
        updated: {
          timestamp: now.toISOString(),
          timestampUNIX: Math.round(now.getTime() / 1000),
        },
      },
      activity: {
        geolocation: {
          ip: context.ipAddress,
        },
        client: {
          userAgent: context.userAgent,
          language: context.locale,
        },
      },
    }, { merge: true })
    .catch(e => e);

  if (update instanceof Error) {
    ctx.error(`beforeSignIn: Failed to update user ${user.uid}:`, update);
    // Don't block sign-in for activity update failure
  } else {
    ctx.log(`beforeSignIn: Updated user activity`);
  }

  // Run consumer hook (can throw HttpsError to block sign-in)
  await runAuthHook('before-signin', { omega, ctx, user, context });

  ctx.log(`beforeSignIn: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};
