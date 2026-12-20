const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { REFRESH_TIMEOUT_MS } = require('./_grant.js');

// The refresh lease. Two instances refreshing the SAME account at once would spend a
// one-time refresh token twice, and a per-process lock cannot see the other instance, so
// the lease is a NOTE ON THE RECORD, taken in a Firestore transaction
// (docs/backend/connections.md § Concurrent refreshes).

// A lease older than this is STALE and anybody may take it: an instance that
// crashed mid-refresh (or was evicted) never runs its own clear, and a record
// that stayed leased forever would refuse every later refresh.
const LEASE_TTL_SECONDS = 30;

// How the loser waits for the winner's write: re-read every POLL, give up after WAIT.
const LEASE_POLL_MS = 500;
const LEASE_WAIT_MS = 10000;

// The lease has to OUTLIVE the provider call it protects, or a slow provider lets a
// second caller win it under a running refresh. Asserted at load, so whoever changes
// either number learns at boot, not from a dead token in production.
if (LEASE_TTL_SECONDS * 1000 <= REFRESH_TIMEOUT_MS) {
  throw new Error(`Connections refresh lease: LEASE_TTL_SECONDS (${LEASE_TTL_SECONDS}s) must exceed the refresh step's REFRESH_TIMEOUT_MS (${REFRESH_TIMEOUT_MS}ms) — a lease that expires under a running refresh lets a second caller spend the same one-time refresh token`);
}

// ONE id per process, minted at module load: the lease says which instance holds
// it, so a stalled refresh is nameable in a log and in the 409 a loser answers.
const INSTANCE_ID = crypto.randomBytes(8).toString('hex');

/**
 * The stored connection record, whatever the document is missing.
 *
 * @param {object} snapshot - A Firestore document snapshot
 * @param {string} provider - The provider key
 * @param {string} id - The linked account's identity id
 * @returns {object} The record, or {}
 */
function connectionRecord(snapshot, provider, id) {
  return (snapshot.data() || {}).connections?.[provider]?.[id] || {};
}

/**
 * Whether a lease note is still in force: present and younger than the expiry.
 *
 * @param {object|undefined} note - A record's `refreshing` note
 * @returns {boolean}
 */
function leaseIsFresh(note) {
  return !!note && Math.floor(Date.now() / 1000) - (note.timestampUNIX || 0) < LEASE_TTL_SECONDS;
}

/**
 * The `holds` test of a lease's holder: the record still carries THIS note.
 *
 * @param {object} lease - The note acquireRefreshLease() answered the winner
 * @returns {function(object): boolean}
 */
function holdsLease(lease) {
  return (record) => record.refreshing?.instance === lease.instance
    && record.refreshing?.timestamp === lease.timestamp;
}

/**
 * Change one connection record after a provider call, only while it is still
 * the record that call was made for: one transaction reads it, asks `holds`,
 * and writes on yes. No user document, or no record at that id, writes nothing.
 *
 * @param {object} options - `admin`, the `uid`, the `provider` key and the account's `id`
 * @param {function(object): boolean} options.holds - Asked with the stored record
 * @param {object} options.record - The change merged at the record's path, or `FieldValue.delete()`
 * @param {object} [options.metadata] - The document's `metadata`, merged beside it
 * @returns {Promise<boolean>} True when it wrote
 */
async function writeHeldConnection({ admin, uid, provider, id, holds, record, metadata }) {
  const firestore = admin.firestore();
  const docRef = firestore.doc(`users/${uid}`);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef);
    const stored = connectionRecord(snapshot, provider, id);

    if (!Object.keys(stored).length || !holds(stored)) {
      return false;
    }

    transaction.set(docRef, {
      connections: { [provider]: { [id]: record } },
      ...(metadata ? { metadata } : {}),
    }, { merge: true });

    return true;
  });
}

