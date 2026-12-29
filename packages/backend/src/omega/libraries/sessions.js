/**
 * The open sessions of a person: a brand's own app that is running writes one into the Realtime
 * Database, its person as `owner`, and takes it out when it ends.
 */

// The rooms a brand's own app writes into
const SESSION_ROOMS = ['sessions/app', 'sessions/online'];

/**
 * A person's sessions.
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The person
 * @param {string[]} [rooms] - Where to look (default: every room omega knows)
 * @returns {Promise<Array<{ room: string, id: string, session: object }>>}
 */
async function sessionsOf(admin, uid, rooms = SESSION_ROOMS) {
  const found = await Promise.all(rooms.map(async (room) => {
    const snapshot = await admin.database().ref(room).orderByChild('owner').equalTo(uid).once('value');

    return Object.entries(snapshot.val() ?? {}).map(([id, session]) => ({ room, id, session }));
  }));

  return found.flat();
}

module.exports = { SESSION_ROOMS, sessionsOf };
