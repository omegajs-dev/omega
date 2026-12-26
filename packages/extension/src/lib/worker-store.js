/**
 * worker-store: what the background keeps for a worker that Chrome stops, in the
 * extension's own IndexedDB, where Firebase keeps the session. Not `chrome.storage`:
 * that needs a permission every brand would have to explain to the stores.
 */

const DATABASE = 'omega-worker';
const STORE = 'values';

/**
 * Read a value.
 * @param {string} key
 * @returns {Promise<*>} undefined when there is none.
 */
export function get(key) {
  return inStore('readonly', (store) => store.get(key));
}

/**
 * Write a value, anything that can be cloned.
 * @param {string} key
 * @param {*} value
 * @returns {Promise<void>} settles once it is on the disk.
 */
export async function set(key, value) {
  await inStore('readwrite', (store) => store.put(value, key));
}

// Run one request in a transaction of its own, and answer its result once the
// transaction is complete
async function inStore(mode, ask) {
  const database = await open();

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = ask(transaction.objectStore(STORE));

      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);

    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
