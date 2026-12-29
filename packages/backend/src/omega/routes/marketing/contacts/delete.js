/**
 * DELETE /marketing/contacts - Remove marketing contact
 * Admin-only endpoint to unsubscribe from newsletter
 *
 * Also mirrors consent.marketing.status = 'revoked' (source: 'admin') to the user doc
 * when the email maps to a user: otherwise the next sync (payment event, admin re-sync)
 * would re-add the contact the admin just removed.
 */
import { requireAdmin } from '../../../helpers/guards.js';
import { summarizeResults } from '../../../libraries/email/marketing/summarize-results.js';
import { mergeExisting } from '../../../libraries/existing-doc.js';
import { accountByEmail } from '../../../libraries/look-up.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  // Extract parameters
  const email = (data.email || '').trim().toLowerCase();

  // Validate email is provided
  if (!email) {
    return ctx.respond('Email is required', { code: 400 });
  }

  // The lines from here on name the account behind the address, where there is one
  const uid = await findAccount({ ctx, omega, email });
  ctx = ctx.forUser(uid);

  // Remove from providers
  const mailer = ctx.email;
  const providerResults = await mailer.remove(email, { uid });

  // Mirror the removal to the user doc's consent so future syncs hit the email
  // library's consent gate instead of silently re-adding the contact
  // (best-effort, silent when the email maps to no user)
  if (uid) {
    await mirrorRevokedConsent({ ctx, omega, email, uid });
  }

  // Log result: the person at debug alone
  ctx.log(`marketing/contacts delete result: ${summarizeResults(providerResults)}`);
  ctx.debug('marketing/contacts delete result:', {
    email,
    providers: providerResults,
  });

  // Track analytics
  analytics.event('marketing/contacts', { action: 'delete' });

  return ctx.respond({
    success: true,
    providers: providerResults,
  });
};

/**
 * The account behind the removed address.
 *
 * @returns {Promise<string|null>} Its uid, or null when there is none or the lookup failed.
 */
async function findAccount({ ctx, omega, email }) {
  const account = await accountByEmail(omega.firebase.admin, email).catch((e) => {
    ctx.error('marketing/contacts delete: Failed to look up user by email:', e);
    return null;
  });

  return account?.id || null;
}

/**
 * Write consent.marketing.status = 'revoked' (source: 'admin') to the account's user doc,
 * the marketing webhook providers' revoke write. `grantedAt` stays, for the record.
 */
async function mirrorRevokedConsent({ ctx, omega, email, uid }) {
  await mergeExisting(omega.firebase.admin.firestore().doc(`users/${uid}`), {
    consent: {
      marketing: {
        status: 'revoked',
        revokedAt: {
          ...ctx.meta.startTime,
          source: 'admin',
          ip: null,
          text: null,
        },
      },
    },
    metadata: ctx.metadata({ tag: 'marketing/contacts:delete' }),
  })
    .then(() => {
      ctx.log(`marketing/contacts delete: Mirrored revoked consent to user ${uid}`);
      ctx.debug(`marketing/contacts delete: The address of user ${uid}:`, email);
    })
    .catch((e) => {
      ctx.error(`marketing/contacts delete: Failed to mirror revoked consent to ${uid}:`, e);
    });
}
