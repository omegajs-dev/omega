/**
 * GET /admin/users - List the accounts, or read one by its uid or its address
 * Admin-only. Joins what Firebase Auth alone knows and no client can read (providers,
 * disabled, email verification, last sign-in) with each record. Powers the admin users
 * table and the list_users MCP tool. Its params (query): the schema,
 * schemas/admin/users/get.js.
 */
import accounts from '../../../helpers/account.js';
import { requireAdmin } from '../../../helpers/guards.js';
import { lookUp, accountByEmail } from '../../../libraries/look-up.js';

const { withoutSecrets } = accounts;

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  // One account
  if (data.uid || data.email) {
    const account = await lookUp(() => readAccount(omega, data));

    if (!account) {
      return ctx.respond('User not found', { code: 404 });
    }

    ctx.forUser(account.uid).log('Read the account');

    // Never printed: it is the person's whole record
    return ctx.respond({ success: true, user: account }, { log: false });
  }

  const { records, nextCursor } = await readRecords(omega, data);

  // The auth records in ONE batch call. A list still answers what the records say without them
  const authRecords = records.length
    ? await authRecordsOf(omega, records.map(({ id }) => ({ uid: id }))).catch((e) => {
      ctx.warn(`Listed without their sign-ins, Firebase Auth could not be read: ${e.message}`);
      return [];
    })
    : [];
  const users = records.map((record) => rowOf(record.id, record, authRecords.find(({ uid }) => uid === record.id)));

  // Track analytics
  analytics.event('admin/users/list', { count: users.length, search: !!data.search });

  return ctx.respond({
    success: true,
    users,
    count: users.length,
    nextCursor,
  });
};

/**
 * One page of the accounts' records, newest first. A search is an email prefix range scan (the
 * users schema stores auth.email lowercased); one that is a uid falls back to that record.
 */
async function readRecords(omega, { search, limit, startAfter }) {
  const prefix = search.toLowerCase();
  const { docs, nextCursor } = await omega.utilities.listDocs('users', {
    // U+F8FF sorts after every letter an address holds
    query: (records) => (prefix
      ? records.orderBy('auth.email').startAt(prefix).endAt(`${prefix}\uf8ff`)
      : records.orderBy('metadata.created.timestampUNIX', 'desc')),
    limit,
    startAfter,
  });

  if (search && !docs.length && !startAfter && !search.includes('@')) {
    const record = await readRecord(omega, search);

    return { records: record ? [{ ...record, id: search }] : [], nextCursor: null };
  }

  return { records: docs, nextCursor };
}

/**
 * One account: its row of the list, and its whole record, each secret in it null. An anonymous
 * visitor has a sign-in and no record. Null when neither is there.
 */
async function readAccount(omega, { uid, email }) {
  const address = email.toLowerCase();
  const found = uid || (await accountByEmail(omega.firebase.admin, address))?.id;
  const [auth] = await authRecordsOf(omega, [found ? { uid: found } : { email: address }]).catch(noneIfImpossible);
  const id = found || auth?.uid;
  const record = id ? await readRecord(omega, id) : null;

  return auth || record
    ? { ...rowOf(id, record || {}, auth), record: record && withoutSecrets(record) }
    : null;
}

/** An account's stored record, null when it has none. */
async function readRecord(omega, uid) {
  const doc = await omega.utilities.getRecord('users', uid);

  return doc && doc.data();
}

/** The Auth record of each account that has one. */
async function authRecordsOf(omega, identifiers) {
  const { users } = await omega.firebase.admin.auth().getUsers(identifiers);

  return users;
}

/** For its catch: Firebase refuses a uid or an address no account can have, so nobody has it. */
function noneIfImpossible(e) {
  if (`${e.code}`.startsWith('auth/invalid-')) return [];
  throw e;
}

/** An account as the list answers it. */
function rowOf(uid, stored, auth) {
  return {
    uid,
    email: stored.auth?.email || auth?.email || null,
    created: stored.metadata?.created?.timestamp || auth?.metadata?.creationTime || null,
    plan: stored.subscription?.product?.id || 'basic',
    subscriptionStatus: stored.subscription?.status || null,
    roles: stored.roles || {},
    // The auth-record join
    auth: auth
      ? {
        disabled: auth.disabled === true,
        emailVerified: auth.emailVerified === true,
        lastSignIn: auth.metadata?.lastSignInTime || null,
        providers: (auth.providerData || []).map((p) => p.providerId),
      }
      : null,
  };
}
