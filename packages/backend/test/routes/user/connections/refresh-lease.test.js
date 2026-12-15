/**
 * Test: routes/user/connections: the refresh lease, taken in a Firestore
 * transaction, so two instances never spend one one-time refresh token twice.
 * Pinned: an absent or 30s-stale lease is WON, a fresh one LOST with nothing
 * written; a winner (failing or not) removes the lease in its own write; a loser
 * never touches the provider, answering the stored token or a 409 naming the
 * stalled refresh; both answer `{ success: true, token }`.
 *
 * The lease is taken on the emulator, in a lane of the case's own
 * (_connections-lane.js). A case only picks the instant another instance's
 * write lands under a waiting loser (_firestore-faults.js).
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const {
  acquireRefreshLease,
  clearRefreshLease,
  INSTANCE_ID,
  LEASE_TTL_SECONDS,
} = require('../../../../dist/omega/routes/user/connections/_lease.js');
const { REFRESH_TIMEOUT_MS } = require('../../../../dist/omega/routes/user/connections/_grant.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { connectionsLane, laneRequest } = require('../../../lib/_connections-lane.js');
const { aroundReads, meetAtReads } = require('../../../lib/_firestore-faults.js');

const PROVIDER_ID = 'lease-fixture-783';
const PROVIDER_ENV_KEY = 'LEASE_FIXTURE_783';
const USER_UID = 'user-783';

// The one linked account: the record is keyed by the identity the fixture answers
const IDENTITY_ID = 'fixture-user';

// The credentials the lane resolves for the fixture provider.
applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-783',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-783',
});

// The provider module is loaded from a FILE by the lane's own resolver, so what
// its refresh was called with lives where both the file and the case can see it:
// the one thing "spent twice" means is `calls` reaching 2, and the one thing
// "spent the SUPERSEDED token" means is `tokens` naming the pre-lease one.
const CALL_STATE = '__omegaLeaseRefresh783';

/** A provider whose refresh takes `delayMs`, records its calls, and never leaves the process. */
function providerSource({ delayMs = 0, fail = false } = {}) {
  return [
    'export default {',
    `  provider: '${PROVIDER_ID}',`,
    "  name: 'Lease Fixture',",
    "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
    '  async refresh(context) {',
    `    const state = global['${CALL_STATE}'] = global['${CALL_STATE}'] || { calls: 0, tokens: [] };`,
    '    state.calls += 1;',
    '    state.tokens.push(context.token && context.token.refresh_token);',
    `    await new Promise((resolve) => setTimeout(resolve, ${delayMs}));`,
    ...(fail ? ["    throw new Error('the provider said no');"] : []),
    "    return { access_token: 'refreshed-783', refresh_token: 'rotated-783', token_type: 'Bearer', expires_in: 3600, scope: 'identify' };",
    '  },',
    "  async identity() { return { id: 'fixture-user' }; },",
    '};',
  ].join('\n');
}

function refreshCalls() {
  return (global[CALL_STATE] || {}).calls || 0;
}

function refreshTokensSpent() {
  return (global[CALL_STATE] || {}).tokens || [];
}

function resetRefreshCalls() {
  global[CALL_STATE] = { calls: 0, tokens: [] };
}

/** The stored connection record a refresh acts on, plus whatever a case adds to it. */
function storedRecord(extra) {
  return {
    id: USER_UID,
    connections: {
      [PROVIDER_ID]: {
        [IDENTITY_ID]: {
          type: 'oauth2',
          token: { access_token: 'access-old', refresh_token: 'refresh-783' },
          identity: { id: IDENTITY_ID },
          ...extra,
        },
      },
    },
  };
}

/** A lease note as another instance would have left it, `ageSeconds` ago. */
function heldLease(ageSeconds, instance) {
  const timestampUNIX = Math.floor(Date.now() / 1000) - ageSeconds;

  return {
    instance: instance || 'other-instance-783',
    timestamp: new Date(timestampUNIX * 1000).toISOString(),
    timestampUNIX,
  };
}

// The document every case is about
const USER_PATH = `users/${USER_UID}`;

