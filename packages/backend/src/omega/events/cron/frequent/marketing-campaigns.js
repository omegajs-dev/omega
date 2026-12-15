/**
 * Marketing campaigns cron job (omega_cronFrequent): sends what is past its sendAt and
 * still pending. The lifecycle, generators and recurrence:
 * docs/backend/marketing-campaigns.md.
 *
 * A campaign is CLAIMED in a transaction ('pending' to 'processing') before any work,
 * so overlapping runs never double-send, and a run that dies before its send
 * answered leaves it to the stale-lease reclaim. A permanent fault (an unknown type or generator, a CODED 400
 * from the send, the pipeline or a provider result) is marked 'failed', never
 * retried; every other failure is transient.
 */
import moment from 'moment';
import pushid from 'pushid';
import notification from '../../../libraries/notification.js';
import Marketing from '../../../libraries/email/marketing/index.js';
import { getNextFutureOccurrence } from '../../../libraries/email/constants.js';
import { ensureRecurringCampaigns } from '../../../libraries/email/recurring-campaigns.js';
import { marketingOn } from '@omega.js/config/env-when';
// firebase-admin v13 dropped the admin.firestore.FieldValue static: import
// the modular way (same pattern as admin/send-email.js).
import { FieldValue } from 'firebase-admin/firestore';
import { PROCESSING_LEASE_SECONDS, GENERATOR_MAX_ATTEMPTS, loadGenerators } from '../helpers/marketing-campaigns.js';

