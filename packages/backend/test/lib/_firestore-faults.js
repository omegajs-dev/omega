/**
 * The Firestore faults no emulator gives on demand, each laid alone over the
 * real client of a case's own project (_own-firestore.js): the admin SDK bypasses
 * the rules, so no write or lookup there ever fails, and no real caller lands a
 * write at a chosen instant of another's work. Every other call still reaches
 * the emulator. `_`-prefixed: a helper, never a suite.
 */

/**
 * A write that fails: a document's own `set`, or the whole batch or transaction
 * holding it, which writes nothing, as Firestore's does.
 * @param {object} admin - The case's own admin
 * @param {function(string, object): boolean} shouldFail - Asked with a write's path and data
 */
function failWrites(admin, shouldFail) {
  const db = admin.firestore();
  const realDoc = db.doc.bind(db);
  const realBatch = db.batch.bind(db);
  const realTransaction = db.runTransaction.bind(db);
  const fault = (docPath) => new Error(`Firestore write to ${docPath} failed`);

  db.doc = (docPath) => {
    const ref = realDoc(docPath);
    const set = ref.set.bind(ref);
    ref.set = async (data, ...options) => {
      if (shouldFail(docPath, data)) throw fault(docPath);
      return set(data, ...options);
    };
    return ref;
  };

  db.batch = () => {
    const batch = realBatch();
    const set = batch.set.bind(batch);
    const commit = batch.commit.bind(batch);
    let failed = null;
    batch.set = (ref, data, ...options) => {
      if (shouldFail(ref.path, data)) failed = ref.path;
      return set(ref, data, ...options);
    };
    batch.commit = async () => {
      if (failed) throw fault(failed);
      return commit();
    };
    return batch;
  };

  db.runTransaction = (body, ...options) => realTransaction(async (transaction) => {
    const set = transaction.set.bind(transaction);
    let failed = null;
    transaction.set = (ref, data, ...rest) => {
      if (shouldFail(ref.path, data)) failed = ref.path;
      return set(ref, data, ...rest);
    };
    const result = await body(transaction);
    if (failed) throw fault(failed);
    return result;
  }, ...options);
}

/**
 * A lookup that throws: the query on a collection for one of these values.
 * @param {object} admin - The case's own admin
 * @param {string[]} values - The values whose `where` query fails
 */
function failLookups(admin, values) {
  const db = admin.firestore();
  const realCollection = db.collection.bind(db);

  db.collection = (name) => {
    const collection = realCollection(name);
    const where = collection.where.bind(collection);
    collection.where = (field, op, value) => {
      const query = where(field, op, value);
      if (values.includes(value)) {
        query.limit = () => query;
        query.get = async () => { throw new Error('firestore unavailable'); };
      }
      return query;
    };
    return collection;
  };
}

/**
 * The instant before or after a document's read answers, plain or inside a
 * transaction: where a case lands another writer's write, or holds one reader.
 * @param {object} admin - The case's own admin
 * @param {object} hooks
 * @param {function(string): Promise<void>} [hooks.before] - Awaited with the path before the read
 * @param {function(string): Promise<void>} [hooks.after] - Awaited with the path once it answered
 */
function aroundReads(admin, { before = async () => {}, after = async () => {} }) {
  const db = admin.firestore();
  const realDoc = db.doc.bind(db);
  const realTransaction = db.runTransaction.bind(db);
  const around = async (docPath, read) => {
    await before(docPath);
    const snapshot = await read();
    await after(docPath);
    return snapshot;
  };

  db.doc = (docPath) => {
    const ref = realDoc(docPath);
    const get = ref.get.bind(ref);
    ref.get = () => around(docPath, get);
    return ref;
  };

  db.runTransaction = (body, ...options) => realTransaction((transaction) => {
    const get = transaction.get.bind(transaction);
    transaction.get = (ref) => around(ref.path, () => get(ref));
    return body(transaction);
  }, ...options);
}

/**
 * Hold two racing callers together: each waits at every one of `docPaths`, in that
 * order, until `count` callers have read it, so what they do next meets every time.
 * Once they have met at the last one, every read passes.
 * @param {object} admin - The case's own admin
 * @param {number} count - How many callers race
 * @param {string[]} docPaths - The documents they meet at, in the order they read them
 */
function meetAtReads(admin, count, docPaths) {
  const meetings = docPaths.map((docPath) => ({ docPath, read: 0, ...Promise.withResolvers() }));

  aroundReads(admin, {
    after: async (docPath) => {
      const next = meetings.find((meeting) => meeting.read < count);
      if (next?.docPath !== docPath) return;
      next.read += 1;
      if (next.read === count) next.resolve();
      await next.promise;
    },
  });
}

module.exports = { failWrites, failLookups, aroundReads, meetAtReads };
