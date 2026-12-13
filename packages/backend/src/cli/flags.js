/**
 * The flags the backend's CLI declares to the one argv parse (`@omega.js/devkit/argv`).
 *
 * Only a value-less flag is declared: every other one takes the next token as its
 * value, so an undeclared `firestore:delete --production users/abc123` would lose
 * the doc path. Those of a verb that takes paths are on its verb row.
 *
 * A multiple is a value flag that accumulates when repeated: firestore's `--where`
 * builds an AND query out of every clause passed, and one clause stays a string.
 */

const BOOLEAN_FLAGS = [
  'legacy', 'force', 'raw', 'emulator', 'seed', 'production',
  'direct', 'dry-run', 'secrets', 'https', 'merge', 'major', 'force-fresh',
];

const MULTIPLE_FLAGS = ['where'];

module.exports = { BOOLEAN_FLAGS, MULTIPLE_FLAGS };
