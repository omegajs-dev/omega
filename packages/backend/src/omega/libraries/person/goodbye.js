/**
 * The goodbye to a person whose account is gone, said while everything of theirs can still be
 * read: the mailing lists, the referrer's list, the logs of the prune, the conversion, and the
 * brand's `on-delete` hook. The function of the deleted account says it. Where that one never
 * ran, or died half way, the deletion's job does. docs/backend/personal-data.md
 */
const { runAuthHook } = require('../../events/auth/utils.js');
const { forgetPruned } = require('../../events/cron/helpers/marketing-prune.js');
const { redactTextForLog } = require('../../helpers/log-redaction.js');
const { deliverConversion, delivered } = require('../analytics/conversions.js');
const { buildAttributionContext, buildIdentity } = require('../analytics/match-data.js');
const { failedProviders } = require('../email/marketing/summarize-results.js');
const { forgetReferral } = require('../signup/referral.js');

/**
 * Say it, and end only after all of it: a function that ended may do nothing more. An account
 * with no record is an anonymous visitor's, and gets none.
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The account
 * @param {object} [options.user] - Its Auth record as Google's event brings it. Without one the
 *   id and the address come from the person's own record
 * @param {object} options.context - The event's context, for the hook
 * @throws {Error} When there is no `user` and no record can be read. A part that fails is an error line
 */
async function sayGoodbye({ ctx, omega, uid, user, context }) {
  const { admin } = omega.firebase;

  const snapshot = await admin.firestore().doc(`users/${uid}`)
    .get()
    .catch((e) => {
      if (!user) {
        throw e;
      }

      ctx.error(`Goodbye of ${uid}: Failed to read the doc:`, e);
      return null;
    });

  if (snapshot && !snapshot.exists) {
    ctx.log(`Goodbye of ${uid}: there is no user doc, so there is nobody to say it to`);
    return;
  }

  const record = snapshot?.data();
  const person = user || { uid, email: record?.auth?.email };

  const farewells = Promise.all([
    leaveLists({ ctx, user: person }),
    trackDelete({ omega, ctx, user: person, record }),
    forgetReferral({ ctx, omega, uid, code: record?.attribution?.affiliate?.code }).catch((e) => {
      ctx.error(`Goodbye of ${uid}: they are still on the list of whoever brought them:`, redactTextForLog(e));
    }),
    forgetPruned({ admin, email: person.email }).catch((e) => {
      ctx.error(`Goodbye of ${uid}: their address is still in the logs of the marketing prune:`, redactTextForLog(e));
    }),
  ]);

  // The brand's hook: one that throws is logged and fails nothing
  await runAuthHook('on-delete', { omega, ctx, user: person, context }).catch((e) => {
    ctx.error(`Goodbye of ${uid}: Consumer hook error:`, e);
  });

  await farewells;
}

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
    ctx.log(`Goodbye of ${user.uid}: Marketing remove: ${Object.keys(results).length} provider(s)`);
    ctx.debug(`Goodbye of ${user.uid}: Marketing remove:`, results);

    if (failed) {
      ctx.error(`Goodbye of ${user.uid}: Marketing remove failed at ${failed.roles.join(', ')}: ${redactTextForLog(failed.error)}`);
    }
  } catch (e) {
    ctx.error(`Goodbye of ${user.uid}: Marketing remove failed:`, redactTextForLog(e));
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
 * @param {object} options.user - Whose account it was: the id, the address and the phone number.
 * @param {object} [options.record] - The user doc as it stood before deletion.
 * @returns {Promise<void>} Never rejects
 */
async function trackDelete({ omega, ctx, user, record }) {
  // A doc that could not be read may hold a refusal, so nothing is counted
  if (!record) {
    return;
  }

  try {
    await delivered(deliverConversion({
      event: 'user_delete',
      attribution: buildAttributionContext(record.attribution),
      // The doc as it stood, through the ONE match reader: a deletion is an
      // exclusion audience, and an exclusion nobody can be matched to excludes
      // nobody.
      identity: buildIdentity({ uid: user.uid, user: record, email: user.email, telephone: user.phoneNumber }),
      trackingConsent: record.trackingConsent,
      eventId: `user_delete.${user.uid}`,
      ctx: ctx,
      omega: omega,
    }));
  } catch (e) {
    ctx.error(`Goodbye of ${user.uid}: user_delete tracking failed:`, e);
  }
}

module.exports = { sayGoodbye };