/** What the lease helpers take, over one stored record. */
function leaseOn(own) {
  return { admin: own.admin, uid: USER_UID, provider: PROVIDER_ID, id: IDENTITY_ID };
}

/** The lane, wired to the fixture provider, over the caller's stored `user` when there is one. */
function lane({ user, provider = providerSource() } = {}) {
  return connectionsLane({ providers: { [PROVIDER_ID]: provider }, docs: user ? { [USER_PATH]: user } : {} });
}

/** Land another instance's write to the record the instant before its second read: the loser's first poll. */
function writeUnderTheLoser(admin, record) {
  let reads = 0;

  aroundReads(admin, {
    before: async () => {
      reads += 1;
      if (reads === 2) {
        await admin.firestore().doc(USER_PATH).set({ connections: { [PROVIDER_ID]: { [IDENTITY_ID]: record } } }, { merge: true });
      }
    },
  });
}

/** The caller's own record IS what the self path reads (it only goes to Firestore for another uid). */
function userWithConnection(extra) {
  return {
    authenticated: true,
    auth: { uid: USER_UID },
    roles: { admin: false },
    connections: storedRecord(extra).connections,
  };
}

/** The connection record as it stands in Firestore. */
async function recordIn(own) {
  return (await own.read(USER_PATH))?.connections?.[PROVIDER_ID]?.[IDENTITY_ID] || {};
}

/**
 * Every write op the case's Firestore takes, by its document's path, in order: a plain
 * write and a transaction's both put theirs through WriteBatch, so this sees every form.
 */
function writesOf(t, admin) {
  const { prototype } = admin.firestore.WriteBatch;
  const paths = [];

  for (const kind of ['create', 'set', 'update', 'delete']) {
    const real = prototype[kind];

    t.mock.method(prototype, kind, function (ref, ...rest) {
      paths.push(ref.path);
      return real.call(this, ref, ...rest);
    });
  }

  return paths;
}

