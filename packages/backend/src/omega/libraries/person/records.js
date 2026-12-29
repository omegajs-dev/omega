/**
 * A person's documents, found without a list: whatever a collection is called, a document names
 * its person as `owner`, and a second one in the other fields of @omega.js/config/records. The
 * copy of a person's data and the deletion of an account both ask here, for omega's own
 * collections as for a brand's. docs/backend/personal-data.md
 */
const { isDeepStrictEqual } = require('node:util');
const { isPlainObject } = require('@omega.js/config/merge');
const { PERSON_FIELDS } = require('@omega.js/config/records');

// The accounts, asked first: a request without a record lets nobody in, so nothing new lands behind a search
const ACCOUNTS = 'users';

// How many documents one read takes. A document has up to 1 MB, and the job's function has 512
const PAGE_SIZE = 50;

const SECOND_PERSON = PERSON_FIELDS.filter(({ name }) => name !== 'owner');

/**
 * What sets a collection apart (`targets.backend.records`).
 * @param {object} omega - The Omega instance
 * @param {string} collection
 * @returns {{ owner?: boolean, keep?: boolean, remove?: string[], download?: boolean, ids?: string[], scan?: boolean, nobody?: string, files?: boolean }}
 */
function ruleOf(omega, collection) {
  return omega.config.records[collection] ?? {};
}

/**
 * The fields beside `owner` that may name a person.
 * @param {{ ids?: string[] }} rule - The collection's rule
 * @returns {string[]}
 */
function namingFields({ ids = [] }) {
  return [...SECOND_PERSON.map(({ name }) => name), ...ids];
}

/**
 * A value without a person, at any depth: a list is shorter by them, else `nobody` stands there.
 * They are named by their id, or by their whole record, which a mail takes as a reader too.
 * @param {*} value
 * @param {string} uid - The person
 * @param {*} nobody - What stands in for them
 * @returns {*}
 */
function withoutId(value, uid, nobody) {
  const isPerson = (item) => item === uid || item?.auth?.uid === uid;

  if (isPerson(value)) {
    return nobody;
  }

  if (Array.isArray(value)) {
    return value.filter((item) => !isPerson(item)).map((item) => withoutId(item, uid, nobody));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => key !== uid)
      .map(([key, item]) => [key, withoutId(item, uid, nobody)]));
  }

  return value;
}

const holdsId = (value, uid) => !isDeepStrictEqual(withoutId(value, uid, null), value);

/** The queries for a person beside the one for `owner`: one of `ids` holds an id or a list of them. */
function namingQueries({ ids = [] }) {
  return [
    ...SECOND_PERSON.map(({ name, list }) => ({ field: name, operator: list ? 'array-contains' : '==' })),
    ...ids.flatMap((field) => ['==', 'array-contains'].map((operator) => ({ field, operator }))),
  ];
}

/**
 * Ask every collection of the project, the accounts first and one after another.
 * @param {object} options - What recordsOf() takes
 * @param {function(object): object[]} queriesOf - The queries `{ field, operator }` for the person,
 *   from the collection's rule. One with no field answers the whole collection
 * @param {function(object): Promise<void>} visit - Gets `{ collection, docs, field }`
 */
async function search({ omega, uid, skip = () => false, onError }, queriesOf, visit) {
  const names = (await omega.firebase.admin.firestore().listCollections()).map(({ id }) => id);
  const collections = names.sort((a, b) => (b === ACCOUNTS) - (a === ACCOUNTS));

  for (const collection of collections.filter((name) => !skip(name))) {
    try {
      for (const { field, operator } of queriesOf(ruleOf(omega, collection))) {
        await omega.utilities.iterateCollection(
          async ({ docs }) => visit({ collection, docs, field }),
          { collection, where: field ? [{ field, operator, value: uid }] : [], batchSize: PAGE_SIZE },
        );
      }
    } catch (error) {
      if (!onError) {
        throw error;
      }

      onError(collection, error);
    }
  }
}

/**
 * Every document that belongs to a person.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The person
 * @param {function(string): boolean} [options.skip] - Whether to leave a collection out, by its name
 * @param {function(string, Error): void} [options.onError] - Told of a collection that fails, and the
 *   others are asked all the same. Without it the first failure ends the search
 * @param {function({ collection: string, docs: object[] }): Promise<void>} visit - Called for each page
 * @returns {Promise<void>}
 */
async function recordsOf(options, visit) {
  await search(options, () => [{ field: 'owner', operator: '==' }], ({ collection, docs }) => visit({ collection, docs }));
}

/**
 * Every document that names a person in another field than `owner`, whoever it belongs to.
 * @param {object} options - What recordsOf() takes
 * @param {function({ collection: string, docs: object[], field: string }): Promise<void>} visit -
 *   Called for each page. `field` is the one that names them, the first of several
 * @returns {Promise<void>}
 */
async function recordsNaming(options, visit) {
  const { omega, uid } = options;

  // No query of Firestore's finds an id deep in a field, so a collection with such fields is read whole
  const queriesOf = (rule) => (rule.scan ? [{}] : namingQueries(rule));

  await search(options, queriesOf, async ({ collection, docs, field }) => {
    if (field) {
      await visit({ collection, docs, field });
      return;
    }

    const fields = namingFields(ruleOf(omega, collection));
    const byField = Map.groupBy(docs, (doc) => fields.find((name) => holdsId(doc.get(name), uid)));
    byField.delete(undefined);

    for (const [name, naming] of byField) {
      await visit({ collection, docs: naming, field: name });
    }
  });
}

/**
 * Every document of one collection, each with the collections that lie below it. A document that
 * is not there itself, with a collection below it, is one of them (`doc.exists`).
 * @param {object} collection - The collection's reference
 * @returns {AsyncGenerator<{ doc: object, below: object[] }>}
 */
async function* documentsIn(collection) {
  const refs = await collection.listDocuments();

  for (let start = 0; start < refs.length; start += PAGE_SIZE) {
    const docs = await collection.firestore.getAll(...refs.slice(start, start + PAGE_SIZE));
    const below = await Promise.all(docs.map(({ ref }) => ref.listCollections()));

    for (const [index, doc] of docs.entries()) {
      yield { doc, below: below[index] };
    }
  }
}

module.exports = { ACCOUNTS, ruleOf, namingFields, withoutId, recordsOf, recordsNaming, documentsIn };
