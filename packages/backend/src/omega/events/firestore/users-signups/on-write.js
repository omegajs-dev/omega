import { FieldValue } from 'firebase-admin/firestore';
import { stamp } from '@omega.js/client/modules/stamp.js';
import account from '../../../helpers/account.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { getAuthUser } from '../../../libraries/auth-user.js';
import { takeJob } from '../../../libraries/take-job.js';
import { SIGNUP_JOBS } from '../../../libraries/user-doc.js';
import { PARTS, HOOK } from '../../../libraries/signup/index.js';

const { User } = account;

// Firestore's code for an update of a document that does not exist
const NOT_FOUND = 5;

/** The account was deleted while its job ran, and the job with it: nothing is left to do. */
class JobGone extends Error {}

/**
 * Firestore trigger: users-signups/{uid} onWrite, the slow work of a finished sign-up.
 *
 * It runs each part of libraries/signup that has no mark in `done`, then the brand's hook
 * once every other part has one. A part that fails stops no other: the job is `failed` and
 * the sweep (events/cron/frequent/sweep-jobs.js) starts it again. Every mark is an `update`,
 * so a job omega_authOnDelete removed never comes back.
 */
export default async ({ ctx, omega, change, context }) => {
  // Short-circuit: a deleted job, or one that waits for nobody
  if (change.after.data()?.status !== 'pending') {
    return;
  }

  const { uid } = context.params;
  const admin = omega.firebase.admin;
  const ref = admin.firestore().doc(`${SIGNUP_JOBS}/${uid}`);
  const job = await takeJob(admin, ref);

  if (!job) {
    ctx.log(`Sign-up job of ${uid}: another run has it`);
    return;
  }

  try {
    const errors = await runParts({ ctx, omega, uid, ref, job, context }).catch((e) => {
      if (e instanceof JobGone) {
        throw e;
      }

      ctx.error(`Sign-up job of ${uid} failed:`, redactTextForLog(e));
      return [e.message];
    });

    // The job holds no address, and a provider's refusal can quote the one it refused
    await updateJob(ref, errors.length
      ? { status: 'failed', error: redactTextForLog(errors.join('; ')), retryCount: (job.retryCount || 0) + 1 }
      : { status: 'completed', error: null, 'metadata.completed': stamp() });

    ctx.log(`Sign-up job of ${uid}: ${errors.length ? `failed (${errors.length} part(s))` : 'completed'}`);
  } catch (e) {
    if (!(e instanceof JobGone)) {
      throw e;
    }

    ctx.log(`Sign-up job of ${uid}: its account is gone, so it ends here`);
  }
};

/**
 * Run every part the job has no mark for.
 *
 * @returns {Promise<string[]>} What failed, a line per part
 * @throws {JobGone} When the account was deleted
 */
async function runParts({ ctx, omega, uid, ref, job, context }) {
  const admin = omega.firebase.admin;
  const authUser = await getAuthUser(admin, uid);

  if (!authUser) {
    await ref.delete();
    throw new JobGone();
  }

  const done = { ...job.done };
  const errors = [];

  const run = async (part) => {
    if (done[part.id]) {
      return;
    }

    try {
      // Read again for each part, since one fills what the next one reads
      const record = (await admin.firestore().doc(`users/${uid}`).get()).data();

      if (!record) {
        throw new Error(`users/${uid} does not exist`);
      }

      await runMarked(ref, part, { ctx, omega, uid, record, user: new User(record), authUser, context });
      done[part.id] = true;
    } catch (e) {
      if (e instanceof JobGone) {
        throw e;
      }

      ctx.error(`Sign-up job of ${uid}: the part ${part.id} failed:`, redactTextForLog(e));
      errors.push(`${part.id}: ${e.message}`);
    }
  };

  for (const part of PARTS) {
    await run(part);
  }

  if (!errors.length) {
    await run(HOOK);
  }

  return errors;
}

/**
 * Run one part and mark it: before, for one that must never happen twice, its mark taken
 * back when it fails, and after for every other.
 */
async function runMarked(ref, part, options) {
  const mark = `done.${part.id}`;

  if (!part.markFirst) {
    await part.run(options);
    await updateJob(ref, { [mark]: true });
    return;
  }

  await updateJob(ref, { [mark]: true });

  try {
    await part.run(options);
  } catch (e) {
    await updateJob(ref, { [mark]: FieldValue.delete() });
    throw e;
  }
}

/**
 * Change the job, as long as it is there.
 *
 * @throws {JobGone} When it was removed
 */
async function updateJob(ref, update) {
  try {
    await ref.update({ ...update, 'metadata.updated': stamp() });
  } catch (e) {
    throw e.code === NOT_FOUND ? new JobGone() : e;
  }
}
