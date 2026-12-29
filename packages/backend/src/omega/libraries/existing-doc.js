/**
 * Writing a document only while it is there. A function that still runs as a person's account
 * is deleted would bring their document back with `set(data, { merge: true })`, and nobody
 * would ever find what it wrote. What is gone is no error here.
 */
const { isPlainObject } = require('@omega.js/config/merge');

// Firestore's code for an update of a document that does not exist
const NOT_FOUND = 5;

/**
 * Update a document while it is there.
 * @param {object} ref - Its reference
 * @param {...*} update - What Firestore's `update()` takes
 * @returns {Promise<{ writeTime: object }|null>} The write, null when the document is gone
 */
async function updateExisting(ref, ...update) {
  try {
    return await ref.update(...update);
  } catch (e) {
    if (e.code !== NOT_FOUND) {
      throw e;
    }

    return null;
  }
}

/**
 * What `set(data, { merge: true })` writes, as `update()` takes it: each field by its own path,
 * so what stands beside it stays.
 * @param {object} data
 * @returns {Array<*>} A path and its value, one pair after another
 */
function mergeFields(data) {
  // Heavy (it brings Firestore's client), and only a write needs it
  const { FieldPath } = require('firebase-admin/firestore');

  const fieldsOf = (value, names) => (isPlainObject(value) && Object.keys(value).length
    ? Object.entries(value).flatMap(([name, item]) => fieldsOf(item, [...names, name]))
    : [new FieldPath(...names), value]);

  return Object.entries(data).flatMap(([name, value]) => fieldsOf(value, [name]));
}

/**
 * `set(data, { merge: true })` on a document while it is there.
 * @param {object} ref - Its reference
 * @param {object} data - The fields to merge
 * @returns {Promise<{ writeTime: object }|null>} The write, null when the document is gone
 */
function mergeExisting(ref, data) {
  return updateExisting(ref, ...mergeFields(data));
}

/**
 * mergeExisting() on several documents in one write: all of them that are there, or none.
 * @param {Array<{ ref: object, data: object }>} changes
 * @returns {Promise<string[]>} The path of each document that was there
 */
async function mergeAllExisting(changes) {
  let there = changes;

  while (there.length) {
    const { firestore } = there[0].ref;
    const batch = firestore.batch();
    there.forEach(({ ref, data }) => batch.update(ref, ...mergeFields(data)));

    try {
      await batch.commit();
      break;
    } catch (e) {
      if (e.code !== NOT_FOUND) {
        throw e;
      }
    }

    // One that is gone refuses them all, so which one it was is asked, and the others go again
    const docs = await firestore.getAll(...there.map(({ ref }) => ref));
    there = there.filter((change, index) => docs[index].exists);
  }

  return there.map(({ ref }) => ref.path);
}

module.exports = { updateExisting, mergeFields, mergeExisting, mergeAllExisting };
