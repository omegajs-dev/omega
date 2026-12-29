import { holdDeletion, startDeletion } from '../../libraries/person/deletion-job.js';
import { sayGoodbye } from '../../libraries/person/goodbye.js';

/**
 * onDelete: once an account is gone from Firebase Auth, say goodbye to its person while
 * everything of theirs can still be read, and hold the deletion's job meanwhile. The job takes
 * the documents, and starts at the end, whatever failed before (docs/backend/personal-data.md).
 * `context` is an EventContext, NOT an AuthEventContext: no ipAddress, userAgent or locale.
 * What it and `user` carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const { admin } = omega.firebase;
  const { uid } = user;

  // The UID and nothing else: the UserRecord carries the email, the name and the
  // password hash, and Cloud Logging keeps a line for its whole retention window.
  // The record and the event context are one level down, at debug.
  ctx.log(`onDelete: ${uid}`);
  ctx.debug(`onDelete: ${uid} record`, user, context);

  const hold = () => holdDeletion({ ctx, admin, uid, made: user.metadata?.creationTime }).catch((e) => {
    throw new Error(`onDelete: The deletion of ${uid} could not be stored`, { cause: e });
  });

  // One that fails is tried once more below
  const job = await hold().catch((e) => { ctx.report(e); });

  // An event that comes late, or a second time: the job is on its way
  if (job?.goodbye) {
    ctx.log(`onDelete: The goodbye of ${uid} was said before, nothing more to do`);
    return;
  }

  try {
    await sayGoodbye({ ctx, omega, uid, user, context });
  } finally {
    // An event that fails is not sent again, and without a job nothing takes the documents
    if (!job) {
      await hold();
    }

    await startDeletion({ admin, uid, goodbye: true });
  }

  ctx.log(`onDelete: Completed for ${uid} (${Date.now() - startTime}ms)`);
};