describe('Connections refresh: the cross-instance lease', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  // The lease has to outlive the call it protects: a refresh POST allowed
  // longer than the lease would let a second caller reclaim it and spend the
  // same one-time refresh token, the exact race the lease exists to stop.
  test('the-lease-outlives-the-refresh-call-it-protects', async () => {
    assert.strictEqual(LEASE_TTL_SECONDS * 1000 > REFRESH_TIMEOUT_MS, true, `the ${LEASE_TTL_SECONDS}s lease must outlast the ${REFRESH_TIMEOUT_MS}ms refresh timeout`);
    assert.strictEqual(REFRESH_TIMEOUT_MS, 20000, 'the refresh step is the shorter call (the exchange keeps its 60s: it holds no lease)');

    // The relationship is enforced at LOAD, not just here: the module refuses
    // to boot rather than run with a lease that can expire under a refresh
    const source = jetpack.read(path.join(__dirname, '../../../../dist/omega/routes/user/connections/_lease.js'));

    assert.match(source, /LEASE_TTL_SECONDS \* 1000 <= REFRESH_TIMEOUT_MS/, 'the guard reads the one home of the timeout, so the two cannot drift');
    assert.match(source, /throw new Error/, 'and it throws: a programmer error, not a warning');
  });

  test('a-record-with-no-lease-is-won-and-the-note-is-written', async () => {
    const own = await lane({ user: storedRecord({ updated: { timestamp: 'then', timestampUNIX: 1700000000 } }) });
    const lease = await acquireRefreshLease(leaseOn(own));

    assert.strictEqual(lease.won, true, 'nobody holds the record, so this caller refreshes');
    assert.strictEqual(lease.updatedUNIX, 1700000000, 'and it carries the updated stamp seen at entry, for a loser to watch');
    assert.strictEqual(lease.token.refresh_token, 'refresh-783', 'plus the stored token AS THE TRANSACTION SAW IT: the one the winner spends');

    assert.deepStrictEqual(await own.changed(), [USER_PATH], 'the one document written is the user\'s');

    const note = (await recordIn(own)).refreshing;

    assert.ok(note, 'the note is on the record');
    assert.strictEqual(note.instance, INSTANCE_ID, 'naming this process');
    assert.strictEqual(note.instance, lease.lease.instance, 'the same id the caller was handed');
    assert.strictEqual(typeof note.timestampUNIX, 'number', 'with the seconds stamp the expiry is measured on');
    assert.strictEqual(Math.floor(new Date(note.timestamp).getTime() / 1000), note.timestampUNIX, 'and the ISO twin every stamp in this codebase carries, of the same instant');
    assert.strictEqual((await recordIn(own)).token.access_token, 'access-old', 'and nothing else on the record moved');
  });

  test('two-instances-reading-the-same-absent-lease-never-both-win-it', async () => {
    const own = await lane({ user: storedRecord() });

    meetAtReads(own.admin, 2, [USER_PATH]);

    const leases = await Promise.all([acquireRefreshLease(leaseOn(own)), acquireRefreshLease(leaseOn(own))]);

    assert.deepStrictEqual(leases.map((lease) => lease.won).sort(), [false, true], 'the read and the note are one transaction, so the second to commit reads the first one\'s note');
  });

  test('a-lease-older-than-the-expiry-is-taken-over', async () => {
    const stale = heldLease(LEASE_TTL_SECONDS + 5);
    const own = await lane({ user: storedRecord({ refreshing: stale }) });
    const lease = await acquireRefreshLease(leaseOn(own));
    const { refreshing } = await recordIn(own);

    assert.strictEqual(lease.won, true, `a lease older than ${LEASE_TTL_SECONDS}s is stale: the instance holding it died, and the record cannot stay locked forever`);
    assert.strictEqual(refreshing.instance, INSTANCE_ID, 'and the note is now this process\'s');
    assert.notStrictEqual(refreshing.timestampUNIX, stale.timestampUNIX, 'stamped now, so the next caller measures against THIS refresh');
  });

  test('a-fresh-lease-is-lost-and-nothing-is-written', async () => {
    const held = heldLease(5);
    const own = await lane({ user: storedRecord({ refreshing: held, updated: { timestamp: 'then', timestampUNIX: 1700000000 } }) });
    const lease = await acquireRefreshLease(leaseOn(own));

    assert.strictEqual(lease.won, false, 'another instance is spending the refresh token right now');
    assert.strictEqual(lease.lease.instance, held.instance, 'and the loser is told which one');
    assert.strictEqual(lease.updatedUNIX, 1700000000, 'plus the stamp to watch for movement past');
    assert.deepStrictEqual(await own.changed(), [], "a loser writes nothing: not even its own note, so the holder's is untouched");
  });

  test('clearing-the-lease-removes-the-note-and-nothing-else', async () => {
    const lease = heldLease(1, INSTANCE_ID);
    const own = await lane({ user: storedRecord({ refreshing: lease }) });

    await clearRefreshLease({ ...leaseOn(own), lease });

    // With the note gone the next caller wins immediately, over the token it was taken on
    assert.deepStrictEqual(await own.read(USER_PATH), storedRecord(), 'the note is gone, and nothing else is');
  });

  test('the-winner-stores-the-token-clears-the-lease-and-answers-it', async (t) => {
    resetRefreshCalls();

    const own = await lane({ user: storedRecord() });
    const { ctx } = own;
    const writes = writesOf(t, own.admin);

    await postRoute({
      ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    assert.strictEqual(response.options.code, undefined, `the refresh succeeded: ${JSON.stringify(response.message)}`);
    assert.strictEqual(response.message.success, true, 'reporting success');
    assert.strictEqual(response.message.token.access_token, 'refreshed-783', 'and the answer CARRIES the token, so a trusted service refreshes and reads in one call');
    assert.strictEqual(response.message.token.refresh_token, 'rotated-783', 'the rotated refresh token included');
    assert.strictEqual(refreshCalls(), 1, 'the provider ran once');

    const record = await recordIn(own);

    assert.strictEqual(record.token.access_token, 'refreshed-783', 'the stored token is the new one');
    assert.strictEqual(record.updated.timestampUNIX, ctx.meta.startTime.timestampUNIX, 'stamped with the request');
    assert.strictEqual('refreshing' in record, false, 'and the lease is gone');
    assert.deepStrictEqual(writes, [USER_PATH, USER_PATH], 'the lease note, then ONE write, so the token and the release land together: the record is never one write away from consistent');
  });

  // The pre-lease read can be one rotation old: it happens before the
  // transaction, and another instance may have finished a refresh in
  // between. A SUPERSEDED refresh token must never be spent, so the winner uses
  // what the transaction saw.
  test('the-winner-spends-the-token-the-transaction-saw', async () => {
    resetRefreshCalls();

    // Firestore holds a rotated token; the caller's own (pre-lease) record
    // still carries the superseded one
    const rotated = storedRecord();

    rotated.connections[PROVIDER_ID][IDENTITY_ID].token = { access_token: 'access-newer', refresh_token: 'rotated-elsewhere-783' };

    const own = await lane({ user: rotated });

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    assert.strictEqual(own.answered().options.code, undefined, 'the refresh succeeded');
    assert.deepStrictEqual(refreshTokensSpent(), ['rotated-elsewhere-783'], "the provider was handed the record's CURRENT refresh token, never the pre-lease one");
    assert.strictEqual((await recordIn(own)).token.access_token, 'refreshed-783', 'and the new token landed');
  });

  // The record was disconnected between the pre-lease read and the
  // transaction. There is nothing to spend, and the pre-lease token is not a
  // fallback: refreshing a connection the user just removed is worse than a
  // 400.
  test('a-record-that-vanished-under-the-lease-is-the-same-400', async () => {
    resetRefreshCalls();

    const own = await lane();

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    assert.strictEqual(response.options.code, 400, `the same 400 the pre-lease check answers: ${response.message}`);
    assert.strictEqual(response.message, 'No refresh token found', 'with the same message');
    assert.strictEqual(refreshCalls(), 0, 'the provider was never called');
    assert.deepStrictEqual(await own.changed(), [], 'and no lease was planted on a record that is gone');
  });

  test('a-winner-whose-provider-fails-still-clears-the-lease', async (t) => {
    resetRefreshCalls();

    const own = await lane({ user: storedRecord(), provider: providerSource({ fail: true }) });
    const writes = writesOf(t, own.admin);

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    assert.strictEqual(response.options.code, 500, `the provider failure is still reported: ${response.message}`);
    assert.match(response.message, /Token refresh failed/, 'with its own message');
    assert.deepStrictEqual(writes, [USER_PATH, USER_PATH], 'the lease WAS taken, then cleared');
    assert.strictEqual(refreshCalls(), 1, 'and this caller ran the provider');
    assert.deepStrictEqual(await own.read(USER_PATH), storedRecord(), 'the lease is gone, so a crash never wedges the record for the whole expiry, and the stored token is untouched: there was no new one');
  });

  test('a-loser-answers-the-stored-token-once-the-record-moves', async () => {
    resetRefreshCalls();

    const held = heldLease(1);
    const since = Math.floor(Date.now() / 1000) - 60;

    // The winner is another INSTANCE: it holds the lease, and its write
    // lands under this caller while it waits (it moves the stamp, and the
    // note stays: a loser settles on either).
    const own = await lane({ user: storedRecord({ refreshing: held, updated: { timestamp: 'then', timestampUNIX: since } }) });
    const won = { token: { access_token: 'refreshed-elsewhere-783', refresh_token: 'rotated-783' }, updated: { timestamp: 'now', timestampUNIX: since + 30 } };

    writeUnderTheLoser(own.admin, won);

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    assert.strictEqual(response.options.code, undefined, `the loser answers success, not an error: ${JSON.stringify(response.message)}`);
    assert.strictEqual(response.message.token.access_token, 'refreshed-elsewhere-783', "and the token is the WINNER's, read back from the record");
    assert.strictEqual(refreshCalls(), 0, 'the loser never touched the provider: the refresh token is one-time and the winner is spending it');
    assert.deepStrictEqual(await own.read(USER_PATH), storedRecord({ refreshing: held, ...won }), "and it wrote nothing at all: the record is as the winner left it");
  });

  // The winner's own provider call failed, so it cleared the note without
  // writing a token. The record still holds the PRE-refresh token: which the
  // provider may already have invalidated: so answering it as a success
  // would hand back a dead credential.
  test('a-loser-answers-409-when-the-winners-refresh-never-completed', async () => {
    resetRefreshCalls();

    const since = Math.floor(Date.now() / 1000) - 60;

    const updated = { timestamp: 'then', timestampUNIX: since };
    const own = await lane({ user: storedRecord({ refreshing: heldLease(1), updated }) });

    // The winner's failure path: the note goes, the stamp does not move
    writeUnderTheLoser(own.admin, { refreshing: own.admin.firestore.FieldValue.delete() });

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    assert.strictEqual(response.options.code, 409, `an abandoned refresh is a conflict, not a token: ${response.message}`);
    assert.strictEqual(response.message, `The refresh of ${PROVIDER_ID} started by another instance did not complete. Try again.`, 'and the message says the refresh never completed, not that it stalled');
    assert.strictEqual(refreshCalls(), 0, 'this caller still never touched the provider');
    assert.deepStrictEqual(await own.read(USER_PATH), storedRecord({ updated }), 'and wrote nothing: a retry wins the lease outright');
  });

  test('a-winner-and-a-loser-at-once-spend-the-refresh-token-once', async (t) => {
    resetRefreshCalls();

    // ONE Firestore, two callers: the shape two Cloud Functions instances have
    const own = await lane({ user: storedRecord(), provider: providerSource({ delayMs: 300 }) });
    const callers = [own, laneRequest(own.omega)];
    const writes = writesOf(t, own.admin);

    const call = (caller) => postRoute({
      ctx: caller.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const first = call(callers[0]);

    // The second caller arrives while the first is at the provider
    await t.waitFor(() => assert.strictEqual(refreshCalls(), 1, 'the first caller is at the provider'), { timeout: SPAWN_TIMEOUT });

    const second = call(callers[1]);

    await Promise.all([first, second]);

    assert.strictEqual(refreshCalls(), 1, 'the provider was called ONCE across the pair: the whole point: a rotating refresh token spent twice leaves a dead token stored');

    const answers = callers.map((caller) => caller.answered());

    for (const answer of answers) {
      assert.strictEqual(answer.options.code, undefined, `both callers get a token, not an error: ${JSON.stringify(answer.message)}`);
      assert.strictEqual(answer.message.success, true, 'both report success');
      assert.strictEqual(answer.message.token.access_token, 'refreshed-783', 'and both answer the same stored token');
    }

    assert.strictEqual('refreshing' in await recordIn(own), false, 'the lease is gone when the pair is done');
    assert.deepStrictEqual(writes, [USER_PATH, USER_PATH], "only the winner wrote: its lease note, then its token: the loser never wrote a note of its own");
  });

  // The one case that costs its own SLA: the loser polls the real 500ms for
  // the real 10 seconds, because the 409 IS that window expiring.
  test('a-loser-times-out-with-a-409-naming-the-stalled-refresh', async () => {
    resetRefreshCalls();

    const held = heldLease(1);

    const own = await lane({ user: storedRecord({ refreshing: held, updated: { timestamp: 'then', timestampUNIX: 1700000000 } }) });
    let reads = 0;

    aroundReads(own.admin, { before: async () => { reads += 1; } });

    await postRoute({
      ctx: own.ctx,
      user: userWithConnection(),
      data: { provider: PROVIDER_ID, action: 'refresh' },
    });

    const response = own.answered();

    // The lease's own read, then the wait's
    assert.ok(reads > 2, `the loser re-read the record rather than deciding once: ${reads} reads`);
    assert.strictEqual(response.options.code, 409, `a refresh that never settles is a conflict, not a success: ${response.message}`);
    assert.match(response.message, new RegExp(held.instance), `and the message names the stalled refresh: ${response.message}`);
    assert.match(response.message, new RegExp(PROVIDER_ID), 'and the provider it is stuck on');
    assert.strictEqual(refreshCalls(), 0, 'the provider was never called');
    assert.deepStrictEqual(await own.changed(), [], 'and nothing was written: no token, no lease, no stamp');
  });
});
