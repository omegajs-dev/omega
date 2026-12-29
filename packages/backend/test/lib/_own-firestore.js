/**
 * A Firestore, an Auth, a Realtime Database and a bucket of a case's own on the run's real
 * emulators, under a project id nothing else names: no function of the run's backend fires on
 * its documents or its users, and no suite reads another's. `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { after, emulator } = require('@omega.js/backend/test');
const { emulatorDatabaseUrl } = require('../../dist/test/emulator-database.js');

// Taken at load: a suite may stand in for the global one while its case runs
const realFetch = globalThis.fetch;

/** Every document under a client or a document, as `[path, data]`, subcollections included. */
async function documentsOf(parent) {
  const collections = await parent.listCollections();
  // listDocuments names a missing document that holds a subcollection, which a query skips
  const refs = (await Promise.all(collections.map((collection) => collection.listDocuments()))).flat();
  const found = await Promise.all(refs.map(async (ref) => {
    const [snapshot, below] = await Promise.all([ref.get(), documentsOf(ref)]);
    return [...(snapshot.exists ? [[ref.path, snapshot.data()]] : []), ...below];
  }));

  return found.flat();
}

/**
 * Open one inside a case, with which it ends: Node hangs the `after` below on the
 * test or hook it is called in, so a `before` hook would lose it as it returns.
 * @param {object} [options]
 * @param {Object<string, object>} [options.docs] - The documents it starts with, by path
 * @param {string[]} [options.authUids] - The uids that have a Firebase auth user
 * @param {object[]} [options.authUsers] - The auth users that have more than a uid, as `importUsers` takes them
 * @returns {Promise<{ projectId: string, admin: object, read: function(string): Promise<object|undefined>, all: function(): Promise<Map<string, object>>, changed: function(): Promise<string[]> }>}
 *   `admin` is what the code under test takes, `admin.storage().bucket()` its one bucket; `read` is one document,
 *   `all` every one by path, `changed` the paths that hold anything but what `docs` gave them
 */
async function ownFirestore({ docs = {}, authUids = [], authUsers = [] } = {}) {
  const { admin: root } = await emulator();
  const projectId = `demo-own-${randomUUID()}`;
  const [, databasePort] = (process.env.FIREBASE_DATABASE_EMULATOR_HOST || '').split(':');
  const app = root.initializeApp({
    projectId,
    databaseURL: emulatorDatabaseUrl(projectId, databasePort),
    storageBucket: `${projectId}.appspot.com`,
  }, projectId);
  const db = app.firestore();

  // What the case opened, and so what is there to empty: opening either for that alone would be a new connection
  const opened = new Set();
  const open = (service) => {
    opened.add(service);
    return app[service]();
  };

  const clear = (host, what) => realFetch(`http://${host}/emulator/v1/projects/${projectId}/${what}`, { method: 'DELETE' });
  after(async () => {
    await clear(process.env.FIRESTORE_EMULATOR_HOST, 'databases/(default)/documents');
    // Always: the code under test may have made an account of its own
    await clear(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'accounts');
    if (opened.has('database')) await app.database().ref().remove();
    if (opened.has('storage')) await app.storage().bucket().deleteFiles({ force: true });
    await app.delete();
  });

  await Promise.all(Object.entries(docs).map(([docPath, data]) => db.doc(docPath).set(data)));

  // Imported, never created: the Auth emulator tells the run's own triggers of a created user, whatever its project
  const imported = [...authUids.map((uid) => ({ uid })), ...authUsers];
  if (imported.length) {
    // The SDK asks how a password was hashed; the emulator keeps the hash as it comes
    const { errors } = await app.auth().importUsers(imported, { hash: { algorithm: 'BCRYPT' } });
    assert.deepStrictEqual(errors, [], 'every auth user of the case is imported');
  }

  const all = async () => new Map(await documentsOf(db));

  return {
    projectId,
    admin: {
      // The namespace keeps its statics (FieldValue, FieldPath); its call answers this project's client
      firestore: new Proxy(root.firestore, { apply: () => db }),
      auth: () => app.auth(),
      database: () => open('database'),
      storage: () => open('storage'),
    },
    read: async (docPath) => (await db.doc(docPath).get()).data(),
    all,
    changed: async () => {
      const now = await all();
      return [...new Set([...Object.keys(docs), ...now.keys()])].filter((docPath) => !isDeepStrictEqual(now.get(docPath), docs[docPath]));
    },
  };
}

module.exports = { ownFirestore };
