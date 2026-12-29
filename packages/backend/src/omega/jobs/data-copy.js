/**
 * Background job: `data-copy`, the copy of a person's data as one private file. The nightly job
 * starts it for a request that has waited (events/cron/daily/data-requests.js).
 *
 * The request is `completed` once its file is whole. A copy that fails leaves it `pending`, and
 * the next night tries again. docs/backend/personal-data.md
 */
import { stamp } from '@omega.js/client/modules/stamp.js';
import { writeCopy } from '../libraries/person/copy.js';
import { copyFile, dropCopy, writeFile } from '../libraries/person/files.js';

export default async ({ ctx, omega, user, data: { requestId } }) => {
  const { uid } = user;
  const ref = omega.firebase.admin.firestore().doc(`data-requests/${requestId}`);
  const file = copyFile({ omega, uid, requestId });
  const found = (await ref.get()).data();

  // Another job of the same request has done it
  if (found?.status === 'completed') {
    return { size: found.file.size };
  }

  if (found?.status === 'pending') {
    const size = await writeFile(file, (stream) => writeCopy({ ctx, omega, uid, stream }));

    if (await complete({ omega, ref, file: { path: file.name, size } })) {
      ctx.log(`Data request ${requestId}: the copy is ready, ${size} bytes`);

      return { size };
    }
  }

  // Withdrawn, or gone with its account, while this run wrote the file or after one that was cut off
  await dropCopy({ omega, uid, requestId });
  ctx.log(`Data request ${requestId} waits no more: no copy of it is kept`);

  return null;
};

/**
 * Say that the file is ready.
 * @returns {Promise<boolean>} False for a request that is gone, or over
 */
function complete({ omega, ref, file }) {
  return omega.firebase.admin.firestore().runTransaction(async (transaction) => {
    const status = (await transaction.get(ref)).data()?.status;

    if (!['pending', 'completed'].includes(status)) {
      return false;
    }

    const now = stamp();

    // Of two jobs at once the second has written over the file of the first, and completes nothing
    transaction.update(ref, {
      file,
      'metadata.updated': now,
      ...(status === 'pending' && { status: 'completed', 'metadata.completed': now }),
    });

    return true;
  });
}
