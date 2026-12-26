/**
 * The sign-up's referral: the person goes on the list of whoever's link brought them.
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

  const admin = omega.firebase.admin;
  const referrers = admin.firestore().collection('users').where('affiliate.code', '==', code).limit(1);

  await admin.firestore().runTransaction(async (transaction) => {
    const [referrer] = (await transaction.get(referrers)).docs;

    if (!referrer) {
      ctx.log(`Referral of ${uid}: nobody has the code ${code}`);
      return;
    }

    const stored = referrer.data().affiliate.referrals;
    const referrals = Array.isArray(stored) ? stored : [];

    if (referrals.some((referral) => referral.uid === uid)) {
      return;
    }

    transaction.update(referrer.ref, {
      'affiliate.referrals': [...referrals, { uid, timestamp: ctx.meta.startTime.timestamp }],
    });
  });
}

module.exports = { creditReferrer };
