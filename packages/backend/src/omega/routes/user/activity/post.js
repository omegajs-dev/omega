import { mergeValue } from '@omega.js/config/merge';
import { keyNames } from '../../../helpers/log-redaction.js';
import { SIGNUP_JOBS, isUserDoc } from '../../../libraries/user-doc.js';
import { signupJob, listsJob } from '../../../libraries/signup/job.js';
import { locationFromGeolocation, agreedConsent } from './record-fields.js';

/**
 * POST /user/activity - What the browser knows of the person it holds
 *
 * The one request a page sends after a sign-in or a sign-up, for the caller only. In ONE
 * transaction, each only while it is due:
 * 1. always: the last active time, the address and the browser;
 * 2. not agreed yet, and the ticks are here: the agreement;
 * 3. not finished yet, and agreed by now: attribution, tracking consent and place, the
 *    finished flag, and the job of the slow work (events/firestore/users-signups).
 *
 * It answers at once with `{ agreed }`. A second one is no error: it finds its work done.
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;
  const uid = user.auth.uid;

  // Require authentication: the admin key alone is nobody
  if (!user.authenticated || !uid) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  ctx.log(`activity(): ${uid}, settings keys=${keyNames(data)}`);

  const ref = admin.firestore().doc(`users/${uid}`);
  const jobRef = admin.firestore().doc(`${SIGNUP_JOBS}/${uid}`);
  const metadata = ctx.metadata({ tag: 'user/activity' });

  const result = await admin.firestore().runTransaction(async (transaction) => {
    const [snapshot, job] = await transaction.getAll(ref, jobRef);
    const record = snapshot.data();

    // Authenticating made the record, so it is gone only with its account
    if (!isUserDoc(record)) {
      return null;
    }

    const { update, agreed, finishes, joinsLists } = browsersPart({ ctx, data, record, metadata });

    transaction.update(ref, update);

    // A record lost and made again within a day of its sign-up finds that job here. A later
    // one is made finished (libraries/user-doc.js), so nobody is welcomed twice
    if (finishes && !job.exists) {
      transaction.set(jobRef, signupJob(uid, metadata));
    }

    if (joinsLists) {
      transaction.set(jobRef, listsJob(uid, metadata));
    }

    return { agreed, finishes };
  });

  if (!result) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  ctx.log(`activity(): ${uid}, agreed=${result.agreed}${result.finishes ? ', finished by this request' : ''}`);

  return ctx.respond({ agreed: result.agreed });
};

/**
 * The fields this request writes on a record, by path, so nothing else on it is touched.
 *
 * @returns {{ update: object, agreed: boolean, finishes: boolean, joinsLists: boolean }} `joinsLists`:
 *   a finished account says yes to the mails as it agrees, and no job of a sign-up will tell the lists
 */
function browsersPart({ ctx, data, record, metadata }) {
  // The request's own headers over whatever the client sent
  const geolocation = { ...(data.context?.geolocation || {}), ...ctx.request.geolocation };
  const client = { ...ctx.request.client, ...(data.context?.client || {}) };

  const wasAgreed = record.consent?.legal?.status === 'granted';
  // Strictly true: a truthy word is no tick
  const agrees = !wasAgreed && data.consent?.legal?.granted === true;
  const agreed = wasAgreed || agrees;
  const finishes = agreed && record.flags?.signupProcessed !== true;
  const joinsLists = agrees && !finishes && data.consent.marketing?.granted === true;

  const update = {
    'metadata.updated': metadata.updated,
    'metadata.tag': metadata.tag,
    activity: mergeValue(record.activity || {}, { ...data.context, geolocation, client }),
  };

  if (agrees) {
    update.consent = agreedConsent({
      ticks: data.consent,
      record,
      now: ctx.meta.startTime,
      ip: ctx.request.geolocation.ip || null,
    });
  }

  if (finishes) {
    update['flags.signupProcessed'] = true;
    update.attribution = mergeValue(record.attribution || {}, data.attribution || {});

    if (data.trackingConsent) {
      update.trackingConsent = data.trackingConsent;
    }

    // Only what nobody has filled in yet
    for (const [field, value] of Object.entries(locationFromGeolocation(geolocation, record.personal?.location))) {
      update[`personal.location.${field}`] = value;
    }
  }

  return { update, agreed, finishes, joinsLists };
}
