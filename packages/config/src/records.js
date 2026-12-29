/**
 * records.js: omega's own field names of a document in Firestore and in the Realtime
 * Database, and omega's collections that are an exception. The list is records.json,
 * which the plugin's `fields` hook reads too. docs/backend/firestore.md.
 *
 *   FIELDS         name (dots for a nested one) -> { holds, person, insteadOf, insteadOfId }:
 *                  names that are wrong always, or beside the id the field holds
 *   COLLECTIONS   name -> the defaults of targets.backend.records. omega's own keys: `ids`, where an id
 *                  may stand, `scan`, deep in them too, `nobody`, the text in place of a deleted
 *                  person's id where `null` would mean everybody, `files`, a storage folder for each
 *   PERSON_FIELDS  [{ name, list }], each field that holds a person's id, `list` for a list of them
 */
const { fields: FIELDS, collections: COLLECTIONS } = require('./records.json');

const PERSON_FIELDS = Object.entries(FIELDS)
  .filter(([, { person }]) => person)
  .map(([name, { person }]) => ({ name, list: person === 'list' }));

module.exports = { FIELDS, COLLECTIONS, PERSON_FIELDS };
