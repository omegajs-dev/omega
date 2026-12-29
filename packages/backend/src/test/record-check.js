/**
 * What `omega test` reads of the emulator's documents after the last suite: each needs its
 * `owner`, no field may have a wrong name of omega's list, and a person's id may stand in no
 * field the list does not name, since the download and the deletion of a person's data
 * would miss it there. In a collection a deletion keeps, the owner's id may stand only where
 * it is taken out. The list: @omega.js/config/records. docs/backend/firestore.md.
 *
 *   checkRecords({ admin, records }) -> string[], one line for each fault
 */
const { FIELDS, PERSON_FIELDS } = require('@omega.js/config/records');
const { isPlainObject } = require('@omega.js/config/merge');
const { documentsIn, namingFields } = require('../omega/libraries/person/records.js');
const { SEED_MARKER } = require('./account-create.js');

// How many accounts one read takes
const PAGE_SIZE = 500;

// The most documents a line names
const SHOWN = 5;

// The fault of a document with no `owner`. Any other is the words that follow the document's name
const NO_OWNER = 'no owner';

// The names a second person may stand under in any collection
const SECOND_PERSON = namingFields({});

/** The ids of every account the Auth emulator holds. */
async function readPeople(admin) {
  const people = new Set();
  let pageToken;

  do {
    const page = await admin.auth().listUsers(PAGE_SIZE, pageToken);
    page.users.forEach(({ uid }) => people.add(uid));
    pageToken = page.pageToken;
  } while (pageToken);

  return people;
}

/**
 * The person a document belongs to. One with no `owner` that stands under a person's id is
 * theirs, so its other faults are told apart from the missing field.
 * @returns {string|null|undefined} Undefined for a document that does not say.
 */
function ownerOf(id, data, people) {
  if (data?.owner === null || (data?.owner && typeof data.owner === 'string')) {
    return data.owner;
  }

  return people.has(id) ? id : undefined;
}

/**
 * Every document of a collection and of those below its documents, those that are there.
 * @param {object} collection - The collection's reference.
 * @param {Set<string>} people - readPeople()'s.
 * @param {{path: string, owner: string|null|undefined}} [above] - The top document it lies below.
 * @returns {AsyncGenerator<{id: string, path: string, data: object, above: object|undefined}>}
 */
async function* readDocuments(collection, people, above) {
  for await (const { doc, below } of documentsIn(collection)) {
    const { id, ref: { path } } = doc;
    const data = doc.data();

    // What stands under the id of the seed's own throwaway account is no document of the suites
    if (id.startsWith(SEED_MARKER)) {
      continue;
    }

    if (doc.exists) {
      yield { id, path, data, above };
    }

    for (const deeper of below) {
      yield* readDocuments(deeper, people, above ?? { path, owner: ownerOf(id, data, people) });
    }
  }
}

/**
 * Each place a person's id stands in a value.
 * @param {*} value
 * @param {Set<string>} people - readPeople()'s.
 * @param {string} path - The value's field. What stands in a list, or as a key, stands in the field that holds it.
 * @returns {Array<{path: string, uid: string}>}
 */
function peopleIn(value, people, path) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => peopleIn(item, people, path));
  }

  if (isPlainObject(value)) {
    return Object.entries(value).flatMap(([key, item]) => [
      ...(people.has(key) ? [{ path: path || key, uid: key }] : []),
      ...peopleIn(item, people, path ? `${path}.${key}` : key),
    ]);
  }

  return people.has(value) ? [{ path, uid: value }] : [];
}

/**
 * The right name of a top field, when the list knows its name for a wrong one. Some names are
 * wrong only with the id that the right field holds: a person's, or the document's own.
 */
function rightNameOf(key, value, { id, people }) {
  const known = Object.entries(FIELDS).find(([, { person, insteadOf = [], insteadOfId = [] }]) => (
    insteadOf.includes(key) || (insteadOfId.includes(key) && (person ? people.has(value) : value === id))));

  return known?.[0];
}

/** The fields of a second person that hold no id, or no list of them, whichever the list asks for. */
function misshapenIn(data) {
  const isId = (value) => typeof value === 'string';

  return PERSON_FIELDS.filter(({ name, list }) => {
    const value = data[name];

    return name !== 'owner' && value !== undefined && value !== null
      && !(list ? Array.isArray(value) && value.every(isId) : isId(value));
  });
}

