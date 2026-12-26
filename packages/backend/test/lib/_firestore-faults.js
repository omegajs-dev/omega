/**
 * The Firestore faults no emulator gives on demand, asked per client of a case's
 * own project (_own-firestore.js), on the reference prototype: the admin SDK bypasses
 * the rules, so no write or lookup there ever fails, and no real caller lands a
 * write at a chosen instant of another's work. Every other call still reaches
 * the emulator. `_`-prefixed: a helper, never a suite.
 */

// Every write a document, a batch or a transaction makes
const WRITES = ['set', 'update', 'create', 'delete'];

// Each faulted client's askers, by client: the reference prototype is shared, a client is not
const faultedClients = new WeakMap();
const faultedPrototypes = new WeakSet();

/**
 * Lay the document writes over the prototype every reference shares, once, so a ref a
 * query answers fails like one `doc()` built. A client with no askers writes as ever.
 * @param {object} db - A client whose references carry the prototype
 */
function faultReferenceWrites(db) {
  const prototype = Object.getPrototypeOf(db.doc('faults/probe'));
  if (faultedPrototypes.has(prototype)) return;
  faultedPrototypes.add(prototype);

  WRITES.forEach((method) => {
    const write = prototype[method];
    prototype[method] = async function (...args) {
      const asked = faultedClients.get(this.firestore) || [];
      if (asked.some((ask) => ask(method, this.path, args[0]))) throw new Error(`Firestore write to ${this.path} failed`);
      return write.apply(this, args);
    };
  });
}

/**
 * A write that fails: a document's own `set`, `update`, `create` or `delete`, whichever
 * call built its ref, or the whole batch or transaction holding one, which writes
 * nothing, as Firestore's does.
 * @param {object} admin - The case's own admin
 * @param {function(string, object|undefined): boolean} shouldFail - Asked with a write's path and
 *   data; a delete has no data
 */
function failWrites(admin, shouldFail) {
  const db = admin.firestore();
  const realBatch = db.batch.bind(db);
  const realTransaction = db.runTransaction.bind(db);
  const fault = (docPath) => new Error(`Firestore write to ${docPath} failed`);
  const asked = (method, docPath, data) => shouldFail(docPath, method === 'delete' ? undefined : data);

  // A batch's or a transaction's writes, the path of a failing one kept for when it lands
  const recorded = (holder) => {
    const state = { failed: null };
    WRITES.forEach((method) => {
      const write = holder[method].bind(holder);
      holder[method] = (ref, ...args) => {
        if (asked(method, ref.path, args[0])) state.failed = ref.path;
        return write(ref, ...args);
      };
    });
    return state;
  };

  faultReferenceWrites(db);
  faultedClients.set(db, [...(faultedClients.get(db) || []), asked]);

  db.batch = () => {
    const batch = realBatch();
    const commit = batch.commit.bind(batch);
    const state = recorded(batch);
    batch.commit = async () => {
      if (state.failed) throw fault(state.failed);
      return commit();
    };
    return batch;
  };

  db.runTransaction = (body, ...options) => realTransaction(async (transaction) => {
    const state = recorded(transaction);
    const result = await body(transaction);
    if (state.failed) throw fault(state.failed);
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
 * A transaction's query is a read of each document it finds.
 * @param {object} admin - The case's own admin
 * @param {object} hooks
 * @param {function(string): Promise<void>} [hooks.before] - Awaited with the path before the
 *   read; a query's are not known by then
 * @param {function(string): Promise<void>} [hooks.after] - Awaited with the path once it answered
 */
function aroundReads(admin, { before = async () => {}, after = async () => {} }) {
  const db = admin.firestore();
  const realDoc = db.doc.bind(db);
  const realTransaction = db.runTransaction.bind(db);
  const around = async (asked, read) => {
    for (const { path } of asked) {
      if (path) await before(path);
    }
    const answer = await read();
    for (const { ref } of [answer].flat().flatMap((one) => one.docs || one)) await after(ref.path);
    return answer;
  };

  db.doc = (docPath) => {
    const ref = realDoc(docPath);
    const get = ref.get.bind(ref);
    ref.get = () => around([ref], get);
    return ref;
  };

  db.runTransaction = (body, ...options) => realTransaction((transaction) => {
    const get = transaction.get.bind(transaction);
    const getAll = transaction.getAll.bind(transaction);
    transaction.get = (refOrQuery) => around([refOrQuery], () => get(refOrQuery));
    transaction.getAll = (...refs) => around(refs, () => getAll(...refs));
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
      if (!next || next.docPath !== docPath) return;
      next.read += 1;
      if (next.read === count) next.resolve();
      await next.promise;
    },
  });
}

module.exports = { failWrites, failLookups, aroundReads, meetAtReads };
