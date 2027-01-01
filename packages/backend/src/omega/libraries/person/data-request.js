/**
 * How a person's data request ends before its copy is ready: they withdraw it, or they ask for
 * the deletion of their account (deletion-request.js). docs/backend/personal-data.md
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { dropCopy } = require('./files.js');

/**
 * Cancel every data request of a person that is still open, with whatever a job has written of
 * its copy. A copy that cannot be deleted cancels none.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The person
 * @param {function(object): Promise<*>} [alongside] - Reads and writes in the same transaction, its
 *   own reads first. It may run twice. One that answers `null` stores nothing, and cancels nothing
 * @returns {Promise<{ cancelled: object[], result: * }>} The requests that are gone, each with its
 *   `id`, and what `alongside` answered
 * @throws {Error} The 500 for the person, with nothing changed
 */
async function cancelRequests({ omega, uid }, alongside = async () => undefined) {
  const firestore = omega.firebase.admin.firestore();
  const open = firestore.collection('data-requests').where('owner', '==', uid).where('status', '==', 'pending');
  const dropCopies = (docs) => Promise.all(docs.map(({ id }) => dropCopy({ omega, uid, requestId: id })));
  const { docs: found } = await open.get();

  // A job that was cut off may have written one. With the request gone nobody would look for it
  await dropCopies(found).catch((e) => {
    throw Object.assign(errorWithCode('Your data request could not be cancelled. Please try again later.', 500), { cause: e });
  });

  const { gone, result } = await firestore.runTransaction(async (transaction) => {
    // Asked for before `alongside` writes: Firestore takes no read after a write
    const { docs: stillOpen } = await transaction.get(open);
    const answer = await alongside(transaction);

    if (answer === null) {
      return { gone: [], result: null };
    }

    const docs = [...new Map([...found, ...stillOpen].map((doc) => [doc.id, doc])).values()];

    docs.forEach(({ ref }) => transaction.delete(ref));

    return { gone: docs, result: answer };
  });

  // The copy of a job that finished in between. The requests are gone by now, so this one says so to us alone
  await dropCopies(gone).catch((e) => {
    omega.logger.forUser(uid).report(new Error(`A cancelled data request of ${uid} may have left its copy in the storage`, { cause: e }));
  });

  return { cancelled: gone.map((doc) => ({ ...doc.data(), id: doc.id })), result };
}

module.exports = { cancelRequests };
