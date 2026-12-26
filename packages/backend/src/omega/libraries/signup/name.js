/**
 * The sign-up's name guess: a person's name and company, read off their address.
 */
const { inferContact } = require('../infer-contact.js');
const { instanceEnv } = require('../env.js');

/**
 * Guess what the record has none of. A name it has, Google's or one the person typed
 * meanwhile, is never changed.
 *
 * @param {object} options - What a sign-up part is run with (libraries/signup/index.js)
 * @returns {Promise<void>}
 */
async function guessName({ ctx, omega, uid, user }) {
  if (!user.email || (hasName(user) && hasCompany(user))) {
    return;
  }

  const guess = await inferContact(user.email, ctx, { env: instanceEnv(omega) });
  const admin = omega.firebase.admin;
  const ref = admin.firestore().doc(`users/${uid}`);

  // Read again, since the guess can take a minute
  await admin.firestore().runTransaction(async (transaction) => {
    const record = (await transaction.get(ref)).data();

    if (!record) {
      return;
    }

    const update = {
      ...(!hasName(record) && guess.firstName ? { 'personal.name.first': guess.firstName } : {}),
      ...(!hasName(record) && guess.lastName ? { 'personal.name.last': guess.lastName } : {}),
      ...(!hasCompany(record) && guess.company ? { 'personal.company.name': guess.company } : {}),
    };

    if (Object.keys(update).length) {
      transaction.update(ref, update);
    }
  });
}

/** A first or a last name: half a name is still the person's own. */
function hasName(record) {
  return !!(record.personal?.name?.first || record.personal?.name?.last);
}

function hasCompany(record) {
  return !!record.personal?.company?.name;
}

module.exports = { guessName };
