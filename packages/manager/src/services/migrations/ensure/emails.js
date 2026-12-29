/**
 * Mails migration: names the person of each old mail as `owner`, moves the time of a sent
 * one under `metadata` and drops its blind copies: a copy of a person's data hands the mail
 * to them. `emails` keeps the sent mails, `emails-queue` those that wait.
 *
 * An old mail kept no account, so its person is whoever has its one address. One to several
 * people, or to an address no account has, belongs to nobody. No schema validation on
 * purpose: the mailer owns the shape.
 */
const { runMigrations, FieldValue } = require('../lib/migration-runner.js');

// Each collection of mails, with where a mail of it says whom it goes to
const MAILS = [
  { collection: 'emails', readersOf: (data) => data.request?.to },
  { collection: 'emails-queue', readersOf: (data) => data.settings?.to },
];

/** The one a mail goes to, as the mail names them: an address, a uid, or a record with one of the two. Null for none or several. */
function onlyReader(to) {
  const readers = [to].flat().filter(Boolean);

  return readers.length === 1 ? readers[0] : null;
}

/**
 * Create the search for a reader's account. Many mails go to one address, so each is asked
 * for once.
 *
 * @param {Object} authAdmin - The service's Auth client
 * @returns {function(string|Object|null): Promise<string|null>} The reader's uid, or null
 */
function createAccountSearch(authAdmin) {
  const lookups = new Map();

  const uidOfAddress = (address) => {
    if (!lookups.has(address)) {
      lookups.set(address, authAdmin.getUserByEmail(address).then((user) => user?.uid || null));
    }
    return lookups.get(address);
  };

  return async (reader) => {
    const named = typeof reader === 'string' ? reader : reader?.auth?.uid || reader?.auth?.email || reader?.email;

    if (!named) {
      return null;
    }

    // The mailer takes a text with no @ for a uid
    return named.includes('@') ? uidOfAddress(named) : named;
  };
}

/** Moves the time of a sent mail: `created` → `metadata.created`. */
function moveCreated(data) {
  if (data.created === undefined) {
    return null;
  }

  return {
    ...(data.metadata?.created ? {} : { 'metadata.created': data.created }),
    created: FieldValue.delete(),
  };
}

/** Drops who else got a sent mail without its reader seeing it. One that waits keeps them, under `settings`. */
function dropBlindCopies(data) {
  return data.request?.bcc === undefined ? null : { 'request.bcc': FieldValue.delete() };
}

/**
 * Mails migration handler.
 *
 * @param {Object} context - Handler context (authAdmin + firestore from setup)
 * @returns {Object} Migration results, one stats block per collection
 */
module.exports = async function ensureEmails(context) {
  const uidOf = createAccountSearch(context.authAdmin);

  return runMigrations(context, MAILS.map(({ collection, readersOf }) => ({
    collection,
    fixes: [
      // Fix: the one reader's account → owner
      async (data) => (data.owner === undefined ? { owner: await uidOf(onlyReader(readersOf(data))) } : null),

      moveCreated,
      dropBlindCopies,
    ],
  })));
};
