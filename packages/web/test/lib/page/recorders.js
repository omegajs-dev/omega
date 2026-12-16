/** What the auth, checkout and confirmation pages' suites put in front of the real client, one home for all three. */
import omega from '@omega.js/web/runtime';

/**
 * Answer the client's one read of the account document, which is Firestore's, a cloud.
 * @param {() => Promise<object>} read - Called at each read; what it answers is the document.
 */
export function answerAccount(read) {
  omega.auth._getAccountData = read;
}

/**
 * Answer the client's reads and writes of documents under `prefix`, which are Firestore's,
 * a cloud: each lands in `store` the way Firestore lands it (a set replaces the document,
 * a merge set merges its maps in, an update replaces the fields it names, a dotted key
 * one nested field, and an update of a missing document is refused).
 * @param {string} prefix - The collection path, with its trailing slash.
 * @param {object} store - The documents by path, read and written in place.
 */
export function answerDocs(prefix, store) {
  const doc = omega.firestore.doc.bind(omega.firestore);
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const isMap = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const merge = (target, data) => {
    for (const [key, value] of Object.entries(data)) {
      target[key] = isMap(value) && isMap(target[key]) ? merge(target[key], value) : copy(value);
    }
    return target;
  };
  const update = (target, data) => {
    for (const [key, value] of Object.entries(data)) {
      const path = key.split('.');
      const leaf = path.pop();
      path.reduce((node, part) => (node[part] = isMap(node[part]) ? node[part] : {}), target)[leaf] = copy(value);
    }
  };

  omega.firestore.doc = (path) => (!path.startsWith(prefix) ? doc(path) : {
    get: async () => ({ id: path.split('/').pop(), exists: () => path in store, data: () => (path in store ? copy(store[path]) : undefined) }),
    set: async (data, options = {}) => {
      store[path] = options.merge && path in store ? merge(store[path], data) : copy(data);
    },
    update: async (data) => {
      if (!(path in store)) throw new Error(`No document to update: ${path}`);
      update(store[path], data);
    },
  });
}

/**
 * Hear each bindings update the page publishes from now on, the update still made.
 * @param {string[]} roots - The root keys an update is heard for, any one of them.
 * @param {(data: object) => void} onPaint - Handed a copy of it.
 */
export function hearPaints(roots, onPaint) {
  const { update } = omega.bindings;
  omega.bindings.update = (data) => {
    if (roots.some((root) => data[root])) onPaint(JSON.parse(JSON.stringify(data)));
    update.call(omega.bindings, data);
  };
}
