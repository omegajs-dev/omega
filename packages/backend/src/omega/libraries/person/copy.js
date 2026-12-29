/**
 * The copy of a person's data: their sign-in, their sessions, and every document that belongs
 * to them, whatever collection it stands in, but for one whose rule says `download: false`.
 * A document of somebody else that names them is not in it. Each page is written before the next
 * is read, so it holds one page of documents at a time. docs/backend/personal-data.md
 */
const { finished } = require('node:stream/promises');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { withoutSecrets } = require('../../helpers/account.js');
const { getAuthUser } = require('../auth-user.js');
const { sessionsOf } = require('../sessions.js');
const { ACCOUNTS, ruleOf, recordsOf, documentsIn } = require('./records.js');

// The list of their open sessions
const SESSIONS = 'sessions';

/**
 * Write a person's data as one JSON object: `{ exportedAt, authRecord, sessions, <collection>: [...] }`,
 * `users` among the collections. What lies below a document has its path as the key: `chats/a/messages`.
 * @param {object} options
 * @param {object} options.ctx - The Context, whose start is the moment the copy names
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The person
 * @param {object} options.stream - A Writable: ended once the copy is whole, destroyed when it is not
 * @returns {Promise<number>} How many bytes it has
 * @throws {Error} When anything could not be read or written, or the account's record is not
 *   among what was found: a copy with a gap never goes out
 */
async function writeCopy({ ctx, omega, uid, stream }) {
  // Heard from the start: an error between two writes would end the process
  const ended = finished(stream, { readable: false });
  ended.catch(() => {});

  try {
    const size = await writeAll({ ctx, omega, uid, stream });

    stream.end();
    await ended;

    return size;
  } catch (e) {
    // A write to a stream that has ended says only that: its own error says why
    const error = stream.errored ?? e;
    stream.destroy(error);

    throw error;
  }
}

async function writeAll({ ctx, omega, uid, stream }) {
  const { admin } = omega.firebase;
  const authRecord = await readAuthRecord(admin, uid);
  const sessions = (await sessionsOf(admin, uid)).map(({ room, id, session }) => ({ ...session, id, room }));
  const copy = objectWriter(stream);
  const lists = new Set();
  const below = [];

  // A brand's own collection may be called `sessions` too: its documents stand behind these
  const add = async (list, rows) => {
    const isSessions = list === SESSIONS && !lists.has(SESSIONS);

    lists.add(list);
    await copy.rows(list, isSessions ? [...sessions, ...rows] : rows);
  };

  await copy.field('exportedAt', ctx.meta.startTime.timestamp);
  await copy.field('authRecord', authRecord);

  const skip = (collection) => ruleOf(omega, collection).download === false;

  await recordsOf({ omega, uid, skip }, async ({ collection, docs }) => {
    const found = await Promise.all(docs.map(({ ref }) => ref.listCollections()));
    const dataOf = (doc) => (collection === ACCOUNTS ? withoutSecrets(doc.data()) : doc.data());

    await add(collection, docs.map((doc) => ({ ...dataOf(doc), id: doc.id })));
    below.push(...found.flat().map(({ path }) => path));
  });

  if (!lists.has(ACCOUNTS)) {
    throw errorWithCode(`The copy of ${uid} has no account record: ${ACCOUNTS}/${uid} has no owner. Run npx omega manage --migration=users --execute`, 500);
  }

  // One list ends before the next begins, so what lies below a document waits here, by its path
  // alone. The loop comes to what it adds itself, too
  for (const path of below) {
    for await (const { doc, below: deeper } of documentsIn(admin.firestore().collection(path))) {
      if (doc.exists) {
        await add(path, [{ ...doc.data(), id: doc.id }]);
      }

      below.push(...deeper.map((collection) => collection.path));
    }
  }

  if (!lists.has(SESSIONS)) {
    await add(SESSIONS, []);
  }

  return copy.end();
}

/**
 * One JSON object, written to a stream as its parts come, in the form of
 * `JSON.stringify(object, null, 2)`. Each call waits until the stream has taken what it wrote.
 * @param {object} stream - The Writable
 * @returns {{ field: function(string, *): Promise<void>, rows: function(string, object[]): Promise<void>, end: function(): Promise<number> }}
 *   `field(name, value)` writes a whole value, before any list. `rows(list, values)` writes into
 *   the list of that name, whose calls follow each other. `end()` answers how many bytes it has
 */
function objectWriter(stream) {
  let size = 0;
  let open = null;
  let isEmpty = true;

  const write = (text) => new Promise((resolve, reject) => {
    size += Buffer.byteLength(text);
    stream.write(text, (error) => (error ? reject(error) : resolve()));
  });
  const json = (value, depth) => JSON.stringify(value, null, 2).replaceAll('\n', `\n${' '.repeat(depth)}`);
  const closing = () => (open === null ? '' : `${isEmpty ? '' : '\n  '}]`);

  return {
    field: (name, value) => write(`${size ? ',' : '{'}\n  ${json(name, 0)}: ${json(value, 2)}`),

    async rows(list, values) {
      if (list !== open) {
        await write(`${closing()},\n  ${json(list, 0)}: [`);
        open = list;
        isEmpty = true;
      }

      for (const value of values) {
        await write(`${isEmpty ? '' : ','}\n    ${json(value, 4)}`);
        isEmpty = false;
      }
    },

    async end() {
      await write(`${closing()}\n}`);

      return size;
    },
  };
}

/**
 * What Firebase itself holds of the person's sign-in. An account that is not there is said, and
 * any other error ends the copy.
 */
async function readAuthRecord(admin, uid) {
  const record = await getAuthUser(admin, uid);

  if (!record) {
    return { error: 'Unable to retrieve auth record' };
  }

  return {
    uid: record.uid,
    email: record.email,
    emailVerified: record.emailVerified,
    displayName: record.displayName,
    photoURL: record.photoURL,
    phoneNumber: record.phoneNumber,
    disabled: record.disabled,
    creationTime: record.metadata.creationTime,
    lastSignInTime: record.metadata.lastSignInTime,
    providerData: record.providerData.map(({ providerId, uid: providerUid, displayName, email, photoURL }) => ({
      providerId,
      uid: providerUid,
      displayName,
      email,
      photoURL,
    })),
  };
}

module.exports = { writeCopy };
