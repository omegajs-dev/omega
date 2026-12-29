import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';
import { mailName } from '../../../libraries/email/constants.js';
import { dropCopy } from '../../../libraries/person/files.js';
import { latestRequest } from './_latest.js';

/**
 * DELETE /user/data-request - Cancel a pending data request
 * Deletes the most recent pending data request for the authenticated user, with whatever a job
 * has written of its copy. A copy that cannot be deleted leaves the request, and is a 500.
 */
export default async ({ ctx, omega, user }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const request = await latestRequest(omega, uid);

  if (request?.status !== 'pending') {
    return ctx.respond('No pending data request found.', { code: 404 });
  }

  const copy = { omega, uid, requestId: request.id };

  // A job that was cut off may have written it. With the request gone nobody would look for it
  await dropCopy(copy).catch((e) => {
    throw Object.assign(errorWithCode('Your data request could not be cancelled. Please try again later.', 500), { cause: e });
  });

  await admin.firestore().doc(`data-requests/${request.id}`).delete();

  // The copy of a job that completed the request in between
  await dropCopy(copy);

  ctx.log(`Data request cancelled: ${request.id} for user ${uid}`);

  // Before the answer: a function that has answered may send nothing more
  await sendCancellationEmail(ctx, user, request.id);

  // Never printed: it holds the person's own words
  return ctx.respond({
    message: 'Your data request has been cancelled.',
    request,
  }, { log: false });
};

/**
 * Send data request cancellation email. It never rejects: the request is cancelled without its mail.
 */
function sendCancellationEmail(ctx, user, requestId) {
  const mailer = ctx.email;
  const uid = user.auth.uid;
  const firstName = mailName(user.personal?.name?.first);
  const greeting = firstName ? `Hey ${firstName}, your` : 'Your';

  return mailer.send({
    to: user,
    sender: 'account',
    categories: ['account/data-request-cancelled'],
    subject: `Your data request has been cancelled #${requestId}`,
    template: 'card',
    copy: true,
    data: {
      email: {
        preview: `Your data export request #${requestId} has been cancelled.`,
      },
      content: {
        title: 'Data Request Cancelled',
        message: `${greeting} data export request has been cancelled as requested.

- **Request reference:** #${requestId}
- **Account UID:** ${uid}

You may submit a new data request at any time from your account page.

If you did not cancel this request, please contact us immediately by replying to this email.`,
      },
    },
  })
    .then((result) => {
      ctx.log(`sendCancellationEmail(): Success, status=${result.status}`);
    })
    .catch((e) => {
      ctx.error(`sendCancellationEmail(): Failed: ${e.message}`);
    });
}