const misshapenField = ({ name, list }) => (list
  ? `${name} is no list of ids, and no search finds a person in it. Store the ids alone, as a list.`
  : `${name} is no single id, and no search finds a person in it. Store the person's id alone.`);

const unnamedField = (path) => `${path} holds a person's id, and omega's list has no field of that name. The document's own person is owner, and a second one is ${SECOND_PERSON.join(' or ')}.`;

const keptField = (path) => `${path} holds the owner's id, and the deletion of their account leaves it there: the collection is kept. Name the field in its \`remove\`, in targets.backend.records.`;

/**
 * The faults of a document below another one. It goes with the one above it, so it needs no
 * `owner`, and only the id of somebody else in it is one: no search finds a person there. Below
 * a document that is kept the owner's own id is one too, for it would stay.
 */
function faultsBelow({ data, above }, people, keep) {
  const found = peopleIn(data, people, '');

  return [
    ...found.filter(({ uid }) => uid !== above.owner)
      .map(({ path }) => (PERSON_FIELDS.some(({ name }) => name === path)
        ? `${path} holds a person's id, and it is not the owner of ${above.path}. No search finds a document below another one, so keep it in a collection of its own.`
        : unnamedField(path))),
    ...found.filter(({ uid }) => keep && uid === above.owner)
      .map(({ path }) => `${path} holds the owner's id, and the deletion of their account leaves it there: ${above.path} is kept, with all that lies below it.`),
  ];
}

/** The faults of a document of a collection, by the list and by the collection's own exception. */
function faultsOf({ id, data, above }, people, { owner, keep = false, remove = [], ids = [] } = {}) {
  if (above) {
    return faultsBelow({ data, above }, people, keep);
  }

  const person = ownerOf(id, data, people);
  const hasOwner = person !== undefined && data.owner === person;
  const wrong = Object.entries(data)
    .map(([key, value]) => ({ key, right: rightNameOf(key, value, { id, people }) }))
    .filter(({ right }) => right);
  const misshapen = misshapenIn(data);

  // A field that has a line for its name or its shape needs none for the id in it
  const named = [...PERSON_FIELDS.map(({ name }) => name), ...wrong.map(({ key }) => key)];
  const whole = [...ids, ...misshapen.map(({ name }) => name)];
  const liesIn = (fields, path) => fields.some((field) => path === field || path.startsWith(`${field}.`));
  const found = peopleIn(data, people, '').filter(({ path }) => !named.includes(path) && !liesIn(whole, path));

  return [
    ...(hasOwner || owner === false ? [] : [NO_OWNER]),
    ...wrong.map(({ key, right }) => `${key} is called ${right}.`),
    ...misshapen.map(misshapenField),
    ...found.filter(({ uid }) => uid !== person).map(({ path }) => unnamedField(path)),
    ...found.filter(({ path, uid }) => keep && uid === person && !liesIn(remove, path)).map(({ path }) => keptField(path)),
  ];
}

/** One fault of a collection as a line, which names the first documents that have it. */
function lineOf(collection, fault, paths) {
  const more = paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : '';
  const shown = `${paths.slice(0, SHOWN).join(', ')}${more}`;

  return fault === NO_OWNER
    ? `${collection}: ${paths.length === 1 ? '1 document has' : `${paths.length} documents have`} no owner (${shown}). Store the person's id, or null for nobody. A collection that belongs to nobody goes into targets.backend.records, with a reason.`
    : `${shown}: ${fault}`;
}

/**
 * Hold every document of the emulator to omega's own field names.
 * @param {object} options
 * @param {object} options.admin - firebase-admin, its default app the emulator's.
 * @param {object} options.records - The resolved `targets.backend.records`: the collections that are an exception, omega's own among them.
 * @returns {Promise<string[]>} One line for each fault of each collection; empty when nothing is wrong.
 */
async function checkRecords({ admin, records }) {
  const people = await readPeople(admin);
  const lines = [];

  for (const collection of await admin.firestore().listCollections()) {
    const found = new Map();

    for await (const document of readDocuments(collection, people)) {
      for (const fault of new Set(faultsOf(document, people, records[collection.id]))) {
        if (!found.has(fault)) found.set(fault, []);
        found.get(fault).push(document.path);
      }
    }

    found.forEach((paths, fault) => lines.push(lineOf(collection.id, fault, paths)));
  }

  return lines;
}

module.exports = { checkRecords };
