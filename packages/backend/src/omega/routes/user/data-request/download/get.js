import account from '../../../../helpers/account.js';
import { mailName } from '../../../../libraries/email/constants.js';
import { latestRequest } from '../_latest.js';

const { withoutSecrets } = account;

// The person's own record, which goes out without its secrets, a brand's own query for it included
const OWN_RECORD = 'users/{uid}';

/**
 * GET /user/data-request/download - Download the data of the caller's most recent data request
 *
 * It compiles the data as it is now and counts the download on the request. A request that is
 * still pending is a 400, and somebody who never asked gets `{ request: null }`.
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

  if (request.status !== 'completed') {
    return ctx.respond('Your data request is still being processed. Please check back later.', { code: 400 });
  }

  // Build query list: @omega.js/backend defaults + project-specific queries from config
  const defaultQueries = [
    { path: OWN_RECORD },
    { collection: 'data-requests', where: [['owner', '==', '{uid}']] },
    { collection: 'payments-intents', where: [['owner', '==', '{uid}']] },
    { collection: 'payments-orders', where: [['owner', '==', '{uid}']] },
  ];
  const customQueries = omega.config.dataRequest?.queries || [];
  const allQueries = defaultQueries.concat(customQueries);

  // Execute all queries in parallel (+ auth record)
  const queryPromises = allQueries.map(q => {
    if (q.path) {
      // Single document fetch
      const resolvedPath = q.path.replace('{uid}', uid);
      return admin.firestore().doc(resolvedPath).get();
    }

    // Collection query
    let ref = admin.firestore().collection(q.collection);

    for (const [field, op, value] of q.where) {
      ref = ref.where(field, op, value === '{uid}' ? uid : value);
    }

    return ref.get();
  });

  const results = await Promise.all([
    ...queryPromises,
    admin.auth().getUser(uid).catch(() => null),
  ]);

  // Compile data from results
  const authRecordResult = results.pop();
  const exported = {
    exportedAt: ctx.meta.startTime.timestamp,
    authRecord: null,
  };

  // Process query results
  allQueries.forEach((q, i) => {
    const result = results[i];

    if (q.path) {
      // Single document
      const key = q.path.split('/')[0];
      if (!result.exists) {
        exported[key] = null;
        return;
      }

      const docData = q.path === OWN_RECORD ? withoutSecrets(result.data()) : result.data();

      // Redact the fields a brand's own query names
      if (q.redact) {
        for (const fieldPath of q.redact) {
          const parts = fieldPath.split('.');
          let obj = docData;

          for (let j = 0; j < parts.length - 1; j++) {
            obj = obj?.[parts[j]];
          }

          if (obj) {
            delete obj[parts[parts.length - 1]];
          }
        }
      }

      exported[key] = docData;
      return;
    }

    // Collection query
    const docs = [];

    result.forEach(doc => {
      docs.push({ ...doc.data(), id: doc.id });
    });

    exported[q.collection] = docs;
  });

  // Auth record (always included)
  if (authRecordResult) {
    exported.authRecord = {
      uid: authRecordResult.uid,
      email: authRecordResult.email,
      emailVerified: authRecordResult.emailVerified,
      displayName: authRecordResult.displayName,
      photoURL: authRecordResult.photoURL,
      phoneNumber: authRecordResult.phoneNumber,
      disabled: authRecordResult.disabled,
      creationTime: authRecordResult.metadata.creationTime,
      lastSignInTime: authRecordResult.metadata.lastSignInTime,
      providerData: (authRecordResult.providerData || []).map(p => ({
        providerId: p.providerId,
        uid: p.uid,
        displayName: p.displayName,
        email: p.email,
        photoURL: p.photoURL,
      })),
    };
  } else {
    exported.authRecord = { error: 'Unable to retrieve auth record' };
  }

  // Increment downloads counter + set completed timestamp on first download
  const updateData = {
    downloads: admin.firestore.FieldValue.increment(1),
  };

  if (!request.metadata.completed?.timestampUNIX) {
    updateData['metadata.completed'] = ctx.meta.startTime;
  }

  await admin.firestore()
    .doc(`data-requests/${request.id}`)
    .update(updateData);

  const downloads = (request.downloads || 0) + 1;

  ctx.log(`Data request ${request.id} downloaded by user ${uid} (download #${downloads})`);

  // Before the answer: a function that has answered may send nothing more
  await sendDownloadEmail(ctx, user, request.id, downloads);

  // Never printed: it is the person's whole account
  return ctx.respond({
    request: { ...request, downloads: downloads },
    data: exported,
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
