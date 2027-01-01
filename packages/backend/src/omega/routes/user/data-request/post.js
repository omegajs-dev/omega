/**
 * POST /user/data-request - Create a new GDPR data request
 * Creates a pending data request record for the authenticated user.
 */
import { v4 as uuidv4 } from 'uuid';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { escapeMarkdown } from '../../../libraries/email/constants.js';
import { asksToEnd } from '../../../libraries/person/deletion-job.js';
import { greetingOf, sendEmail } from '../../../libraries/person/send-email.js';
import { latestRequest } from './_latest.js';

const ACCOUNT_WAITS = 'Your account waits to be deleted, and a new copy would not be ready before that. Press "Keep my account" first, then ask for your copy.';

export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Require confirmation
  if (!data.confirmed) {
    return ctx.respond('You must confirm the data request acknowledgments.', { code: 400 });
  }

  const uid = user.auth.uid;

  // Said before anything about an older request
  if (asksToEnd(user)) {
    return ctx.respond(ACCOUNT_WAITS, { code: 409 });
  }

  // Sanitize reason: strip HTML tags and trim
  const reason = (data.reason || '').replace(/<[^>]*>/g, '').trim().substring(0, 500);

  const mostRecent = await latestRequest(omega, uid);

  if (mostRecent) {
    // Reject if there's already a pending request
    if (mostRecent.status === 'pending') {
      return ctx.respond('You already have a pending data request. Please wait for it to be processed.', { code: 409 });
    }

    // Reject if last request was created within 30 days (cooldown)
    const THIRTY_DAYS = 30 * 24 * 60 * 60;
    const elapsedSeconds = stamp().timestampUNIX - mostRecent.metadata.created.timestampUNIX;

    if (elapsedSeconds < THIRTY_DAYS) {
      return ctx.respond('You have already received a data export within the last 30 days. Please try again later.', { code: 429 });
    }
  }

  // Create the request document
  const requestId = uuidv4();

  const docData = {
    status: 'pending',
    reason: reason,
    downloads: 0,
    file: null,
    owner: uid,
    metadata: {
      ...ctx.metadata({ tag: 'user/data-request' }),
      created: ctx.meta.startTime,
      completed: {
        timestamp: null,
        timestampUNIX: 0,
      },
    },
  };

  // The deletion can be asked for at this same moment: this one is refused then, or cancelled with it
  const isStored = await admin.firestore().runTransaction(async (transaction) => {
    const record = (await transaction.get(admin.firestore().doc(`users/${uid}`))).data();

    if (asksToEnd(record)) {
      return false;
    }

    transaction.create(admin.firestore().doc(`data-requests/${requestId}`), docData);

    return true;
  });

  if (!isStored) {
    return ctx.respond(ACCOUNT_WAITS, { code: 409 });
  }

  ctx.log(`Data request created: ${requestId} for user ${uid}`);

  // Before the answer: a function that has answered may send nothing more
  await sendConfirmationEmail(ctx, user, requestId, reason);

  // Never printed: it holds the person's own words
  return ctx.respond({
    request: { ...docData, id: requestId },
  }, { log: false });
};

/**
 * Send data request confirmation email. It never rejects: the request stands without its mail.
 */
function sendConfirmationEmail(ctx, user, requestId, reason) {
  const uid = user.auth.uid;
  const reasonLine = reason
    ? `\n\n**Reason provided:** ${escapeMarkdown(reason)}`
    : '';

  return sendEmail(ctx, 'sendConfirmationEmail', user, {
    to: user,
    categories: ['account/data-request'],
    subject: `Your data request has been received #${requestId}`,
    preview: `We've received your data export request. We mail you when your copy is ready.`,
    title: 'Data Request Received',
    message: `${greetingOf(user, "we've")} received your request for a copy of your personal data.${reasonLine}

**What happens next:**

- This can take up to the longest time the law allows. We mail you when your copy is ready.
- If you ask to delete your account before that, this request is cancelled.
- Once ready, you must return to your **account page** to download your data. We will not send the data via email for security reasons.
- Your data will be available as a JSON file download.
- Only one request can be active at a time, and you may submit a new request once every 30 days.

If you did not make this request, please contact us immediately by replying to this email.

- **Reference:** #${requestId}
- **Account UID:** ${uid}`,
  });
}
