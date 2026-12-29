/**
 * A stored document as JSON, and back. JSON has no word for a time, a place, a link, bytes or
 * a list of numbers for a search, so each is written as `firebase/firestore` writes it in a
 * page: `{ type: 'firestore/timestamp/1.0', seconds, nanoseconds }`. The database page, an API
 * caller and an assistant can then compare what they read, and send it back.
 */
const _ = require('lodash');
const { DocumentReference, FieldValue, GeoPoint, Timestamp, getFirestore } = require('firebase-admin/firestore');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { isPlainObject } = require('@omega.js/config/merge');

// Per kind: its name in `type`, its class, what it holds as JSON (`write`), and the way back
// (`read`), which throws or answers something else for values that do not fit
const KINDS = [
  {
    type: 'firestore/timestamp/1.0',
    Class: Timestamp,
    write: ({ seconds, nanoseconds }) => ({ seconds, nanoseconds }),
    read: ({ seconds, nanoseconds }) => new Timestamp(seconds, nanoseconds),
  },
  {
    type: 'firestore/geoPoint/1.0',
    Class: GeoPoint,
    write: ({ latitude, longitude }) => ({ latitude, longitude }),
    read: ({ latitude, longitude }) => new GeoPoint(latitude, longitude),
  },
  {
    type: 'firestore/documentReference/1.0',
    Class: DocumentReference,
    write: ({ path }) => ({ referencePath: path }),
    read: ({ referencePath }, firestore = getFirestore()) => firestore.doc(referencePath),
  },
  {
    type: 'firestore/bytes/1.0',
    Class: Uint8Array,
    write: (bytes) => ({ bytes: Buffer.from(bytes).toString('base64') }),
    read: ({ bytes }) => Buffer.from(bytes, 'base64'),
  },
  {
    type: 'firestore/vectorValue/1.0',
    // The library exports the maker of one and not its class
    Class: FieldValue.vector([]).constructor,
    write: (vector) => ({ vectorValues: vector.toArray() }),
    read: ({ vectorValues }) => vectorValues.every(Number.isFinite) && FieldValue.vector(vectorValues),
  },
];

/**
 * What a stored value is as JSON, through every list and group of fields.
 * @param {*} value - A document's data, or one value of it, as Firestore hands it over. Never changed.
 * @returns {*} It in what JSON can say, so a number it has no word for (NaN) is null.
 */
function toJson(value) {
  const kind = KINDS.find(({ Class }) => value instanceof Class);

  if (kind) {
    return { type: kind.type, ...toJson(kind.write(value)) };
  } else if (Array.isArray(value)) {
    return value.map((item) => toJson(item));
  } else if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, toJson(item)]));
  }

  return typeof value === 'number' ? JSON.parse(JSON.stringify(value)) : value;
}

/**
 * The value to store that a JSON stands for, through every list and group of fields.
 * @param {*} value - As toJson() answers it, or typed by hand. Never changed.
 * @param {object} [options]
 * @param {object} [options.firestore] - The database it is for, which a link points into (default: the default app's).
 * @param {Array<string|number>} [options.at] - Where it stands in its document, for a refusal to name.
 * @returns {*} It with each of the five kinds made. A `type` that names none is a field like the rest.
 * @throws {Error} A `code: 400` error, for a kind whose values do not fit it.
 */
function fromJson(value, { firestore, at = [] } = {}) {
  const below = (item, key) => fromJson(item, { firestore, at: [...at, key] });

  if (Array.isArray(value)) {
    return value.map(below);
  } else if (!isPlainObject(value)) {
    return value;
  }

  const kind = KINDS.find(({ type }) => type === value.type);

  return kind
    ? readKind(kind, value, { firestore, at })
    : Object.fromEntries(Object.entries(value).map(([field, item]) => [field, below(item, field)]));
}

/**
 * The document to store that a JSON stands for. Field by field, since a document is a group of
 * fields whatever its own `type` says.
 * @param {*} document - The data of one, as toJson() answers it or typed by hand. Never changed.
 * @param {object} [options] - `firestore`, as fromJson() takes it.
 * @returns {*} It with each kind made. What is no group of fields stays as it is, for Firestore to refuse.
 * @throws {Error} What fromJson() throws, naming the field.
 */
function documentFromJson(document, { firestore } = {}) {
  return isPlainObject(document)
    ? Object.fromEntries(Object.entries(document).map(([field, value]) => [field, fromJson(value, { firestore, at: [field] })]))
    : document;
}

// One of the five kinds. It fits when it says the same again: one with a field too many does not,
// nor does a path or a base64 text that Google reads as another one
function readKind({ read }, value, { firestore, at }) {
  let made = null;

  try {
    made = read(value, firestore);
  } catch (e) {
    // Google's classes throw on a value of the wrong type or out of range: nothing is made of it
  }

  if (!_.isEqual(toJson(made), value)) {
    throw errorWithCode(`Unreadable ${value.type} at ${at.join('.')}`, 400);
  }

  return made;
}

module.exports = { toJson, documentFromJson };
