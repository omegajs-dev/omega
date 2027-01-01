/**
 * The caller's newest data request, the one that is read, that is downloaded and that a new one
 * waits for. A withdrawal ends the open one, whichever it is (libraries/person/data-request.js).
 *
 * @param {object} omega - The Omega instance
 * @param {string} uid - The caller
 * @returns {Promise<object|null>} The stored request with its `id`, or null for somebody who never asked
 */
async function latestRequest(omega, uid) {
  const { docs: [doc] } = await omega.firebase.admin.firestore()
    .collection('data-requests')
    .where('owner', '==', uid)
    .orderBy('metadata.created.timestampUNIX', 'desc')
    .limit(1)
    .get();

  return doc ? { ...doc.data(), id: doc.id } : null;
}

module.exports = { latestRequest };
