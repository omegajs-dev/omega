// firebase-admin's own `firestore` has no FieldValue on it: it comes from the module
import { FieldValue } from 'firebase-admin/firestore';
import { mailName } from '../../../../libraries/email/constants.js';
import { copyFile, fileLink } from '../../../../libraries/person/files.js';
import { latestRequest } from '../_latest.js';

const NOT_AVAILABLE = 'This download is no longer available. Please submit a new request.';

/**
 * GET /user/data-request/download - Get a link to the data of the caller's most recent data request
 *
 * The file is the one the background job `data-copy` wrote. Each call makes a new link, which ends
 * after some minutes, and counts as a download. A request that is still pending is a 400, one whose
 * file is gone a 410, and somebody who never asked gets `{ request: null }`.
 */
export default async ({ ctx, omega, user }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const request = await latestRequest(omega, uid);

  if (!request) {
    return ctx.respond({ request: null });
  }

  if (request.status === 'expired') {
    return ctx.respond(NOT_AVAILABLE, { code: 410 });
  }

  if (request.status !== 'completed') {
    return ctx.respond('Your data request is still being processed. Please check back later.', { code: 400 });
  }

  const file = copyFile({ omega, uid, requestId: request.id });
  const [isThere] = await file.exists();

  // The nightly job deletes the file before it ends the request
  if (!isThere) {
    return ctx.respond(NOT_AVAILABLE, { code: 410 });
  }

  const url = await fileLink({ file, name: `my-data-${ctx.meta.startTime.timestamp.split('T')[0]}.json` });

  await admin.firestore()
    .doc(`data-requests/${request.id}`)
    .update({ downloads: FieldValue.increment(1) });

  const downloads = (request.downloads || 0) + 1;

  ctx.log(`Data request ${request.id} downloaded by user ${uid} (download #${downloads})`);

  // Before the answer: a function that has answered may send nothing more
  await sendDownloadEmail(ctx, user, request.id, downloads);

  // Never printed: the link opens the person's whole account
  return ctx.respond({
    request: { ...request, downloads: downloads },
    url,
  }, { log: false });
};

/**
 * Send data download confirmation email. It never rejects: the data goes out without its mail.
 */
function sendDownloadEmail(ctx, user, requestId, downloads) {
  const mailer = ctx.email;
  const uid = user.auth.uid;
  const firstName = mailName(user.personal?.name?.first);
  const greeting = firstName ? `Hey ${firstName}, your` : 'Your';
  const downloadDate = ctx.meta.startTime.timestamp;

  return mailer.send({
    to: user,
    sender: 'account',
    categories: ['account/data-request-download'],
    subject: `Your data has been downloaded #${requestId}`,
    template: 'card',
    copy: true,
    data: {
      email: {
        preview: `Your personal data export was downloaded on ${downloadDate}.`,
      },
      content: {
        title: 'Data Download Confirmation',
        message: `${greeting} personal data export has been successfully downloaded.

**Download details:**

- **Date:** ${downloadDate}
- **Download #:** ${downloads}
- **Request reference:** #${requestId}
- **Account UID:** ${uid}

If you did not initiate this download, please secure your account immediately and contact us by replying to this email.`,
      },
    },
  })
    .then((result) => {
      ctx.log(`sendDownloadEmail(): Success, status=${result.status}`);
    })
    .catch((e) => {
      ctx.error(`sendDownloadEmail(): Failed: ${e.message}`);
    });
}
