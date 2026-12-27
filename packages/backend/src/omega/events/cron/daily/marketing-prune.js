/**
 * Marketing contact pruning cron job: runs daily, acts on the UTC 1st of each month, and
 * is off until marketing.prune.enabled is true, and on a testing run. Strictly per role:
 * each provider's own engagement decides its own removals, paying customers are kept,
 * and removal is a DELETE, never an unsubscribe.
 *
 *   Stage 1: a re-engagement email to engagement_inactive_5m (excluding _6m),
 *            through the campaigns role, whose provider holds those segments.
 *   Stage 2: the campaigns provider deletes its brand-scoped _6m contacts.
 *   Stage 3: the newsletter provider deletes subscribers inactive by its own stats.
 * The stages: ../helpers/marketing-prune.js.
 */
import { stageReengage, stagePrune, stageNewsletterPrune } from '../helpers/marketing-prune.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { marketingOn } from '@omega.js/config/env-when';

export default async ({ ctx, omega }) => {
  if (new Date().getUTCDate() !== 1) {
    return;
  }

  const pruneOn = marketingOn('prune');
  if (!pruneOn(omega.config)) {
    ctx.log(`Marketing prune: disabled (${pruneOn.path} is not true)`);
    return;
  }

  // It mails and deletes a brand's real contacts, so no testing run starts it
  if (ctx.isTesting()) {
    ctx.log('Marketing prune: skipped on a testing run (extended included)');
    return;
  }

  const brand = omega.config?.brand;

  ctx.log(`Marketing prune: Starting monthly prune cycle for ${brand?.id || 'unknown'}`);

  // --- Stage 1: Re-engagement email ---
  try {
    await stageReengage(omega, ctx);
  } catch (e) {
    ctx.error('Marketing prune: Stage 1 (re-engagement) failed:', redactTextForLog(e.message));
  }

  // --- Stage 2: Delete SendGrid-inactive contacts from SendGrid ---
  // Each stage is caught on its own: the lanes are independent by design, so a
  // provider outage in one must never cost the others their monthly run.
  try {
    await stagePrune(omega, ctx);
  } catch (e) {
    ctx.error('Marketing prune: Stage 2 (SendGrid prune) failed:', redactTextForLog(e.message));
  }

  // --- Stage 3: Delete Beehiiv-inactive subscribers from Beehiiv ---
  try {
    await stageNewsletterPrune(omega, ctx);
  } catch (e) {
    ctx.error('Marketing prune: Stage 3 (Beehiiv prune) failed:', redactTextForLog(e.message));
  }

  ctx.log(`Marketing prune: Completed for ${brand?.id || 'unknown'}`);
};
