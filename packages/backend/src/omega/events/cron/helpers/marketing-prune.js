/**
 * The marketing prune's three stages (events/cron/daily/marketing-prune.js), and the way a
 * deleted person's address leaves its logs. They live outside the schedule's folder, whose
 * every file the cron runner runs as a job.
 * The contract: docs/backend/marketing-campaigns.md § Contact Pruning.
 */
const { FieldValue } = require('firebase-admin/firestore');
const Marketing = require('../../../libraries/email/marketing/index.js');
const { User } = require('../../../helpers/account.js');
const { instanceEnv } = require('../../../libraries/env.js');
const { accountByEmail } = require('../../../libraries/look-up.js');
const { redactResponseForLog, redactTextForLog } = require('../../../helpers/log-redaction.js');

// The Beehiiv lane's inactivity rule, mirroring the SendGrid engagement_inactive_6m
// segment (libraries/email/constants.js) with Beehiiv's own numbers: `received_gte: 5`
// (a quiet channel prunes nobody, which is the guard working) and the segment's
// `signup_date not_within 180d` grace period.
const NEWSLETTER_RECEIVED_FLOOR = 5;
const NEWSLETTER_MIN_AGE_DAYS = 180;

// How many Beehiiv subscribers are deleted at once. Each removal is TWO API
// calls (look up the subscription, then delete it), so 50 keeps the in-flight
// call count at the same 100 the SendGrid batch loop already uses.
const NEWSLETTER_DELETE_CHUNK = 50;

// Where the addresses a run took off the lists are kept, `<brand id>/runs/<month>`
const PRUNE_LOGS = 'marketing-prune-logs';

/**
 * Whether a stage skips its role because it is off, logging why.
 * @param {object} omega - The instance, whose config and env decide
 * @param {object} ctx - Assistant (for logging)
 * @param {string} role - The role word (`campaigns`, `newsletter`)
 * @returns {boolean}
 */
function skipsRole(omega, ctx, role) {
  const off = Marketing.rolesOff(omega.config, [role], { env: instanceEnv(omega) });

  if (off) {
    ctx.log(`Marketing prune: ${off}, skipping`);
  }

  return off !== null;
}

/**
 * Stage 1: Send re-engagement email to contacts inactive 5+ months
 * (excluding 6+ months, which stage 2 prunes). It goes through the campaigns
 * role alone, whose provider holds the engagement segments, and sendCampaign
 * scopes the audience to the brand.
 */
async function stageReengage(omega, ctx) {
  if (skipsRole(omega, ctx, 'campaigns')) {
    return;
  }

  ctx.log('Marketing prune: Stage 1: Re-engagement');

  const mailer = ctx.email;
  const brand = omega.config?.brand;

  const result = await mailer.sendCampaign({
    name: 'Re-engagement: Are you still with us?',
    subject: `We miss you at ${brand?.name || 'our service'}!`,
    preheader: 'Update your preferences or say goodbye',
    data: {
      content: {
        message: [
          '# We miss you!',
          '',
          'It\'s been a while since you\'ve opened one of our emails. We want to make sure we\'re sending you content you actually want.',
          '',
          '**If you\'d like to keep hearing from us**, simply open this email: no action needed!',
          '',
          'If we don\'t hear from you, we\'ll remove you from our mailing list next month to keep your inbox clean.',
          '',
          `Thanks for being part of the ${brand?.name || ''} community.`,
        ].join('\n'),
      },
    },
    sender: 'hello',
    segments: ['engagement_inactive_5m'],
    excludeSegments: ['engagement_inactive_6m'],
    // The engagement segments live on the campaigns provider alone
    providers: ['campaigns'],
    sendAt: 'now',
  });

  ctx.log('Marketing prune: Re-engagement result:', redactResponseForLog(result));
}

/**
 * Stage 2: Delete SENDGRID contacts inactive 6+ months in SENDGRID (brand-scoped).
 *
 * Uses createBrandScopedSegment to AND the engagement_inactive_6m query
 * with brand_id = '<brandId>', so each brand only prunes its own contacts.
 * Excludes paying customers (subscription_paid segment).
 * Logs deleted emails to Firestore for recoverability.
 *
 * Stops at SendGrid: the same emails stay in Beehiiv, which prunes on its own
 * engagement in stage 3.
 */