/**
 * Take the refresh lease on `users/<uid>.connections.<provider>.<id>` in a
 * transaction. The WINNER refreshes and clears the lease (its own write, or
 * clearRefreshLease() on failure); a LOSER waits in awaitRefreshedToken(); an
 * id with no stored token is `missing` and nothing is written.
 *
 * @param {object} options - `admin`, the `uid`, the `provider` key and the account's `id`
 * @returns {Promise<{won: boolean, missing: boolean, lease: object|null, updatedUNIX: number, token: object|undefined}>}
 *   The lease note (this caller's, or the holder's), the `updated.timestampUNIX`
 *   seen at entry (what a loser watches), and the token the TRANSACTION saw
 */
async function acquireRefreshLease({ admin, uid, provider, id }) {
  const firestore = admin.firestore();
  const docRef = firestore.doc(`users/${uid}`);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef);
    const record = connectionRecord(snapshot, provider, id);

    const nowMs = Date.now();
    const nowUNIX = Math.floor(nowMs / 1000);
    const updatedUNIX = record.updated?.timestampUNIX || 0;
    const held = record.refreshing;

    // No stored account at that id: nothing to refresh, and a lease note
    // written there would plant a record with no token
    if (!record.token) {
      return { won: false, missing: true, lease: null, updatedUNIX, token: undefined };
    }

    if (leaseIsFresh(held)) {
      return { won: false, missing: false, lease: held, updatedUNIX, token: record.token };
    }

    // Never stamp(): holdsLease() tells two leases of one process apart by the milliseconds
    const lease = {
      instance: INSTANCE_ID,
      timestamp: new Date(nowMs).toISOString(),
      timestampUNIX: nowUNIX,
    };

    transaction.set(docRef, {
      connections: { [provider]: { [id]: { refreshing: lease } } },
    }, { merge: true });

    return { won: true, missing: false, lease, updatedUNIX, token: record.token };
  });
}

/**
 * Drop the lease without touching anything else: the FAILURE path of a winner
 * (the success path removes it in the same write that stores the token, so the
 * record is never one write away from consistent). Only THIS note is cleared: a
 * record deleted or replaced meanwhile stays as it is.
 *
 * @param {object} options - `admin`, the `uid`, the `provider` key and the account's `id`
 * @param {object} options.lease - The note to clear, as acquireRefreshLease() answered it
 * @returns {Promise<boolean>} True when it cleared
 */
async function clearRefreshLease({ admin, uid, provider, id, lease }) {
  return writeHeldConnection({
    admin,
    uid,
    provider,
    id,
    holds: holdsLease(lease),
    record: { refreshing: FieldValue.delete() },
  });
}

/**
 * Wait for the caller that WON the lease to finish: the refresh token is one-time, and
 * the winner is already spending it. `abandoned` means the winner's call failed, so the
 * stored token is the PRE-refresh one: a conflict to report, never a token to return.
 *
 * @param {object} options - `admin`, the `uid`, the `provider` key and the account's `id`
 * @param {number} options.since - The `updated.timestampUNIX` seen at entry
 * @returns {Promise<{outcome: 'refreshed'|'abandoned'|'timeout', token: object|null}>}
 *   The outcome, and the stored token on `refreshed` alone
 */
async function awaitRefreshedToken({ admin, uid, provider, id, since }) {
  const docRef = admin.firestore().doc(`users/${uid}`);
  const startTime = Date.now();

  while (true) {
    await new Promise((resolve) => setTimeout(resolve, LEASE_POLL_MS));

    const record = connectionRecord(await docRef.get(), provider, id);

    // The winner writes the token, the stamp and the note's removal in ONE
    // write, so a moved stamp is checked first: it is the only success
    if ((record.updated?.timestampUNIX || 0) > since) {
      return { outcome: 'refreshed', token: record.token || null };
    }

    if (!record.refreshing) {
      return { outcome: 'abandoned', token: null };
    }

    if (Date.now() - startTime >= LEASE_WAIT_MS) {
      return { outcome: 'timeout', token: null };
    }
  }
}

module.exports = {
  INSTANCE_ID,
  LEASE_TTL_SECONDS,
  LEASE_POLL_MS,
  LEASE_WAIT_MS,
  leaseIsFresh,
  holdsLease,
  writeHeldConnection,
  acquireRefreshLease,
  clearRefreshLease,
  awaitRefreshedToken,
};
