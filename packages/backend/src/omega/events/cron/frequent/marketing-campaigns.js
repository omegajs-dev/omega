/**
 * Marketing campaigns cron job (omega_cronFrequent): sends what is past its sendAt and
 * still pending. The lifecycle, generators and recurrence:
 * docs/backend/marketing-campaigns.md.
 *
 * A campaign is CLAIMED in a transaction ('pending' to 'processing') before any work,
 * so overlapping runs never double-send, and stamps `sendStartedAt` right before its
 * send. A run that dies before that stamp leaves it to the stale-lease reclaim, which
 * sends it again; one that dies after it is never sent again by itself. A permanent
 * fault (an unknown type or generator, a CODED 400 from the send, a generator, a result
 * or the recurrence) is marked 'failed', never retried; any other failure is transient.
 */
import moment from 'moment';
import pushid from 'pushid';
import Marketing from '../../../libraries/email/marketing/index.js';
import { getNextFutureOccurrence } from '../../../libraries/email/constants.js';
import { ensureRecurringCampaigns, recurringOff } from '../../../libraries/email/recurring-campaigns.js';
import { instanceEnv } from '../../../libraries/env.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
// firebase-admin v13 dropped the admin.firestore.FieldValue static: import
// the modular way (same pattern as admin/send-email.js).
import { FieldValue } from 'firebase-admin/firestore';
import {
  PROCESSING_LEASE_SECONDS,
  GENERATOR_MAX_ATTEMPTS,
  CAMPAIGN_TYPES,
  loadGenerators,
  unconfirmedSendError,
  sendPushCampaign,
} from '../helpers/marketing-campaigns.js';
import { stamp } from '@omega.js/client/modules/stamp.js';

// Where an AI newsletter that names no list goes: never a campaign's own default list
const NEWSLETTER_ROLES = ['newsletter'];

