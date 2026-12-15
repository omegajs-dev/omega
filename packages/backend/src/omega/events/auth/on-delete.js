import { retryWrite, runAuthHook, MAX_RETRIES } from './utils.js';
import { deliverConversion } from '../../libraries/analytics/conversions.js';
import { buildAttributionContext, buildIdentity } from '../../libraries/analytics/match-data.js';

/**
 * onDelete: delete the user doc once its user is gone from Firebase Auth. `context` is
 * an EventContext, NOT an AuthEventContext: no ipAddress, userAgent or locale. What it
 * and `user` carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const admin = omega.firebase.admin;

  // The UID and nothing else: the UserRecord carries the email, the name and the
  // password hash, and Cloud Logging keeps a line for its whole retention window.
  // The record and the event context are one level down, at debug.
  ctx.log(`onDelete: ${user.uid}`);
  ctx.debug(`onDelete: ${user.uid} record`, user, context);

  // Check if user doc exists before attempting delete
  const existingDoc = await admin.firestore().doc(`users/${user.uid}`)
    .get()
    .catch(e => {
      ctx.error(`onDelete: Failed to check existing doc for ${user.uid}:`, e);
      return null;
    });

  if (!existingDoc || !existingDoc.exists) {
    ctx.log(`onDelete: User doc does not exist for ${user.uid}, skipping (${Date.now() - startTime}ms)`);
    return;
  }

  // Read the doc BEFORE it goes: the consent snapshot and the campaign that won
  // this account are the only record of either, and the delete below is the
  // moment they stop existing.
  const userDoc = existingDoc.data();

  // Delete user doc with retry
  try {
    await retryWrite(ctx, 'onDelete', async () => {
      await admin.firestore().doc(`users/${user.uid}`).delete();
    });

    ctx.log(`onDelete: Successfully deleted user doc for ${user.uid}`);
  } catch (error) {
    ctx.error(`onDelete: Failed to delete user doc after ${MAX_RETRIES} retries:`, error);

    // Don't reject - the user was already deleted from Auth
    // Just log the error and continue
    return;
  }

  // Remove marketing contact from all providers (non-blocking)
  if (user.email) {
    const email = ctx.email;
    email.remove(user.email)
      .then((r) => {
        // The uid and how many providers answered: each provider's own payload
        // carries the deleted user's address, so it goes to debug.
        ctx.log(`onDelete: Marketing remove for ${user.uid}: ${Object.keys(r).length} provider(s)`);
        ctx.debug('onDelete: Marketing remove:', r);
      })
      .catch((e) => ctx.error('onDelete: Marketing remove failed:', e));
  }

  // Send delete analytics (server-side only event)
  trackDelete({ omega, ctx, user, userDoc });

  // Run consumer hook (non-blocking — errors logged but don't fail)
  await runAuthHook('on-delete', { omega, ctx, user, context }).catch(e => {
    ctx.error('onDelete: Consumer hook error:', e);
  });

  ctx.log(`onDelete: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};

/**
 * Fire the canonical `user_delete` conversion (non-blocking), through the consent
 * gate, where an ABSENT snapshot grants. The dedupe id is `user_delete.<uid>`, so a
 * redelivered trigger reports the same event.
 *
 * @param {object} options
 * @param {object} options.omega - The Omega instance.
 * @param {object} options.ctx - The event context.
 * @param {object} options.user - The deleted Auth UserRecord.
 * @param {object} [options.userDoc] - The user doc as it stood before deletion.
 * @returns {void}
 */
function trackDelete({ omega, ctx, user, userDoc }) {
  try {
    deliverConversion({
      event: 'user_delete',
      attribution: buildAttributionContext(userDoc?.attribution),
      // The doc as it stood, through the ONE match reader: a deletion is an
      // exclusion audience, and an exclusion nobody can be matched to excludes
      // nobody ([#577](https://github.com/Omega-JS-Stack/omega/issues/577)).
      identity: buildIdentity({ uid: user.uid, user: userDoc, email: user.email, telephone: user.phoneNumber }),
      trackingConsent: userDoc?.trackingConsent,
      eventId: `user_delete.${user.uid}`,
      ctx: ctx,
      omega: omega,
    });
  } catch (e) {
    ctx.error(`onDelete: user_delete tracking failed for ${user.uid}:`, e);
  }
}
