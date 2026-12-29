/**
 * Schema rule for the backend's `records`: the collections that are an exception to omega's
 * own field names, or to what becomes of a person's documents. omega's own are the default,
 * so a brand's or a company's entry wins over them key by key. What an entry may hold:
 * validateRecords() in validate.js. docs/backend/personal-data.md.
 */
const { COLLECTIONS } = require('./records.js');

const RECORD_RULES = [
  {
    path:        'records',
    type:        'object',
    required:    false,
    nullable:    false,
    default:     COLLECTIONS,
    description: "The collections that are an exception, by name. Without one a document needs its `owner` (`omega test` fails on it), is in the copy a person asks for, and goes with their account. `{ owner: false }` belongs to nobody, `{ keep: true, remove: ['address'] }` stays without its owner and those fields, `{ download: false }` is in no copy. Each needs a `reason`, one sentence. omega's own exceptions are the default.",
  },
];

module.exports = { RECORD_RULES };
