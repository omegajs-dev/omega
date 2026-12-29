/**
 * A referral: at the sign-up the person goes on the list of whoever's link brought them, and
 * their id comes off it again with their account.
 */
const { isDisposable } = require('../email/validation.js');

/**
 * Put the person on the referrer's list, once per uid: a second run changes nothing. In a
 * transaction, so two sign-ups with one referrer at the same moment are both on it.
 *
 * @param {object} options - What a sign-up part is run with (libraries/signup/index.js)
 * @returns {Promise<void>}
 */
async function creditReferrer({ ctx, omega, uid, user }) {
  const code = user.attribution.affiliate.code;

  if (!code) {
    return;
  }

  // Skip referral credit for disposable email signups (affiliate fraud prevention)
  if (isDisposable(user.email)) {
    ctx.log(`Referral of ${uid}: skipped, a disposable address`);
    return;
  }

  await changeReferrals({ ctx, omega, uid, code }, (referrals) => (isListed(referrals, uid)
    ? null
    : [...referrals, { uid, timestamp: ctx.meta.startTime.timestamp }]));
}

/**
 * Take a deleted person's id out of the referrer's list. Their entry stays with its date, so
 * the referrer's count does too.
 *
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The deleted person
 * @param {string} [options.code] - The code they came with, none for a person nobody brought
 * @returns {Promise<void>}
 */
async function forgetReferral({ ctx, omega, uid, code }) {
  if (!code) {
    return;
  }

  await changeReferrals({ ctx, omega, uid, code }, (referrals) => (isListed(referrals, uid)
    ? referrals.map((referral) => (referral.uid === uid ? { ...referral, uid: null } : referral))
    : null));
}

const isListed = (referrals, uid) => referrals.some((referral) => referral.uid === uid);

/** Change the list of whoever has the code. `change` answers the new list, null to leave it. */
async function changeReferrals({ ctx, omega, uid, code }, change) {
  const admin = omega.firebase.admin;
  const referrers = admin.firestore().collection('users').where('affiliate.code', '==', code).limit(1);

  await admin.firestore().runTransaction(async (transaction) => {
    const [referrer] = (await transaction.get(referrers)).docs;

    if (!referrer) {
      ctx.log(`Referral of ${uid}: nobody has the code ${code}`);
      return;
    }

    const stored = referrer.data().affiliate.referrals;
    const referrals = change(Array.isArray(stored) ? stored : []);

    if (referrals) {
      transaction.update(referrer.ref, { 'affiliate.referrals': referrals });
    }
  });
}

module.exports = { creditReferrer, forgetReferral };