async function stagePrune(omega, ctx) {
  ctx.log('Marketing prune: Stage 2: Prune (SendGrid)');

  const brand = omega.config?.brand;
  const admin = omega.firebase.admin;

  if (!brand?.id) {
    ctx.error('Marketing prune: brand.id is missing, aborting to prevent account-global deletion');
    return;
  }

  if (skipsRole(omega, ctx, 'campaigns')) {
    return;
  }

  const campaignsProvider = Marketing.roleProvider('campaigns');
  const segmentIdMap = await campaignsProvider.resolveSegmentIds();
  const pruneSegmentId = segmentIdMap['engagement_inactive_6m'];

  if (!pruneSegmentId) {
    ctx.error('Marketing prune: engagement_inactive_6m segment not found in SendGrid');
    return;
  }

  // Brand-scope the prune segment
  const tempPrune = await campaignsProvider.createBrandScopedSegment(
    [pruneSegmentId],
    brand.id,
  );

  if (!tempPrune) {
    ctx.error('Marketing prune: Failed to create brand-scoped prune segment');
    return;
  }

  try {
    const exportResult = await campaignsProvider.getSegmentContacts(tempPrune.segmentId, 180000);

    if (!exportResult.success) {
      ctx.error('Marketing prune: Failed to export segment:', redactTextForLog(exportResult.error));
      return;
    }

    if (exportResult.contacts.length === 0) {
      ctx.log('Marketing prune: No contacts to prune');
      return;
    }

    // Exclude paying customers
    let contactsToPrune = exportResult.contacts;
    let skippedPaid = 0;

    const paidSegmentId = segmentIdMap['subscription_paid'];

    if (paidSegmentId) {
      const tempPaid = await campaignsProvider.createBrandScopedSegment(
        [paidSegmentId],
        brand.id,
      );

      // No paid segment to exclude means paying customers cannot be told apart
      if (!tempPaid) {
        ctx.error('Marketing prune: the subscription_paid segment has no usable query, so paying customers cannot be excluded; pruning nothing this run');
        return;
      }

      try {
        const paidExport = await campaignsProvider.getSegmentContacts(tempPaid.segmentId, 180000);

        // A failed export leaves paying customers unknown; an empty one has none
        if (!paidExport.success) {
          ctx.error(`Marketing prune: the subscription_paid export failed (${redactTextForLog(paidExport.error)}), so paying customers cannot be excluded; pruning nothing this run`);
          return;
        }

        if (paidExport.contacts.length > 0) {
          const paidEmails = new Set(paidExport.contacts.map(c => c.email));
          contactsToPrune = contactsToPrune.filter(c => !paidEmails.has(c.email));
          skippedPaid = exportResult.contacts.length - contactsToPrune.length;
          ctx.log(`Marketing prune: Excluded ${skippedPaid} paying customers`);
        }
      } finally {
        await tempPaid.cleanup();
      }
    }

    if (contactsToPrune.length === 0) {
      ctx.log('Marketing prune: No contacts to prune after paid exclusion');
      return;
    }

    const emails = contactsToPrune.map(c => c.email).filter(Boolean);

    ctx.log(`Marketing prune: Deleting ${contactsToPrune.length} contacts for ${brand.id}`);

    // Delete from SendGrid
    const ids = contactsToPrune.map(c => c.id).filter(Boolean);
    let totalDeleted = 0;

    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      const deleteResult = await campaignsProvider.bulkDeleteContacts(batch);

      if (deleteResult.success) {
        totalDeleted += batch.length;
      } else {
        ctx.error('Marketing prune: Batch delete failed:', redactTextForLog(deleteResult.error));
      }
    }

    ctx.log(`Marketing prune: Deleted ${totalDeleted} SendGrid contacts for ${brand.id}`);

    await logPrunedEmails(admin, ctx, brand.id, '', { emails, skippedPaid });
  } finally {
    await tempPrune.cleanup();
  }
}

/**
 * Stage 3: Delete BEEHIIV subscribers inactive by BEEHIIV's own engagement.
 *
 * Beehiiv reports lifetime per-subscriber stats, so a subscriber who has received
 * enough newsletters, has been on the list long enough, and has never once opened
 * or clicked is the Beehiiv-native shape of "gone". One publication belongs to one
 * brand, so the listing is brand-scoped by construction. Paying customers are
 * excluded as in stage 2, removal deletes the subscription (never unsubscribes it),
 * and the deleted emails are logged to Firestore for recoverability.
 */
