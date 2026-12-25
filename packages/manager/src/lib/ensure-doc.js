/**
 * One Firestore document kept as omega wants it, the whole step of every service that
 * owns one in another product: read it, compare the fields omega owns, write those.
 *
 * Every other field of the document belongs to that product and is never written.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { getAtPath } = require('@omega.js/config');
const { withoutNulls } = require('@omega.js/config/merge');

const { change } = require('./change.js');

// An absent field and a null one say the same, at any depth
const plain = (value) => withoutNulls(value ?? null);

/**
 * Bring one document in line.
 * @param {object} context - Handler context: `db`, the FirestoreREST client of the product, and the runner's `changes`
 * @param {object} spec
 * @param {string} spec.path - The document's path
 * @param {string} spec.label - The document in the step's words, after "update" and "create"
 * @param {object} spec.desired - The values omega wants
 * @param {string[]} [spec.fields] - The dotted fields omega owns, one with no value in `desired` removed. None: the document is replaced whole
 * @param {string} [spec.missing] - The line that fails the step when the document does not exist. None: it is made
 * @returns {Promise<{ status: string, error: string }|undefined>} The step's failure, or nothing
 */
async function ensureDoc(context, { path, label, desired, fields, missing }) {
  const { db } = context;
  const current = await db.getDoc(path);

  if (!current && missing) {
    console.log(`      ${chalk.red('✗')} ${missing}`);
    return { status: 'error', error: missing };
  }

  // A document replaced whole is compared key by key, an extra one of its own included
  const valueOf = fields ? getAtPath : (doc, key) => doc?.[key];
  const differing = (fields || Object.keys({ ...current, ...desired }))
    .filter((field) => !isDeepStrictEqual(plain(valueOf(current, field)), plain(valueOf(desired, field))));

  if (current && differing.length === 0) {
    console.log(`      ${chalk.green('✓')} In sync: ${label}`);
    return;
  }

  if (current) console.log(`      ${chalk.dim(`→ Differs: ${differing.join(', ')}`)}`);
  await change(context, {
    what: `${current ? 'update' : 'create'} ${label}`,
    write: () => (fields ? db.patchDoc(path, desired, fields) : db.setDoc(path, desired)),
  });
}

module.exports = { ensureDoc };
