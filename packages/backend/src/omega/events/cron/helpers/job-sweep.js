/**
 * The one sweep of the job collections a Firestore trigger runs: each document carries
 * `status`, `retryCount` and `error`, and its trigger starts on `pending`. It lives outside
 * the schedule's folder, whose every file the cron runner runs as a job.
 */
const { redactTextForLog } = require('../../../helpers/log-redaction.js');
const { PROCESSING_LEASE_SECONDS } = require('./marketing-campaigns.js');

// A job is started again until it has burned this many tries.
// With the 10-minute cron cycle, 5 tries ≈ 50 minutes of recovery window.
const MAX_TRIES = 5;

// How many jobs of one status a sweep starts again, and how many it reads at a time
const SWEEP_LIMIT = 100;

// A job that came in longer ago than this is left alone: what it would do now, a mail or a
// conversion, comes too late to be anything but a surprise
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

// Firestore's codes for a document that changed, or went, since it was read
const MOVED_ON = [5, 9];

/**
 * Put a collection's stopped jobs of the last 7 days back to `pending`: each `failed` one, and
 * each `pending` or `processing` one untouched for PROCESSING_LEASE_SECONDS, whose lost run
 * counts as a try. At the ceiling a job is dead-lettered ONCE, loudly, and left for a human.
 *
 * @param {object} options - { admin, ctx, collection }: the firebase-admin app, the cron job's Context, the jobs
 * @param {function(object): string} options.describe - Names a job's own facts for the log, from its data
 * @param {number} [options.maxTries] - The ceiling. `options.retryFailed: false` leaves a `failed` job, and `options.reset` is written on one put back
 * @param {function({ ctx, ref, error }): Promise<boolean>} [options.giveUp] - Ends a job at the ceiling, or one
 *   `options.refusalOf` answers an `error` for, in place of the writes here, and answers whether it did
 * @param {{ status: string, seconds: number }} [options.waiting] - The status of a job that waits this long on purpose: its next run is no try
 */
async function sweepJobs({ admin, ctx: jobCtx, collection, describe, maxTries = MAX_TRIES, retryFailed = true, reset = {}, giveUp, refusalOf, waiting }) {
  const { jobs, terminal, tooOld } = await stoppedJobs(admin, collection, { retryFailed, waiting });
  const counts = { retried: 0, deadLettered: 0 };

  for (const { doc, lost, isDue } of jobs) {
    const data = doc.data();
    const ctx = jobCtx.forUser(data.owner);

    if (isDue) {
      if (await updateUnmoved(doc, { status: 'pending' })) {
        ctx.log(`Starting ${collection}/${doc.id} once more, as it waited for (${describe(data)})`);
      }

      continue;
    }

    const tries = (data.retryCount || 0) + (lost ? 1 : 0);
    const reason = lost ? `its run was lost while ${data.status}` : (data.error || 'no error recorded');
    const spent = tries >= maxTries;
    const refusal = await refusalOf?.({ ctx, job: data });

    if ((spent || refusal) && giveUp) {
      if (await giveUp({ ctx, ref: doc.ref, error: refusal || undefined })) {
        ctx.log(`Gave up ${collection}/${doc.id} after ${tries} attempts (${describe(data)})${refusal ? `: ${refusal.message}` : ''}`);
        counts.deadLettered++;
      }

      continue;
    }

    const update = spent
      ? { status: 'failed', retryCount: tries, deadLetter: true, ...(lost ? { error: reason } : {}) }
      : { status: 'pending', retryCount: tries, ...reset };

    if (!await updateUnmoved(doc, update)) {
      continue;
    }

    if (spent) {
      ctx.error(`Dead-lettering ${collection}/${doc.id} after ${tries} failed attempts (${describe(data)}): ${redactTextForLog(reason)}. It will NOT be retried again and needs manual reconciliation`);
      counts.deadLettered++;
    } else {
      ctx.log(`Retrying ${collection}/${doc.id} (attempt ${tries + 1}/${maxTries}): ${redactTextForLog(reason)}`);
      counts.retried++;
    }
  }

  jobCtx.log(`Swept ${collection}: ${counts.retried} retried, ${counts.deadLettered} dead-lettered, ${terminal} already dead-lettered`);

  if (tooOld) {
    jobCtx.log(`Left ${tooOld} of ${collection} alone: stopped for good, they came in more than 7 days ago`);
  }
}

/**
 * The jobs that stand still, each with `lost`: whether its run ended without a word, or with
 * `isDue`: it waited for this one. Beside them how many were left: `terminal`, dead-lettered
 * before, and `tooOld`, come in long ago.
 */
async function stoppedJobs(admin, collection, { retryFailed, waiting }) {
  const now = Date.now() / 1000;
  const left = { terminal: 0, tooOld: 0 };

  const recent = (doc) => {
    if (cameIn(doc) < now - MAX_AGE_SECONDS) {
      left.tooOld++;
      return false;
    }
    return true;
  };

  const failed = (doc) => {
    if (doc.data().deadLetter) {
      left.terminal++;
      return false;
    }
    return recent(doc);
  };

  const untouchedFor = (seconds) => (doc) => doc.updateTime.seconds <= now - seconds && recent(doc);
  const isStuck = untouchedFor(PROCESSING_LEASE_SECONDS);

  const [failures, due, ...stuck] = await Promise.all([
    retryFailed ? jobsWith(admin, collection, 'failed', failed) : [],
    waiting ? jobsWith(admin, collection, waiting.status, untouchedFor(waiting.seconds)) : [],
    jobsWith(admin, collection, 'pending', isStuck),
    jobsWith(admin, collection, 'processing', isStuck),
  ]);

  return {
    jobs: [
      ...failures.map((doc) => ({ doc, lost: false })),
      ...due.map((doc) => ({ doc, isDue: true })),
      ...stuck.flat().map((doc) => ({ doc, lost: true })),
    ],
    ...left,
  };
}

/**
 * Up to SWEEP_LIMIT jobs of one status that are `wanted`, page after page: the ones left alone
 * keep their status, so on one page they would hide the rest. They are told apart here and not
 * by the query, which would drop a job from before the field it asks for.
 */
async function jobsWith(admin, collection, status, wanted) {
  const query = admin.firestore().collection(collection).where('status', '==', status).limit(SWEEP_LIMIT);
  const found = [];

  for (let page = await query.get(); ; page = await query.startAfter(page.docs.at(-1)).get()) {
    found.push(...page.docs.filter(wanted));

    if (page.docs.length < SWEEP_LIMIT || found.length >= SWEEP_LIMIT) {
      return found.slice(0, SWEEP_LIMIT);
    }
  }
}

/** When a job came in, in seconds: as it says itself, else when its document was made. */
function cameIn(doc) {
  return doc.data().metadata?.created?.timestampUNIX || doc.createTime.seconds;
}

/**
 * Update a document only as it was read: one that changed, or was removed, meanwhile is left alone.
 *
 * @param {{ ref: object, updateTime: object }} doc - Its snapshot, or its ref and the time of its own last write
 * @param {object} update - The fields to change
 * @returns {Promise<boolean>} Whether it was updated
 */
async function updateUnmoved(doc, update) {
  try {
    await doc.ref.update(update, { lastUpdateTime: doc.updateTime });
    return true;
  } catch (e) {
    if (MOVED_ON.includes(e.code)) {
      return false;
    }
    throw e;
  }
}

module.exports = { sweepJobs, updateUnmoved };
