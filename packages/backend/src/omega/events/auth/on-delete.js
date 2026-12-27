import { runAuthHook } from './utils.js';
import { redactTextForLog } from '../../helpers/log-redaction.js';
import { removeUserDoc } from '../../libraries/user-doc.js';
import { failedProviders } from '../../libraries/email/marketing/summarize-results.js';
import { deliverConversion, delivered } from '../../libraries/analytics/conversions.js';
import { buildAttributionContext, buildIdentity } from '../../libraries/analytics/match-data.js';

/**
 * onDelete: delete the user doc and its sign-up job once the user is gone from Firebase
 * Auth, then take the address off the mailing lists and count the deletion, and end only
 * after both: a function that ended may do nothing more. `context` is an EventContext, NOT
 * an AuthEventContext: no ipAddress, userAgent or locale. What it and `user` carry:
 * docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const admin = omega.firebase.admin;

  // The UID and nothing else: the UserRecord carries the email, the name and the
  // password hash, and Cloud Logging keeps a line for its whole retention window.
  // The record and the event context are one level down, at debug.
  ctx.log(`onDelete: ${user.uid}`);
  ctx.debug(`onDelete: ${user.uid} record`, user, context);

  // Read the doc BEFORE it goes: the consent snapshot and the campaign that won
  // this account are the only record of either, and the delete below is the
  // moment they stop existing.
  const existingDoc = await admin.firestore().doc(`users/${user.uid}`)
    .get()
    .catch(e => {
      ctx.error(`onDelete: Failed to read the doc of ${user.uid}:`, e);
      return null;
    });

  try {
    await removeUserDoc({ ctx, admin, uid: user.uid });
  } catch (error) {
    // Don't reject - the user was already deleted from Auth
    ctx.error(`onDelete: Failed to delete the user doc of ${user.uid}:`, error);
    return;
  }

  if (existingDoc && !existingDoc.exists) {
    ctx.log(`onDelete: ${user.uid} had no user doc, nothing more to do (${Date.now() - startTime}ms)`);
    return;
  }

  ctx.log(`onDelete: Successfully deleted user doc for ${user.uid}`);

  const farewells = Promise.all([
    leaveLists({ ctx, user }),
    trackDelete({ omega, ctx, user, userDoc: existingDoc?.data() }),
  ]);

  // Run consumer hook: a hook that throws is logged and fails nothing
  await runAuthHook('on-delete', { omega, ctx, user, context }).catch(e => {
    ctx.error('onDelete: Consumer hook error:', e);
  });

  await farewells;

  ctx.log(`onDelete: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};

/**
 * Take the address off every mailing list. A provider that fails is an error line: the
 * account is gone all the same.
 */
async function leaveLists({ ctx, user }) {
  if (!user.email) {
    return;
  }

  try {
    const results = await ctx.email.remove(user.email, { uid: user.uid });
    const failed = failedProviders(results);

    // The uid and how many providers answered: each provider's own payload
    // carries the deleted user's address, so it goes to debug.
    ctx.log(`onDelete: Marketing remove for ${user.uid}: ${Object.keys(results).length} provider(s)`);
    ctx.debug('onDelete: Marketing remove:', results);

    if (failed) {
      ctx.error(`onDelete: Marketing remove failed for ${user.uid} at ${failed.roles.join(', ')}: ${redactTextForLog(failed.error)}`);
    }
  } catch (e) {
    ctx.error('onDelete: Marketing remove failed:', redactTextForLog(e));
  }
}

/**
 * Fire the canonical `user_delete` conversion through the consent gate, where an ABSENT
 * snapshot grants, and wait for the platforms. The dedupe id is `user_delete.<uid>`, so a
 * redelivered trigger reports the same event.
 *
 * @param {object} options
 * @param {object} options.omega - The Omega instance.
 * @param {object} options.ctx - The event context.
 * @param {object} options.user - The deleted Auth UserRecord.
 * @param {object} [options.userDoc] - The user doc as it stood before deletion.
 * @returns {Promise<void>} Never rejects
 */
async function trackDelete({ omega, ctx, user, userDoc }) {
  // A doc that could not be read may hold a refusal, so nothing is counted
  if (!userDoc) {
    return;
  }

  try {
    await delivered(deliverConversion({
      event: 'user_delete',
      attribution: buildAttributionContext(userDoc.attribution),
      // The doc as it stood, through the ONE match reader: a deletion is an
      // exclusion audience, and an exclusion nobody can be matched to excludes
      // nobody.
      identity: buildIdentity({ uid: user.uid, user: userDoc, email: user.email, telephone: user.phoneNumber }),
      trackingConsent: userDoc.trackingConsent,
      eventId: `user_delete.${user.uid}`,
      ctx: ctx,
      omega: omega,
    }));
  } catch (e) {
    ctx.error(`onDelete: user_delete tracking failed for ${user.uid}:`, e);
  }
}