async function stageNewsletterPrune(omega, ctx) {
  ctx.log('Marketing prune: Stage 3: Prune (Beehiiv)');

  const brand = omega.config?.brand;
  const admin = omega.firebase.admin;

  if (!brand?.id) {
    ctx.error('Marketing prune: brand.id is missing, aborting to prevent account-global deletion');
    return;
  }

  if (skipsRole(omega, ctx, 'newsletter')) {
    return;
  }

  const newsletterProvider = Marketing.roleProvider('newsletter');
  const listing = await newsletterProvider.listSubscriptions({
    status: 'active',
    expand: ['stats'],
  });

  if (!listing.success) {
    ctx.error('Marketing prune: Failed to list Beehiiv subscriptions:', redactTextForLog(listing.error));
    return;
  }

  const now = Date.now();
  const candidates = listing.subscriptions.filter(subscription => isNewsletterInactive(subscription, now));

  if (candidates.length === 0) {
    ctx.log(`Marketing prune: No Beehiiv subscribers to prune (${listing.subscriptions.length} scanned)`);
    return;
  }

  const { targets, skippedPaid } = await excludePayingSubscribers(admin, ctx, candidates);

  if (targets.length === 0) {
    ctx.log('Marketing prune: No Beehiiv subscribers to prune after paid exclusion');
    return;
  }

  ctx.log(`Marketing prune: Deleting ${targets.length} Beehiiv subscribers for ${brand.id} (${listing.subscriptions.length} scanned)`);

  const emails = [];

  for (let i = 0; i < targets.length; i += NEWSLETTER_DELETE_CHUNK) {
    const batch = targets.slice(i, i + NEWSLETTER_DELETE_CHUNK);
    const results = await Promise.allSettled(
      batch.map(({ email, uid }) => newsletterProvider.removeContact(email, { ctx: ctx.forUser(uid) }))
    );

    results.forEach((result, index) => {
      const { email, uid } = batch[index];
      const userCtx = ctx.forUser(uid);

      // `deleted`, not `success`: a subscriber who vanished between the listing
      // and the delete comes back { success: true, skipped: true }, and counting
      // that as a prune would log an email this run never removed
      if (result.status === 'fulfilled' && result.value?.deleted) {
        emails.push(email);
      } else if (result.status === 'fulfilled' && result.value?.skipped) {
        userCtx.log('Marketing prune: Beehiiv subscriber already gone, skipping');
        userCtx.debug('Marketing prune: Already gone from Beehiiv:', email);
      } else {
        // Beehiiv's own words can quote the address
        userCtx.error('Marketing prune: Beehiiv delete failed:', redactTextForLog(result.reason?.message || result.value?.error));
        userCtx.debug('Marketing prune: Beehiiv delete failed for:', email);
      }
    });
  }

  ctx.log(`Marketing prune: Deleted ${emails.length} Beehiiv subscribers for ${brand.id}`);

  await logPrunedEmails(admin, ctx, brand.id, '-newsletter', { emails, skippedPaid, provider: 'newsletter' });
}

/**
 * Split prune candidates into targets and paying customers to keep. Beehiiv
 * cannot see app subscriptions, so each email's user doc decides, by the User's
 * `active` (the subscription_paid segment's own conditions). No user doc keeps
 * it a target, as stage 2 goes on when its paid export is empty. A FAILED lookup
 * keeps the subscriber for this run, as stage 2 stops when that export fails;
 * the run logs how many it kept in one error line, their addresses at debug.
 * @param {object} admin - firebase-admin instance
 * @param {object} ctx - Assistant (for logging)
 * @param {Array<object>} candidates - Subscriptions inactive by Beehiiv's stats
 * @returns {{ targets: Array<{ email: string, uid?: string }>, skippedPaid: number }}
 */