export default async ({ ctx, omega }) => {
  const admin = omega.firebase.admin;
  const now = stamp().timestampUNIX;
  const collection = admin.firestore().collection('marketing-campaigns');

  // --- Ensure the recurring campaigns: create the missing, put enforced fields back ---
  const { created, enforced } = await ensureRecurringCampaigns(admin, omega.config);

  if (created.length || enforced.length) {
    ctx.log(`Recurring campaigns: created [${created.join(', ')}], enforced fields put back on [${enforced.join(', ')}]`);
  }

  // --- Reclaim stale processing leases (crashed or timed-out runs) ---
  // Single-equality query + in-memory cutoff: no composite index required.
  const processingSnapshot = await collection
    .where('status', '==', 'processing')
    .limit(50)
    .get();

  for (const doc of processingSnapshot.docs) {
    if ((doc.data().processingStartedAt || 0) > now - PROCESSING_LEASE_SECONDS) {
      continue;
    }

    await reclaimCampaign(admin, doc, ctx, now);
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
    const ref = doc.ref;

    // Claim the campaign before doing ANY work. If another (overlapping) run
    // already claimed it, skip: this is what makes double-sends impossible.
    const claimed = await claimCampaign(admin, ref, now);

    if (!claimed) {
      ctx.log(`Campaign ${campaignId} already claimed by another run, skipping`);
      return;
    }

    ctx.log(`Processing campaign ${campaignId} (${type}): ${settings.name}`);

    // --- Every role this campaign goes through is off, or omega's own switch is: nothing to send ---
    // The config alone decides for a newsletter: with no key it is still written, for an
    // upload by hand. A push, an unknown type and an unknown generator end on their own below.
    const isNewsletter = generator === 'newsletter';
    const isEmail = generator ? isNewsletter : type === 'email';
    const rolesOff = isEmail && Marketing.rolesOff(omega.config, isNewsletter ? NEWSLETTER_ROLES : settings.providers, {
      env: instanceEnv(omega),
      keys: !isNewsletter,
    });
    const off = rolesOff || recurringOff(omega.config, { id: campaignId, generator });

    if (off) {
      // A recurring one skips its occurrence, the doc kept; a one-off has no next one
      if (!recurrence) {
        await failCampaign(ref, ctx, off);
        return;
      }

      const words = await advanceOccurrence(ref, data, now);

      ctx.log(`Campaign ${campaignId}: ${off}, occurrence skipped, ${words}`);
      return;
    }

    // --- Generator campaigns: generate content + send in one shot ---
    if (generator) {
      const generators = loadGenerators();

      if (!generators[generator]) {
        await failCampaign(ref, ctx, `Unknown generator "${generator}"`);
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

        await failCampaign(ref, ctx, e.message);
        return;
      }

      // Nothing generated (no sources, filter dropped everything, disabled in
      // test mode, ...). Retry next run, up to the attempts cap.
      if (!generated) {
        const attempts = (data.generatorAttempts || 0) + 1;

        if (attempts >= GENERATOR_MAX_ATTEMPTS) {
          if (recurrence) {
            const words = await advanceOccurrence(ref, data, now);

            ctx.log(`Generator "${generator}" yielded nothing ${attempts}x on ${campaignId}, occurrence skipped, ${words}`);
          } else {
            await failCampaign(ref, ctx, `Generator "${generator}" yielded no content after ${attempts} attempts`);
          }

          return;
        }

        await ref.set({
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

      if (isNewsletter) {
        generatedSettings.providers ||= NEWSLETTER_ROLES;
      }

      ctx.log(`Generated content for ${campaignId}: "${generated.subject}"`);

      await markSendStarted(ref);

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

        await failCampaign(ref, ctx, e.message);

        // The report still goes out, carrying the fault as the post's failure
        if (report) {
          await generators[generator].sendReport(omega, ctx, report, { success: false, error: e.message, code: e.code });
        }

        return;
      }

      const generatorFault = findConfigFault(campaignResults);

      if (generatorFault) {
        await failCampaign(ref, ctx, generatorFault);
      } else {
        await endCampaign(ref, ctx, data, now, campaignResults);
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
    if (!CAMPAIGN_TYPES.includes(type)) {
      await failCampaign(ref, ctx, `Unknown campaign type "${type}"`);
      return;
    }

    await markSendStarted(ref);

    let campaignResults;

    try {
      if (type === 'email') {
        campaignResults = await email.sendCampaign({ ...settings, sendAt: 'now' });
      } else {
        campaignResults = await sendPushCampaign(ctx, omega, settings);
      }
    } catch (e) {
      // `sendStartedAt` is already written, so a rethrown fault reaches the reclaim
      // as a send that may have gone out: marked failed, never resent. A config
      // hole is finalized here with its own message.
      if (!isConfigFault(e)) {
        throw e;
      }

      await failCampaign(ref, ctx, e.message);
      return;
    }

    // sendCampaign() never throws a provider's error: it converts each one to
    // { success: false, error, code }. A carried 400 is the same permanent config
    // hole as a thrown one (missing brand.contact.email) and must not ride the
    // success:false path, which would advance a recurring campaign into the same failure.
    const configFault = findConfigFault(campaignResults);

    if (configFault) {
      await failCampaign(ref, ctx, configFault);
      return;
    }

    await endCampaign(ref, ctx, data, now, campaignResults);

    // A one-off's own doc is its history
    if (recurrence) {
      await storeHistory(admin, ctx, data, campaignResults, { settings, recurringId: campaignId });
    }
  }));

  const sent = results.filter(r => r.status === 'fulfilled').length;
  const failed = results.filter(r => r.status === 'rejected').length;

  for (const r of results) {
    if (r.status === 'rejected') {
      // The campaign doc stays 'processing': the stale-lease reclaim takes it
      // after PROCESSING_LEASE_SECONDS instead of every 10 minutes.
      ctx.error('Failed to process campaign:', redactTextForLog(r.reason));
    }
  }

  ctx.log(`Completed! (${sent} processed, ${failed} failed)`);
};

/**
 * Transactionally claim a pending campaign by flipping status to 'processing', and
 * clear the `sendStartedAt` of an earlier occurrence so this one starts clean.
 * Returns false when another run (or an earlier claim) got there first.
 */
function claimCampaign(admin, ref, now) {
  return admin.firestore().runTransaction(async (tx) => {
    const fresh = await tx.get(ref);

    if (!fresh.exists || fresh.data().status !== 'pending') {
      return false;
    }

    tx.set(ref, {
      status: 'processing',
      processingStartedAt: now,
      sendStartedAt: FieldValue.delete(),
      metadata: { updated: stamp() },
    }, { merge: true });

    return true;
  });
}

/**
 * Write down that the send is starting, right before it starts. A write that fails
 * throws before anything is sent, leaving the campaign to the stale-lease reclaim.
 */
async function markSendStarted(ref) {
  const started = stamp();

  await ref.set({
    sendStartedAt: started.timestampUNIX,
    metadata: { updated: started },
  }, { merge: true });
}

/**
 * Recover the campaign of a crashed or timed-out run, in one transaction that reads it
 * again and acts only while its claim is still the stale one this run found. With no
 * `sendStartedAt` it goes back to 'pending'. With one, it may have gone out, so it is
 * never sent again by itself: a one-off fails, and a recurring one stores a failed
 * history doc and moves on to its next occurrence.
 */
async function reclaimCampaign(admin, doc, ctx, now) {
  const ref = doc.ref;
  const staleClaim = doc.data().processingStartedAt || 0;

  const outcome = await admin.firestore().runTransaction(async (tx) => {
    const fresh = await tx.get(ref);

    if (!fresh.exists) {
      return null;
    }

    const data = fresh.data();

    if (data.status !== 'processing' || (data.processingStartedAt || 0) !== staleClaim) {
      return null;
    }

    if (!data.sendStartedAt) {
      tx.set(ref, { status: 'pending', metadata: { updated: stamp() } }, { merge: true });
      return {};
    }

    const error = unconfirmedSendError(data.sendStartedAt);

    if (!data.recurrence) {
      tx.set(ref, failedFields(error), { merge: true });
      return { error, words: 'marked failed' };
    }

    const origin = data.generator ? { generatedFrom: doc.id } : { recurringId: doc.id };
    const next = nextOccurrence(data, now);

    tx.set(admin.firestore().doc(`marketing-campaigns/${pushid()}`), {
      ...historyDoc(data, { settings: data.settings, ...origin }, 'failed'),
      error,
    });
    tx.set(ref, next, { merge: true });

    return { error, words: occurrenceWords(next) };
  });

  if (!outcome) {
    ctx.log(`Stale processing lease on ${doc.id} was already taken by another run, skipping`);
    return;
  }

  if (!outcome.error) {
    ctx.log(`Reclaimed stale processing lease on ${doc.id} (started ${moment.unix(staleClaim).toISOString()})`);
    return;
  }

  ctx.error(`Campaign ${doc.id} ${outcome.words}. ${outcome.error}`);
}

/**
 * A coded 400 is the framework's config-fault convention (errorWithCode(..., 400)
 * from @omega.js/client, and the AI library's invalid-request rejects).
 * It marks a permanent fault: nothing heals it but a human editing the config or
 * the prompt.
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
 * or generator, a spent attempts cap, a one-off while its roles are off) so
 * it is never picked up again. A recurring campaign at a config fault fails
 * outright too: its next occurrence would just meet the same hole.
 */
async function failCampaign(ref, ctx, message) {
  await ref.set(failedFields(message), { merge: true });

  ctx.log(`Campaign ${ref.id} marked failed: ${redactTextForLog(message)}`);
}

/** The fields a campaign that can never succeed ends on. */
function failedFields(message) {
  return { status: 'failed', error: message, metadata: { updated: stamp() } };
}

/** The status a send's results store: `sent` when it counts as a success, else `failed`. */
function sentStatus(results) {
  return Marketing.campaignSucceeded(results) ? 'sent' : 'failed';
}

/**
 * Store the end state of a campaign whose send answered: a recurring one waits
 * for its next occurrence, a one-off is final. Always the FIRST write after the
 * send, so nothing that fails later leaves the campaign to the lease reclaim.
 */
async function endCampaign(ref, ctx, data, now, results) {
  if (data.recurrence) {
    const words = await advanceOccurrence(ref, data, now);

    ctx.log(`Recurring campaign ${ref.id} ${sentStatus(results)}, ${words}`);
    return;
  }

  await ref.set({
    status: sentStatus(results),
    results,
    generatorAttempts: FieldValue.delete(),
    metadata: { updated: stamp() },
  }, { merge: true });

  ctx.log(`Campaign ${ref.id} ${sentStatus(results)}`);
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
      ...historyDoc(data, record, sentStatus(results)),
      results,
    });
  } catch (e) {
    ctx.error(`Campaign ${campaignId} ${sentStatus(results)}, but its history was not stored: ${e.message}`, e);
  }
}

