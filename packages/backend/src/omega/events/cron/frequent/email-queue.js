import moment from 'moment';
import { PROCESSING_LEASE_SECONDS } from '../helpers/marketing-campaigns.js';
import { SEND_AT_LIMIT } from '../../../libraries/email/constants.js';
import { mergeExisting } from '../../../libraries/existing-doc.js';
import Transactional from '../../../libraries/email/transactional/index.js';
// firebase-admin v13 dropped the admin.firestore.FieldValue static: import
// the modular way (same pattern as admin/send-email.js).
import { FieldValue } from 'firebase-admin/firestore';

// Permanent failures (bad data, deleted user) are removed immediately.
// Temporary failures (network, SendGrid outage) retry up to MAX_RETRIES
// before being removed. With the 10-minute cron cycle, 5 retries ≈ 50 minutes.
const MAX_RETRIES = 5;

/**
 * Email queue provider cron job: sends each `emails-queue` email now within
 * SendGrid's 71-hour window back through the full email.send() pipeline. Emails
 * land here when their `sendAt` passed that limit (email.js → saveToEmailQueue).
 *
 * Each email is claimed (`sendStartedAt`) before its send and removed after it, so
 * one whose removal never landed is never sent again: it is skipped while its claim
 * is under PROCESSING_LEASE_SECONDS old, and dropped once it is older.
 */
export default async ({ ctx, omega, context }) => {
  const admin = omega.firebase.admin;
  const now = moment().unix();
  const cutoff = moment().add(SEND_AT_LIMIT, 'hours').unix();

  // Query emails that are now within the SendGrid scheduling window
  const snapshot = await admin.firestore()
    .collection('emails-queue')
    .where('sendAt', '<=', cutoff)
    .limit(100)
    .get();

  if (snapshot.empty) {
    ctx.log('No queued emails ready to send');
    return;
  }

  ctx.log(`Processing ${snapshot.size} queued email(s)...`);

  const email = ctx.email;
  let sent = 0;
  let dropped = 0;
  let retried = 0;
  let skipped = 0;

  const results = await Promise.allSettled(snapshot.docs.map(async (doc) => {
    const named = nameOf(doc);
    const ref = doc.ref;
    const claim = await claimQueuedEmail(admin, ref, now);

    if (claim.skip) {
      ctx.log(`Queued email ${named} is being sent by another run, skipping`);
      skipped++;
      return;
    }

    if (claim.staleSince) {
      ctx.error(`Dropping queued email ${named}: its send started at ${moment.unix(claim.staleSince).toISOString()} and was never confirmed, so it may have gone out`);
      dropped++;
      return;
    }

    if (!claim.data) {
      return;
    }

    const { settings } = claim.data;
    const retries = claim.data.retries || 0;
    let result;

    // What the deletion of its last reader's account leaves behind
    if (!Transactional.hasRecipients(settings.to)) {
      ctx.log(`Dropping queued email ${named}: it has no reader left`);
      await ref.delete();
      dropped++;
      return;
    }

    try {
      result = await email.send(settings);
    } catch (e) {
      const isPermanent = e.code >= 400 && e.code < 500;

      if (isPermanent || retries >= MAX_RETRIES) {
        ctx.error(`Dropping queued email ${named} after ${retries} retries: ${e.message}`);
        await ref.delete();
        dropped++;
      } else {
        ctx.warn(`Queued email ${named} failed (retry ${retries + 1}/${MAX_RETRIES}): ${e.message}`);

        // One that went with its reader's account meanwhile is not tried again
        if (await mergeExisting(ref, { retries: retries + 1, lastError: e.message, sendStartedAt: FieldValue.delete() })) {
          retried++;
        } else {
          ctx.log(`Queued email ${named} is gone, so it is not tried again`);
          dropped++;
        }
      }

      return;
    }

    ctx.log(`Queued email ${named} ${result.status}`);
    sent++;

    // The send went out: a removal that fails leaves the claim, never a retry
    try {
      await ref.delete();
    } catch (e) {
      ctx.error(`Queued email ${named} was sent but not removed from the queue, its claim keeps it from sending again: ${e.message}`);
    }
  }));

  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      ctx.error(`Failed to process queued email ${nameOf(snapshot.docs[i])}: ${result.reason?.message}`, result.reason);
    }
  });

  ctx.log(`Completed! (${sent} sent, ${dropped} dropped, ${retried} retried, ${skipped} skipped)`);
};

// How a line names a queued email: its id, and whom it goes to in the mailer's own words, since
// one run handles many people's
function nameOf(doc) {
  return `${doc.id} (to=${Transactional.describeRecipients(doc.data().settings?.to)})`;
}

/**
 * Claim one queued email in a transaction that reads it again: `{ data }` once
 * `sendStartedAt` is written, `{ skip }` while another run's claim is under the lease,
 * `{ staleSince }` once that claim is older and the email is removed, `{}` when it is gone.
 */
function claimQueuedEmail(admin, ref, now) {
  return admin.firestore().runTransaction(async (tx) => {
    const fresh = await tx.get(ref);

    if (!fresh.exists) {
      return {};
    }

    const data = fresh.data();

    if (data.sendStartedAt && data.sendStartedAt > now - PROCESSING_LEASE_SECONDS) {
      return { skip: true };
    }

    if (data.sendStartedAt) {
      tx.delete(ref);
      return { staleSince: data.sendStartedAt };
    }

    tx.set(ref, { sendStartedAt: now }, { merge: true });

    return { data };
  });
}