async function excludePayingSubscribers(admin, ctx, candidates) {
  const targets = [];
  const unread = [];
  let skippedPaid = 0;

  for (let i = 0; i < candidates.length; i += NEWSLETTER_DELETE_CHUNK) {
    const batch = candidates.slice(i, i + NEWSLETTER_DELETE_CHUNK);
    const lookups = await Promise.allSettled(
      batch.map(subscription => accountByEmail(admin, subscription.email))
    );

    lookups.forEach((lookup, index) => {
      const { email } = batch[index];

      if (lookup.status === 'rejected') {
        unread.push({ email, error: lookup.reason });
        return;
      }

      const userDoc = lookup.value?.data();
      const uid = userDoc?.auth?.uid;

      // A user document the account model refuses (a legacy top-level `plan`)
      // cannot be judged paid or not, so its subscriber is kept and the rest
      // of the run goes on, the way abandoned-carts treats a bad document
      let paid;

      try {
        paid = !!userDoc && new User(userDoc).active;
      } catch (e) {
        const userCtx = ctx.forUser(uid);

        userCtx.error('Marketing prune: Skipping a Beehiiv subscriber, its user document did not load:', e.message);
        userCtx.debug('Marketing prune: Skipped for an unloadable user document:', email);
        return;
      }

      if (paid) {
        skippedPaid++;
      } else {
        targets.push({ email, uid });
      }
    });
  }

  if (skippedPaid > 0) {
    ctx.log(`Marketing prune: Excluded ${skippedPaid} paying customers`);
  }

  if (unread.length > 0) {
    ctx.error(`Marketing prune: Kept ${unread.length} Beehiiv subscribers this run, their paid lookup failed:`, unread[0].error?.message);
    ctx.debug('Marketing prune: Kept for a failed paid lookup:', unread.map(entry => entry.email));
  }

  return { targets, skippedPaid };
}

/**
 * Is this Beehiiv subscription prunable on BEEHIIV's own engagement?
 *
 * `expand[]=stats` reports lifetime counters, so "inactive" means never engaged at
 * all across a meaningful number of sends: stricter than SendGrid's 180-day window.
 * Stats the expand did not return leave the subscriber unjudgeable, and an
 * unjudgeable subscriber is never deleted.
 *
 * @param {object} subscription - A Beehiiv subscription with `stats` expanded
 * @param {number} now - Milliseconds since epoch
 * @returns {boolean}
 */
function isNewsletterInactive(subscription, now) {
  const stats = subscription?.stats;

  if (
    typeof stats?.emails_received !== 'number'
    || typeof stats?.open_rate !== 'number'
    || typeof stats?.click_through_rate !== 'number'
  ) {
    return false;
  }

  if (stats.emails_received < NEWSLETTER_RECEIVED_FLOOR) {
    return false;
  }

  // Beehiiv's `created` is unix SECONDS
  const createdAt = Number(subscription.created) * 1000;

  if (!createdAt || (now - createdAt) < (NEWSLETTER_MIN_AGE_DAYS * 24 * 60 * 60 * 1000)) {
    return false;
  }

  return stats.open_rate <= 0 && stats.click_through_rate <= 0;
}

/**
 * Log a lane's deleted emails to Firestore for recoverability: one doc per brand
 * per UTC month per lane (`suffix` keeps the two lanes apart). Non-fatal: a failed
 * log must never abort a prune that already deleted.
 * @param {object} admin - firebase-admin instance
 * @param {object} ctx - Assistant (for logging)
 * @param {string} brandId
 * @param {string} suffix - Lane suffix on the run doc id ('' for SendGrid)
 * @param {object} payload - Extra fields to store alongside the emails
 */
async function logPrunedEmails(admin, ctx, brandId, suffix, payload) {
  try {
    const now = new Date();
    const logKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

    await admin.firestore()
      .doc(`${PRUNE_LOGS}/${brandId}/runs/${logKey}${suffix}`)
      .set({
        brandId,
        date: now.toISOString(),
        count: payload.emails.length,
        ...payload,
      });

    ctx.log(`Marketing prune: Logged ${payload.emails.length} pruned emails to Firestore (${logKey}${suffix})`);
  } catch (e) {
    ctx.error('Marketing prune: Failed to write Firestore log:', e.message);
  }
}

/**
 * Take a deleted person's address out of every month's log. The others stay, and so does the
 * count of how many that month's run took off the lists.
 * @param {object} options
 * @param {object} options.admin - firebase-admin instance
 * @param {string} [options.email] - The address, none for an account without one
 * @returns {Promise<void>}
 */
async function forgetPruned({ admin, email }) {
  if (!email) {
    return;
  }

  const brands = await admin.firestore().collection(PRUNE_LOGS).listDocuments();

  await Promise.all(brands.map(async (brand) => {
    const { docs } = await brand.collection('runs').where('emails', 'array-contains', email).get();

    await Promise.all(docs.map(({ ref }) => ref.update({ emails: FieldValue.arrayRemove(email) })));
  }));
}

module.exports = {
  stageReengage,
  stagePrune,
  stageNewsletterPrune,
  forgetPruned,
  isNewsletterInactive,
  NEWSLETTER_RECEIVED_FLOOR,
  NEWSLETTER_MIN_AGE_DAYS,
};