/** One occurrence's history doc: `record` and its `status`, beside the occurrence's own fields. */
function historyDoc(data, record, status) {
  return {
    ...record,
    type: data.type,
    sendAt: data.sendAt,
    status,
    metadata: { created: stamp(), updated: stamp() },
  };
}

/**
 * Move a recurring campaign on to its next FUTURE occurrence, and return where it
 * went, in the words its log line ends on.
 */
async function advanceOccurrence(ref, data, now) {
  const next = nextOccurrence(data, now);

  await ref.set(next, { merge: true });

  return occurrenceWords(next);
}

/**
 * The fields of a recurring campaign's next FUTURE occurrence, every missed one
 * skipped (no catch-up bursts): sendAt advances, the attempts counter resets and
 * status returns to 'pending'. A recurrence with no next occurrence is a config
 * fault, so its campaign's fields are the failed ones.
 */
function nextOccurrence(data, now) {
  let sendAt;

  try {
    sendAt = getNextFutureOccurrence(data.sendAt, data.recurrence, now);
  } catch (e) {
    if (!isConfigFault(e)) {
      throw e;
    }

    return failedFields(e.message);
  }

  return {
    status: 'pending',
    sendAt,
    generatorAttempts: FieldValue.delete(),
    metadata: { updated: stamp() },
  };
}

/** Where nextOccurrence()'s fields leave a campaign. */
function occurrenceWords(next) {
  return next.status === 'failed'
    ? `marked failed: ${next.error}`
    : `next occurrence: ${moment.unix(next.sendAt).toISOString()}`;
}
