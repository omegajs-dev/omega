/**
 * POST /admin/users/sync - Sync Firebase Auth users to Firestore
 * Admin-only endpoint to synchronize user records
 */
import { mergeValue } from '@omega.js/config/merge';
import { ensureUserDoc, buildUserDoc } from '../../../../libraries/user-doc.js';

// metadata.tag of every doc this route writes
const SYNC_TAG = 'admin/users/sync';

export default async ({ ctx, omega, user, data, analytics }) => {
  const admin = omega.firebase.admin;

  // Require authentication (allow in dev)
  if (!user.authenticated && ctx.isProduction()) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Require admin (allow in dev)
  if (!user.roles.admin && ctx.isProduction()) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  // Get lastPageToken from meta/stats
  const metaDoc = await admin.firestore().doc('meta/stats').get().catch(e => e);

  if (metaDoc instanceof Error) {
    return ctx.respond(metaDoc.message, { code: 500 });
  }

  const metaData = metaDoc.data() || {};
  const lastPageToken = metaData?.syncUsers?.lastPageToken;
  let processedUsers = 0;

  ctx.log(`Running sync-users based on lastPageToken: ${lastPageToken}`);

  // List firebase auth users
  await omega.utilities.iterateUsers(
    async (batch, index) => {
      // Process each user in batch
      for (const authUser of batch.users) {
        try {
          if (await syncUser({ ctx, admin, authUser })) {
            ctx.log(`Synched user: ${authUser.uid}`);
            processedUsers++;
          }
        } catch (e) {
          ctx.error(`Failed to sync user: ${authUser.uid}`, e);
        }
      }

      // Save pageToken for resume
      if (batch.pageToken) {
        await admin.firestore().doc('meta/stats')
          .set({
            syncUsers: {
              lastPageToken: batch.pageToken,
            }
          }, { merge: true })
          .then(() => {
            ctx.log(`Saved lastPageToken: ${batch.pageToken}`);
          })
          .catch(e => {
            ctx.error('Failed to update lastPageToken', e);
          });
      }
    },
    { batchSize: 10, log: true, pageToken: lastPageToken }
  );

  ctx.log(`Processed ${processedUsers} users.`);

  // Track analytics
  analytics.event('admin/users/sync', { processed: processedUsers });

  return ctx.respond({ processed: processedUsers });
};

/**
 * Make the record of an account that has none, or fill in what a stored one lacks. Every
 * stored value wins, in a transaction, so a write that lands meanwhile is kept too.
 *
 * @returns {Promise<boolean>} Whether the account has a record: an anonymous one gets none
 */
async function syncUser({ ctx, admin, authUser }) {
  const { uid } = authUser;
  const { doc, wrote } = await ensureUserDoc({ ctx, admin, uid, user: authUser, tag: SYNC_TAG });

  if (!doc || wrote) {
    return wrote;
  }

  const ref = admin.firestore().doc(`users/${uid}`);
  const base = buildUserDoc({ ctx, user: authUser, tag: SYNC_TAG });

  return admin.firestore().runTransaction(async (transaction) => {
    const stored = (await transaction.get(ref)).data();

    if (!stored) {
      return false;
    }

    // A record from before there was a consent record says nothing about the terms, and the
    // users migration fills in only such a one: a "not agreed" from here would be nobody's answer
    const { consent, ...rest } = base;
    const lacked = stored.consent?.legal?.status ? base : rest;

    // A new doc ← the stored one (real values win) ← this write's own stamp
    transaction.set(ref, mergeValue(mergeValue(lacked, stored), {
      metadata: { updated: base.metadata.updated, tag: base.metadata.tag },
    }));

    return true;
  });
}
