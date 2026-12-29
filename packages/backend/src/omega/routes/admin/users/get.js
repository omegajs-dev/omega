/**
 * GET /admin/users - List the accounts, or read one by its uid or its address
 * Admin-only. Joins what Firebase Auth alone knows and no client can read (providers,
 * disabled, email verification, last sign-in) with each record. Powers the admin users
 * table and the list_users MCP tool. Its params (query): the schema,
 * schemas/admin/users/get.js.
 */
import { requireAdmin } from '../../../helpers/guards.js';
import { lookUp } from '../../../libraries/look-up.js';
import { readAccount, authRecordsOf, rowOf } from './utils.js';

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
  analytics.event('admin/users', { action: 'list', count: users.length, search: !!data.search });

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
    const doc = await omega.utilities.getRecord('users', search);

    return { records: doc ? [{ ...doc.data(), id: search }] : [], nextCursor: null };
  }

  return { records: docs, nextCursor };
}
