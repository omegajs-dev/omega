/**
 * What becomes of everything stored for a person once their account is gone: each document of
 * theirs goes, with what lies below it, but for a collection whose rule keeps it, without the
 * person. A document that only names them stays, without their id.
 * `omega_usersDeletionOnWrite` runs it. docs/backend/personal-data.md
 */
const { isDeepStrictEqual } = require('node:util');
const { FieldValue } = require('firebase-admin/firestore');
const _ = require('lodash');
const { getAtPath } = require('@omega.js/config');
const { mergeValue } = require('@omega.js/config/merge');
const { redactTextForLog } = require('../../helpers/log-redaction.js');
const { dropFolder } = require('../bucket.js');
const { mergeFields, updateExisting } = require('../existing-doc.js');
const { sessionsOf } = require('../sessions.js');
const { DELETIONS } = require('./deletion-job.js');
const { personFolder } = require('./files.js');
const { ruleOf, namingFields, withoutId, recordsOf, recordsNaming } = require('./records.js');

/** The fields a document has of those named, without one that lies in another: Firestore refuses the pair. */
function fieldsIn(data, names) {
  const fields = [...new Set(names)].filter((name) => getAtPath(data, name) !== undefined);

  return fields.filter((name) => !fields.some((other) => name.startsWith(`${other}.`)));
}

/**
 * What takes the person out of a document that is kept: nobody is its `owner`, and the fields
 * that its collection's rule names are gone, those it has.
 * @param {object} data - The document
 * @param {{ remove?: string[], ids?: string[] }} rule - The collection's rule
 * @returns {object} The update, for Firestore's `update()`
 */
function withoutPerson(data, { remove = [], ids = [] }) {
  const fields = fieldsIn(data, [...remove, ...ids]);

  return { ...Object.fromEntries(fields.map((field) => [field, FieldValue.delete()])), owner: null };
}

/**
 * Store what a run found out about a document of a person who is gone, and in the same write
 * take them out of it, by the rule of its collection.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {object} options.ref - The document's reference
 * @param {object} options.stored - The document as the run read it
 * @param {object} options.outcome - The fields to merge into it
 * @returns {Promise<void>}
 */
async function storeWithoutPerson({ omega, ref, stored, outcome }) {
  const update = withoutPerson(mergeValue(stored, outcome), ruleOf(omega, ref.parent.id));

  await updateExisting(ref, ...mergeFields(_.omit(outcome, Object.keys(update))), ...Object.entries(update).flat());
}

/**
 * The update that takes a person's id out of a document that is not theirs, wherever one may
 * stand. Where nothing there means everybody, as in a push to one person, the rule has a text.
 */
function withoutName(data, uid, rule) {
  return Object.fromEntries(fieldsIn(data, namingFields(rule))
    .map((field) => ({ field, value: getAtPath(data, field) }))
    .map(({ field, value }) => ({ field, value, without: withoutId(value, uid, rule.nobody ?? null) }))
    .filter(({ value, without }) => !isDeepStrictEqual(value, without))
    .map(({ field, without }) => [field, without]));
}

/** Why something failed. recursiveDelete() leaves its message open and says it in the last error of its chain. */
function reasonOf({ message, stack }) {
  const cause = message.endsWith(': ') ? stack.split('Caused by: ').at(-1).split('\n')[0] : '';

  return redactTextForLog(`${message}${cause}`);
}

/**
 * Take a person out of the whole project. It asks everything anew each time, so a run after one
 * that failed, or was cut off, does what is left.
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The person, whose account is gone
 * @returns {Promise<{ gone: Object<string, number>, kept: Object<string, number>, left: Object<string, string> }>}
 *   How many documents went and stayed, by collection, and the error of each collection that is
 *   not done, `files` and `sessions` among them
 */
async function erasePerson({ ctx, omega, uid }) {
  const { admin } = omega.firebase;
  const writer = admin.firestore().bulkWriter();
  const [gone, kept, left] = [{}, {}, {}];

  const fail = (name, error) => {
    left[name] = reasonOf(error);
  };
  const search = {
    omega,
    uid,
    // The job this runs in, which ends by itself
    skip: (collection) => collection === DELETIONS,
    onError: fail,
  };

  try {
    await recordsOf(search, async ({ collection, docs }) => {
      const rule = ruleOf(omega, collection);
      const counts = rule.keep ? kept : gone;

      const writes = docs.map(async (doc) => {
        await (rule.keep
          ? writer.update(doc.ref, withoutPerson(doc.data(), rule))
          : removeDocument({ omega, doc, rule, writer }));

        counts[collection] = (counts[collection] ?? 0) + 1;
      });

      // The writer sends a full batch by itself, and the last one when it is asked to
      await Promise.all([...writes, writer.flush()]);
    });

    await recordsNaming(search, async ({ collection, docs }) => {
      const rule = ruleOf(omega, collection);

      // As it was read: somebody else's document can change meanwhile, and the next run asks again
      const writes = docs.map((doc) => (
        writer.update(doc.ref, withoutName(doc.data(), uid, rule), { lastUpdateTime: doc.updateTime })));

      await Promise.all([...writes, writer.flush()]);
    });
  } finally {
    await writer.close();
  }

  await dropFolder(omega, personFolder(uid)).catch((error) => fail('files', error));
  await removeSessions(admin, uid).catch((error) => fail('sessions', error));

  report({ ctx, uid, gone, kept, left });

  return { gone, kept, left };
}

/** Remove a document with everything below it, and first the files it has in the storage. */
async function removeDocument({ omega, doc, rule, writer }) {
  if (rule.files && doc.get('files')) {
    await dropFolder(omega, `${doc.ref.path}/`);
  }

  await omega.firebase.admin.firestore().recursiveDelete(doc.ref, writer);
}

async function removeSessions(admin, uid) {
  const sessions = await sessionsOf(admin, uid);

  await Promise.all(sessions.map(({ room, id }) => admin.database().ref(`${room}/${id}`).remove()));
}

/** One line on what is done, omega's collections and the brand's in one list, and one on what is not. */
function report({ ctx, uid, gone, kept, left }) {
  const listed = (counts) => Object.entries(counts).map(([collection, count]) => `${collection} ${count}`).join(', ');
  const done = [
    ...(Object.keys(gone).length ? [`${listed(gone)} are gone`] : []),
    ...(Object.keys(kept).length ? [`${listed(kept)} are kept without the person`] : []),
  ];

  ctx.log(`Deletion of ${uid}: ${done.join('. ') || 'nothing was found'}`);

  if (Object.keys(left).length) {
    ctx.error(`Deletion of ${uid} is not finished, still there: ${describeLeft(left)}`);
  }
}

/** What is left and why, in one line: `essays (<error>), files (<error>)`. */
function describeLeft(left) {
  return Object.entries(left).map(([name, error]) => `${name} (${error})`).join(', ');
}

module.exports = { withoutPerson, storeWithoutPerson, erasePerson, describeLeft };
