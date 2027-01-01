/**
 * Background job: `data-copy`, the copy of a person's data as one private file. The nightly job
 * starts it for a request that has waited (events/cron/daily/data-requests.js).
 *
 * The request is `completed` once its file is whole, and the person is mailed. A copy that fails
 * leaves it `pending`, and the next night tries again. docs/backend/personal-data.md
 */
import { stamp } from '@omega.js/client/modules/stamp.js';
import { writeCopy } from '../libraries/person/copy.js';
import { copyFile, dropCopy, writeFile } from '../libraries/person/files.js';
import { accountButton, greetingOf, sendEmail } from '../libraries/person/send-email.js';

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

    const completed = await complete({ omega, ref, file: { path: file.name, size } });

    if (completed) {
      ctx.log(`Data request ${requestId}: the copy is ready, ${size} bytes`);

      // Of two jobs of one request the first one mails
      if (completed.isFirst) {
        await sendReadyEmail(ctx, user, requestId);
      }

      return { size };
    }
  }

  // Cancelled, or gone with its account, while this run wrote the file or after one that was cut off
  await dropCopy({ omega, uid, requestId });
  ctx.log(`Data request ${requestId} waits no more: no copy of it is kept`);

  return null;
};

/**
 * Say that the file is ready.
 * @returns {Promise<{ isFirst: boolean }|null>} Whether this run completed the request, or one before
 *   it had. Null for a request that is gone, or over
 */
function complete({ omega, ref, file }) {
  return omega.firebase.admin.firestore().runTransaction(async (transaction) => {
    const status = (await transaction.get(ref)).data()?.status;
    const isFirst = status === 'pending';

    if (!isFirst && status !== 'completed') {
      return null;
    }

    const now = stamp();

    // Of two jobs at once the second has written over the file of the first, and completes nothing
    transaction.update(ref, {
      file,
      'metadata.updated': now,
      ...(isFirst && { status: 'completed', 'metadata.completed': now }),
    });

    return { isFirst };
  });
}

/**
 * Say to the person that their copy is ready. It never rejects: the copy is there without its mail.
 */
function sendReadyEmail(ctx, user, requestId) {
  return sendEmail(ctx, 'sendReadyEmail', user, {
    to: user,
    categories: ['account/data-request-ready'],
    subject: `Your data is ready #${requestId}`,
    preview: 'The copy of your personal data can be downloaded now.',
    title: 'Your data is ready',
    message: `${greetingOf(user, 'the')} copy of your personal data is ready, and you can download it now.

Open your **account page** to download it. We do not send the data via email for security reasons.

- **Request reference:** #${requestId}
- **Account UID:** ${user.auth.uid}

If you did not make this request, please contact us immediately by replying to this email.`,
    button: accountButton(ctx, '#data-request'),
  });
}