export default async ({ ctx, omega }) => {
  const admin = omega.firebase.admin;
  const now = Math.round(Date.now() / 1000);
  const collection = admin.firestore().collection('marketing-campaigns');

  // --- Ensure the recurring campaigns: create the missing, put enforced fields back ---
  if (marketingOn('campaigns')(omega.config)) {
    const { created, enforced } = await ensureRecurringCampaigns(admin, omega.config);

    if (created.length || enforced.length) {
      ctx.log(`Recurring campaigns: created [${created.join(', ')}], enforced fields put back on [${enforced.join(', ')}]`);
    }
  }

  // --- Reclaim stale processing leases (crashed or timed-out runs) ---
  // Single-equality query + in-memory cutoff — no composite index required.
  const processingSnapshot = await collection
    .where('status', '==', 'processing')
    .limit(50)
    .get();

  for (const doc of processingSnapshot.docs) {
    const startedAt = doc.data().processingStartedAt || 0;

    if (startedAt > now - PROCESSING_LEASE_SECONDS) {
      continue;
    }

    await doc.ref.set({
      status: 'pending',
      metadata: { updated: stamp() },
    }, { merge: true });

    ctx.log(`Reclaimed stale processing lease on ${doc.id} (started ${moment.unix(startedAt).toISOString()})`);
  }

  // --- Query campaigns that are ready to send ---
  const snapshot = await collection
    .where('status', '==', 'pending')
    .where('sendAt', '<=', now)
    .limit(20)
    .get();

  if (snapshot.empty) {
    ctx.log('No pending campaigns ready to send');
    return;
  }

  ctx.log(`Processing ${snapshot.size} campaign(s)...`);

  const email = ctx.email;

  const results = await Promise.allSettled(snapshot.docs.map(async (doc) => {
    const data = doc.data();
    const { settings, type, recurrence, generator } = data;
    const campaignId = doc.id;

    // Claim the campaign before doing ANY work. If another (overlapping) run
    // already claimed it, skip — this is what makes double-sends impossible.
    const claimed = await claimCampaign(admin, doc, now);

    if (!claimed) {
      ctx.log(`Campaign ${campaignId} already claimed by another run, skipping`);
      return;
    }

    ctx.log(`Processing campaign ${campaignId} (${type}): ${settings.name}`);

    // --- Generator campaigns: generate content + send in one shot ---
    if (generator) {
      // The brand turned its newsletter off: a recurring one skips its occurrence
      // (the doc kept), a one-off has no next occurrence and fails
      const newsletterOn = marketingOn('newsletter');
      if (generator === 'newsletter' && !newsletterOn(omega.config)) {
        if (!recurrence) {
          await failCampaign(doc, ctx, campaignId, `The newsletter is off (${newsletterOn.path} is false)`);
          return;
        }

        const nextSendAt = await advanceOccurrence(doc, data, now);

        ctx.log(`Newsletter is off (${newsletterOn.path}: false) on ${campaignId}, skipping to next occurrence: ${moment.unix(nextSendAt).toISOString()}`);
        return;
      }

      const generators = loadGenerators();

      if (!generators[generator]) {
        await failCampaign(doc, ctx, campaignId, `Unknown generator "${generator}"`);
        return;
      }

      ctx.log(`Running generator "${generator}" for ${campaignId}...`);

      const generatedId = pushid();
      let generated;

      // The attempts ladder below only counts EMPTY generations, never a throw. A coded
      // 400 (a bad prompt) is permanent, so it is finalized here rather than reclaimed
      // forever; a rate limit, a 5xx or a network fault has no code and is retried.
      try {
        generated = await generators[generator].generate(omega, ctx, settings, {
          campaignId: generatedId,
          publishArticle: omega.isProduction(),
        });
      } catch (e) {
        if (!isConfigFault(e)) {
          throw e;
        }

        await failCampaign(doc, ctx, campaignId, e.message);
        return;
      }

      // Nothing generated (no sources, filter dropped everything, disabled in
      // test mode, ...). Retry next run — up to the attempts cap.
      if (!generated) {
        const attempts = (data.generatorAttempts || 0) + 1;

        if (attempts >= GENERATOR_MAX_ATTEMPTS) {
          if (recurrence) {
            const nextSendAt = await advanceOccurrence(doc, data, now);

            ctx.log(`Generator "${generator}" yielded nothing ${attempts}x on ${campaignId} — skipping to next occurrence: ${moment.unix(nextSendAt).toISOString()}`);
          } else {
            await failCampaign(doc, ctx, campaignId, `Generator "${generator}" yielded no content after ${attempts} attempts`);
          }

          return;
        }

        await doc.ref.set({
          status: 'pending',
          generatorAttempts: attempts,
          metadata: { updated: stamp() },
        }, { merge: true });

        ctx.log(`Generator "${generator}" returned no content for ${campaignId}, will retry next run (attempt ${attempts}/${GENERATOR_MAX_ATTEMPTS})`);
        return;
      }

      // Strip generation byproducts: bulky debug/asset fields stay OUT of the
      // send payload and the history doc's settings (article carries the full
      // post body; assets/meta are stored as their own fields below).
      const {
        images: _images,
        mjml: _mjml,
        structure: _structure,
        contentMarkdown: _contentMarkdown,
        article: _article,
        report,
        assets,
        meta,
        ...generatedSettings
      } = generated;

      ctx.log(`Generated content for ${campaignId}: "${generated.subject}"`);

      // Send immediately. The same coded-400 config faults reach this send as
      // the plain email dispatch below (identical sendCampaign() call), so it
      // gets the identical permanent-fault finalization.
      let campaignResults;

      try {
        campaignResults = await email.sendCampaign({ ...generatedSettings, sendAt: 'now' });
      } catch (e) {
        if (!isConfigFault(e)) {
          throw e;
        }

        await failCampaign(doc, ctx, campaignId, e.message);

        // The report still goes out, carrying the fault as the post's failure
        if (report) {
          await generators[generator].sendReport(omega, ctx, report, { success: false, error: e.message, code: e.code });
        }

        return;
      }

      const generatorFault = findConfigFault(campaignResults);

      if (generatorFault) {
        await failCampaign(doc, ctx, campaignId, generatorFault);
      } else {
        await endCampaign(doc, ctx, data, now, campaignResults);
      }

      // The report names the post this send published, so it waits for the send
      if (report) {
        await generators[generator].sendReport(omega, ctx, report, campaignResults.newsletter);
      }

      if (!generatorFault) {
        await storeHistory(admin, ctx, data, campaignResults, {
          settings: generatedSettings,
          assets: assets || null,
          meta: meta || null,
          generatedFrom: campaignId,
        });
      }

      return;
    }

    // --- Dispatch by type ---
    let campaignResults;

    try {
      if (type === 'email') {
        campaignResults = await email.sendCampaign({ ...settings, sendAt: 'now' });
      } else if (type === 'push') {
        const pushFilters = settings.test
          ? { owner: settings._testUid || null, ...settings.filters }
          : (settings.filters || {});

        campaignResults = {
          push: await notification.send(ctx, {
            title: settings.name,
            body: settings.subject || settings.body,
            icon: settings.icon || omega.config.brand?.images?.brandmark,
            clickAction: settings.clickAction || omega.config.brand?.url,
            filters: pushFilters,
          }),
        };
      } else {
        await failCampaign(doc, ctx, campaignId, `Unknown campaign type "${type}"`);
        return;
      }
    } catch (e) {
      // Transient faults rethrow into the stale-lease reclaim; a config hole
      // never heals, so it is finalized here instead of retried forever.
      if (!isConfigFault(e)) {
        throw e;
      }

      await failCampaign(doc, ctx, campaignId, e.message);
      return;
    }

    // sendCampaign() never throws a provider's error — it converts each one to
    // { success: false, error, code }. A carried 400 is the same permanent config
    // hole as a thrown one (missing brand.contact.email) and must not ride the
    // success:false path, which would advance a recurring campaign into the same failure.
    const configFault = findConfigFault(campaignResults);

    if (configFault) {
      await failCampaign(doc, ctx, campaignId, configFault);
      return;
    }

    await endCampaign(doc, ctx, data, now, campaignResults);

    // A one-off's own doc is its history
    if (recurrence) {
      await storeHistory(admin, ctx, data, campaignResults, { settings, recurringId: campaignId });
    }
  }));

  const sent = results.filter(r => r.status === 'fulfilled').length;
  const failed = results.filter(r => r.status === 'rejected').length;

  for (const r of results) {
    if (r.status === 'rejected') {
      // The campaign doc stays 'processing' — the stale-lease reclaim retries
      // it after PROCESSING_LEASE_SECONDS instead of every 10 minutes.
      ctx.error(`Failed to process campaign: ${r.reason?.message}`, r.reason);
    }
  }

  ctx.log(`Completed! (${sent} processed, ${failed} failed)`);
};

