import { cancelRequests } from '../../../libraries/person/data-request.js';
import { greetingOf, sendEmail } from '../../../libraries/person/send-email.js';

/**
 * DELETE /user/data-request - Cancel a pending data request
 * Deletes the pending data request of the authenticated user, with whatever a job has written of
 * its copy. A copy that cannot be deleted leaves the request, and is a 500.
 */
export default async ({ ctx, omega, user }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const { cancelled: [request] } = await cancelRequests({ omega, uid });

  if (!request) {
    return ctx.respond('No pending data request found.', { code: 404 });
  }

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
  const uid = user.auth.uid;

  return sendEmail(ctx, 'sendCancellationEmail', user, {
    to: user,
    categories: ['account/data-request-cancelled'],
    subject: `Your data request has been cancelled #${requestId}`,
    preview: `Your data export request #${requestId} has been cancelled.`,
    title: 'Data Request Cancelled',
    message: `${greetingOf(user)} data export request has been cancelled as requested.

- **Request reference:** #${requestId}
- **Account UID:** ${uid}

You may submit a new data request at any time from your account page.

If you did not cancel this request, please contact us immediately by replying to this email.`,
  });
}
