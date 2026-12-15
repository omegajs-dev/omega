import { retryWrite, runAuthHook, MAX_RETRIES } from './utils.js';
import { buildUserDoc, isUserDoc, extractProviderName } from '../../libraries/user-doc.js';

/**
 * onCreate: create the user doc, for ALL user creations, the Admin SDK's included.
 * Non-critical work (welcome emails, marketing contact) belongs to the user/signup
 * endpoint, which the frontend calls after account creation.
 *
 * `context` is an EventContext, NOT an AuthEventContext: no ipAddress, userAgent or
 * locale. What it and `user` carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const admin = omega.firebase.admin;

  // The uid and nothing else, as the other three auth triggers log it. The full
  // UserRecord (passwordHash, providerData) and the event context are one level
  // down, at debug.
  ctx.log(`onCreate: ${user.uid}`);
  ctx.debug(`onCreate: ${user.uid} record`, user, context);

  // Skip anonymous users
  if (user.providerData?.every(p => p.providerId === 'anonymous')) {
    ctx.log(`onCreate: Skipping anonymous user ${user.uid} (${Date.now() - startTime}ms)`);
    return;
  }

  // Check if user doc already exists (handles test accounts, provider linking)
  const existingDoc = await admin.firestore().doc(`users/${user.uid}`)
    .get()
    .catch(e => {
      ctx.error(`onCreate: Failed to check existing doc for ${user.uid}:`, e);
      return null;
    });

  if (isUserDoc(existingDoc?.exists ? existingDoc.data() : null)) {
    ctx.log(`onCreate: User doc already exists for ${user.uid}, skipping creation (${Date.now() - startTime}ms)`);
    return;
  }

  // Extract the name from provider data (Google, Facebook, GitHub). The line says
  // WHETHER a name came back, never the name: it is PII, and Cloud Logging keeps it
  // (docs/shared/logging.md § PII and secrets).
  const providerName = extractProviderName(user);

  ctx.log(`onCreate: Inferred name from provider for ${user.uid}: ${providerName ? 'yes' : 'no'}`);
  ctx.debug(`onCreate: Inferred name from provider for ${user.uid}:`, providerName);

  // Build the user doc — the same shape the sign-in heal recreates when this doc
  // goes missing later ([#405](https://github.com/Omega-JS-Stack/omega/issues/405))
  const userRecord = buildUserDoc({ ctx, user: user, tag: 'auth:on-create' });

  // The UID and nothing else. The doc carries the email, the name, the signup IP
  // and the geolocation, and a backend line lands in Cloud Logging for the whole
  // retention window — so none of it rides this line
  // ([#641](https://github.com/Omega-JS-Stack/omega/issues/641)).
  ctx.log(`onCreate: Creating user doc for ${user.uid}`);

  // Write user doc with retry
  try {
    await retryWrite(ctx, 'onCreate', async () => {
      await admin.firestore().doc(`users/${user.uid}`).set(userRecord);
    });

    ctx.log(`onCreate: Successfully created user doc for ${user.uid} (${Date.now() - startTime}ms)`);
  } catch (error) {
    ctx.error(`onCreate: Failed to create user doc after ${MAX_RETRIES} retries:`, error);

    // Don't reject - the user was already created in Auth
    // The user/signup endpoint will handle creating the doc if it's missing
  }

  // The SERVER half of `sign_up` does NOT fire here: a trigger has no IP, user agent
  // or platform cookies, and the browser has not posted its attribution yet. It fires
  // from `routes/user/signup` (`libraries/analytics/signup.js`), so adding it here
  // would count every registration twice.

  // Run consumer hook (non-blocking — errors logged but don't fail)
  await runAuthHook('on-create', { omega, ctx, user, context }).catch(e => {
    ctx.error('onCreate: Consumer hook error:', e);
  });
};