/**
 * Transactionally claim a pending campaign by flipping status to 'processing'.
 * Returns false when another run (or an earlier claim) got there first.
 */
function claimCampaign(admin, doc, now) {
  return admin.firestore().runTransaction(async (tx) => {
    const fresh = await tx.get(doc.ref);

    if (!fresh.exists || fresh.data().status !== 'pending') {
      return false;
    }

    tx.set(doc.ref, {
      status: 'processing',
      processingStartedAt: now,
      metadata: { updated: stamp() },
    }, { merge: true });

    return true;
  });
}

/**
 * A coded 400 is the framework's config-fault convention (the email library's
 * errorWithCode(..., 400), notification.js's missing-brand.url throw, the AI
 * library's invalid-request rejects). It marks a permanent fault — nothing
 * heals it but a human editing the config or the prompt.
 *
 * Takes a thrown error OR a provider result: sendCampaign() converts a
 * provider's throw into { success: false, error, code }, so the same fault
 * arrives either way.
 */
function isConfigFault(subject) {
  return subject?.code === 400;
}

/**
 * The message of the first config fault carried by a provider results object,
 * or undefined when there is none.
 */
function findConfigFault(campaignResults) {
  return Object.values(campaignResults).find(isConfigFault)?.error;
}

/**
 * Finalize a campaign that can never succeed (a config fault, an unknown type
 * or generator, a spent attempts cap, a one-off newsletter while it is off) so
 * it is never picked up again. A recurring campaign at a config fault fails
 * outright too: its next occurrence would just meet the same hole.
 */
async function failCampaign(doc, ctx, campaignId, message) {
  await doc.ref.set({
    status: 'failed',
    error: message,
    metadata: { updated: stamp() },
  }, { merge: true });

  ctx.log(`Campaign ${campaignId} marked failed: ${message}`);
}

/** The status a send's results store: `sent` when it counts as a success, else `failed`. */
function sentStatus(results) {
  return Marketing.campaignSucceeded(results) ? 'sent' : 'failed';
}

/**
 * Store the end state of a campaign whose send answered: a recurring one waits
 * for its next occurrence, a one-off is final. Always the FIRST write after the
 * send, so nothing that fails later leaves the campaign to the lease reclaim,
 * which would send it again.
 */
async function endCampaign(doc, ctx, data, now, results) {
  if (data.recurrence) {
    const nextSendAt = await advanceOccurrence(doc, data, now);

    ctx.log(`Recurring campaign ${doc.id} ${sentStatus(results)}, next: ${moment.unix(nextSendAt).toISOString()}`);
    return;
  }

  await doc.ref.set({
    status: sentStatus(results),
    results,
    generatorAttempts: FieldValue.delete(),
    metadata: { updated: stamp() },
  }, { merge: true });

  ctx.log(`Campaign ${doc.id} ${sentStatus(results)}`);
}

/**
 * Store one run's history doc: `record`, beside the fields every run stores. The
 * campaign is ended by then, so a write that fails is logged and costs that record
 * alone.
 */
async function storeHistory(admin, ctx, data, results, record) {
  const campaignId = record.generatedFrom || record.recurringId;

  try {
    await admin.firestore().doc(`marketing-campaigns/${pushid()}`).set({
      ...record,
      type: data.type,
      sendAt: data.sendAt,
      status: sentStatus(results),
      results,
      metadata: { created: stamp(), updated: stamp() },
    });
  } catch (e) {
    ctx.error(`Campaign ${campaignId} ${sentStatus(results)}, but its history was not stored: ${e.message}`, e);
  }
}

/**
 * Move a recurring campaign on to its next FUTURE occurrence, skipping every
 * missed one (no catch-up bursts): sendAt advances, the attempts counter
 * resets and status returns to 'pending'. Returns the new sendAt.
 */
async function advanceOccurrence(doc, data, now) {
  const nextSendAt = getNextFutureOccurrence(data.sendAt, data.recurrence, now);

  await doc.ref.set({
    status: 'pending',
    sendAt: nextSendAt,
    generatorAttempts: FieldValue.delete(),
    metadata: { updated: stamp() },
  }, { merge: true });

  return nextSendAt;
}

function stamp() {
  return {
    timestamp: new Date().toISOString(),
    timestampUNIX: Math.round(Date.now() / 1000),
  };
}
