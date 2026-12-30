import fetch from 'wonderful-fetch';
import { getAuthUser, hasAuthUser } from '../../libraries/auth-user.js';
import env from '../../libraries/env.js';
import { escapeMarkdown, mailName } from '../../libraries/email/constants.js';
import { lookUp } from '../../libraries/look-up.js';
import { holdDeletion, endDeletion } from '../../libraries/person/deletion-job.js';
import { whatStandsInTheWay } from '../../libraries/person/may-end.js';

/**
 * DELETE /user - Delete user account
 * Requires admin auth or self-deletion with admin override. The one way an account ends: a plan
 * that is still charged or a checkout that can still be paid is a 400, its code in `additional`
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID and reason
  const uid = data.uid;
  const reason = (data.reason || '').replace(/<[^>]*>/g, '').trim().substring(0, 500);

  const isOwn = uid === user.auth.uid;

  // Require admin to delete other users
  if (!isOwn && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // An anonymous visitor has a sign-in and no record
  const [stored, authUser] = await lookUp(() => Promise.all([omega.utilities.getRecord('users', uid), getAuthUser(admin, uid)]));
  const record = stored?.data() || null;

  if (!record && !authUser) {
    return ctx.respond('User not found', { code: 404 });
  }

  // Every check comes before any write
  const obstacle = await whatStandsInTheWay({ ctx, omega, uid, record, isOwn });

  if (obstacle) {
    return ctx.respond(obstacle.message, { code: 400, additional: { code: obstacle.code } });
  }

  if (!authUser) {
    return alreadyDeleted({ ctx, admin, uid });
  }

  // Sign out of all sessions first
  ctx.log(`Signing out of all sessions for ${uid}...`);

  await fetch(`${omega.getApiUrl()}/omega/user/sessions`, {
    method: 'delete',
    timeout: 60000,
    response: 'json',
    tries: 2,
    // NO `log: true`: wonderful-fetch prints its whole configuration, headers
    // included, and this request's omega-admin-key header IS the live admin key.
    headers: {
      'omega-admin-key': env.get('OMEGA_ADMIN_KEY'),
    },
    body: {
      uid,
    },
  })
    .then((json) => {
      ctx.log(`Sign out of all sessions success`, json);
    })
    .catch((e) => {
      ctx.error(`Sign out of all sessions failed`, e);
    });

  // Where the confirmation goes
  const email = isOwn ? user.auth.email : authUser.email;

  // Stored first: Google's own event of the deleted account may never come, and then the sweep
  // starts the job (events/cron/frequent/sweep-jobs.js)
  await holdDeletion({ ctx, admin, uid, made: authUser.metadata.creationTime });

  // Delete the user
  try {
    await admin.auth().deleteUser(uid);
  } catch (e) {
    if (e.code === 'auth/user-not-found') {
      return alreadyDeleted({ ctx, admin, uid });
    }

    // Only while the account is there: else another request has deleted it, and the job is that one's
    if (await hasAuthUser(admin, uid).catch(() => false)) {
      await endDeletion({ admin, uid });
    }

    return ctx.respond(`Failed to delete user: ${e}`, { code: 500 });
  }

  // The reason is the person's own words, which can hold an address: a debug line alone
  ctx.log(`Account deleted: ${uid}`);
  ctx.debug(`Account deleted: the reason of ${uid}:`, reason);

  // Before the answer: a function that has answered may send nothing more. No testing-mode
  // gate: the mailer's own seam captures a testing send instead of delivering it. An account
  // that never finished its sign-up got no welcome mail, and gets none here.
  if (email && record?.flags?.signupProcessed === true) {
    await sendConfirmationEmail(ctx, email, uid, reason, record.personal?.name?.first);
  }

  return ctx.respond({ success: true });
};

/**
 * Answer a request for an account that is gone from Firebase, as the page sends one after a lost
 * connection: what the first one was answered, and no second mail. The first one's job stands and
 * is left as it is. Where there is none, a record without an account, it is stored here.
 */
async function alreadyDeleted({ ctx, admin, uid }) {
  await holdDeletion({ ctx, admin, uid });
  ctx.log(`Account deleted: ${uid} was gone already`);

  return ctx.respond({ success: true });
}

/**
 * What goes and what stays, a line each: a kept collection has its line only where it is kept.
 */
function whatBecomesOfIt(records) {
  const kept = Object.keys(records).filter((collection) => records[collection].keep);
  const isPayment = (collection) => collection.startsWith('payments-');

  return [
    'Your profile, your content and any open data request go.',
    ...(kept.some(isPayment) ? ["Records of your payments stay for our books, with the amount, the date and the payment service's number. Your account, address and name are taken out of them."] : []),
    ...(kept.every(isPayment) ? [] : ['What somebody else still needs stays, without you in it.']),
  ];
}

/**
 * Send account deletion confirmation email. It never rejects: the account is gone without its mail.
 */
function sendConfirmationEmail(ctx, email, uid, reason, storedName) {
  const omega = ctx.omega;
  const brandName = omega.config.brand.name;
  const mailer = ctx.email;
  const firstName = mailName(storedName);
  const greeting = firstName ? `Hey ${firstName}, your` : 'Your';
  const reasonLine = reason
    ? `\n\n**Reason provided:** ${escapeMarkdown(reason)}`
    : '';
  const deletionDate = new Date().toUTCString();

  return mailer.send({
    to: email,
    sender: 'account',
    categories: ['account/delete'],
    subject: `Your ${brandName} account has been deleted`,
    template: 'card',
    copy: true,
    // Its own copy in the database would be the one record left with the person's address
    record: false,
    data: {
      email: {
        preview: `Your ${brandName} account has been deleted.`,
      },
      content: {
        title: 'Account deleted',
        message: `${greeting} **${brandName}** account is deleted, and you can no longer sign in. What we stored for you is being deleted now, which takes up to two hours. This cannot be undone.

${whatBecomesOfIt(omega.config.records).map((line) => `- ${line}`).join('\n')}${reasonLine}

**Deletion details:**

- **Account email:** ${email}
- **Account UID:** ${uid}
- **Deletion date:** ${deletionDate}

If you did not request this deletion, please contact us immediately by replying to this email.

If you wish to use ${brandName} again in the future, you are welcome to create a new account at any time.`,
      },
    },
  })
    .then((result) => {
      ctx.log(`sendConfirmationEmail(): Success, status=${result.status}`);
    })
    .catch((e) => {
      ctx.error(`sendConfirmationEmail(): Failed: ${e.message}`);
    });
}
