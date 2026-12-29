/**
 * The users migration on real Firestore and Auth emulators: each case stores one
 * user document as an older release wrote it and reads what the server holds
 * after. Connections are users-connections.test.js's, the subscription is
 * users-subscription.test.js's. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { stamp } = require('@omega.js/account/stamp');

const { DEFAULT_USER } = require('../../../src/services/migrations/lib/user-schema.js');
const { assertRefusedAlone } = require('../../lib/changes.js');
const { startProjects, DENIED, UNAVAILABLE } = require('../../lib/emulator-projects.js');
const {
  CREATION_TIME, emailOf, stageBrand, brandConfig, runService, projectWith, repeatedIds, linesByRecord,
  convergedUser,legacyAttribution, foldedTouch, foldedAttribution,
} = require('../../lib/migrations-fixtures.js');
const { OLD_BRAND } = require('../../lib/old-records.js');

const USER = 'users/uid-1';

/** The config of a brand that sells the plans these cases store. */
const sellingConfig = () => brandConfig(OLD_BRAND);

/** A user as an older release stored the plan: its id and name straight under `subscription`. */
function flatPlanUser() {
  const data = convergedUser();
  delete data.subscription.product;
  Object.assign(data.subscription, { id: 'premium', name: 'Premium' });
  return data;
}

describe('migrations-users', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('users'); });
  after(() => google?.stop());

  /** Migrate the one user document `data`, whose account exists: the run, its project, the document left. */
  async function migrate(data, options = { execute: true }) {
    const project = await projectWith(google, { [USER]: data }, ['uid-1']);
    const result = await runService(sellingConfig(), { project, options: { migration: 'users', ...options } });
    return { result, project, left: await project.read(USER) };
  }

  test('users: orphaned doc (no auth record) is deleted with a snapshot', async () => {
    const root = stageBrand();
    const project = await projectWith(google, { 'users/uid-ghost': { auth: { uid: 'uid-ghost' } } });

    const result = await runService(brandConfig(), { root, project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(await project.read('users/uid-ghost'), null);
    assert.deepStrictEqual(project.writes(), ['users/uid-ghost'], 'the delete, and no write beside it');
    assert.strictEqual(result.output.users.docsDeleted, 1);

    const snapshot = jetpack.find(join(root, '.omega', 'migrations', 'users'), { matching: 'uid-ghost.json' })[0];
    assert.deepStrictEqual(jetpack.read(snapshot, 'json'), {
      before: { auth: { uid: 'uid-ghost' } },
      after: null,
      deleted: true,
    });
  });

  test('users: only an answer that no such account exists deletes a document, never a sign-in service that does not answer', async (t) => {
    // The migration asks again four times, whole seconds apart: those waits alone end at once
    const { setTimeout: wait } = globalThis;
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...rest) => wait(callback, delay % 1000 === 0 ? 0 : delay, ...rest));
    const project = await projectWith(google, { [USER]: { auth: { uid: 'uid-1' } }, 'users/uid-ghost': { auth: { uid: 'uid-ghost' } } });
    project.refuse = ({ call, body }) => call === 'accounts:lookup' && body.localId?.includes('uid-1') && UNAVAILABLE;

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.notStrictEqual(await project.read(USER), null);
    assert.deepStrictEqual(project.calls.filter(({ call }) => call === 'DELETE').map(({ path }) => path), ['users/uid-ghost']);
    assert.strictEqual(result.status, 'warned', 'a document that could not be judged is no refused write');
  });

  test('users: the file with a document as it was is saved before the document is written or deleted', async () => {
    const root = stageBrand();
    const docs = { [USER]: { ...convergedUser(), plan: { id: 'legacy' } }, 'users/uid-ghost': { auth: { uid: 'uid-ghost' } } };
    const project = await projectWith(google, docs, ['uid-1']);
    // What the file holds as each write leaves, before Firestore has it
    const saved = {};
    project.refuse = ({ write, path }) => {
      if (!write) return null;
      const [file] = jetpack.find(root, { matching: `${path.split('/').at(-1)}.json` });
      saved[path] = file && jetpack.read(file, 'json').before;
      return null;
    };

    await runService(brandConfig(), { root, project, options: { migration: 'users', execute: true } });

    assert.deepStrictEqual(saved, docs);
  });

  // ─── A document that moves while the migration runs ──────────────────────────
  test('users: a payment that lands between the read and the write is kept, its person is on the --ids line, and the next run migrates the document with it', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const payment = { provider: 'stripe', resourceId: 'sub_paid', unitAmount: 1000, currency: 'USD' };
    const paid = flatPlanUser();
    Object.assign(paid.subscription.payment, payment);
    const project = await projectWith(google, { [USER]: flatPlanUser() }, ['uid-1']);
    project.refuse = async ({ write, path }) => { if (write && path === USER) await project.seed(USER, paid); };

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.deepStrictEqual(await project.read(USER), paid);
    assertRefusedAlone(result, 'users', /changed since/);
    assert.match(result.failed[0].reason, /uid-1/);
    assert.strictEqual(repeatedIds(lines), 'uid-1');

    project.refuse = () => null;
    const next = await runService(sellingConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(next.status, 'success');
    const wanted = convergedUser();
    wanted.subscription.product = { id: 'premium', name: 'Premium' };
    Object.assign(wanted.subscription.payment, payment);
    assert.deepStrictEqual(await project.read(USER), wanted);
  });

  const ORPHAN = { auth: { uid: 'uid-1' } };
  const RETURNED = { auth: { uid: 'uid-1' }, roles: { admin: false } };
  for (const [what, stored, uids, meanwhile, left] of [
    ['goes before its write is not brought back', flatPlanUser(), ['uid-1'], (project) => project.remove(USER), null],
    ['changes before its delete stays', ORPHAN, [], (project) => project.seed(USER, RETURNED), RETURNED],
  ]) {
    test(`users: a document that ${what}, and is on the --ids line`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWith(google, { [USER]: stored }, uids);
      project.refuse = async ({ write, path }) => { if (write && path === USER) await meanwhile(project); };

      const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

      assert.deepStrictEqual(await project.read(USER), left);
      assertRefusedAlone(result, 'users', /uid-1/);
      assert.strictEqual(repeatedIds(lines), 'uid-1');
    });
  }

  test('users: a document whose write was refused is told and counted as refused alone, never as valid too', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const project = await projectWith(google, { [USER]: flatPlanUser() }, ['uid-1']);
    project.refuse = ({ write }) => write && DENIED;

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assertRefusedAlone(result, 'users', /uid-1/);
    const { totalDocs, validDocs, invalidDocs } = result.output.users;
    assert.deepStrictEqual({ totalDocs, validDocs, invalidDocs }, { totalDocs: 1, validDocs: 0, invalidDocs: 0 });
    // A total of none may name the word; the one document may not
    const told = lines.map(stripVTControlCharacters).filter((line) => /\bvalid\b/i.test(line) && !/\b0\b/.test(line));
    assert.deepStrictEqual(told, []);
  });

  test('users: converged doc is a zero-mutation no-op that validates', async () => {
    const { result, project } = await migrate(convergedUser());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(project.calls.filter(({ call }) => call === 'accounts:lookup').length, 1, 'one account lookup per user');
    const { totalDocs, validDocs, invalidDocs, docsFixed } = result.output.users;
    assert.deepStrictEqual({ totalDocs, validDocs, invalidDocs, docsFixed }, { totalDocs: 1, validDocs: 1, invalidDocs: 0, docsFixed: 0 });
  });

  test('users: a doc created at its account\'s whole second, rounded down, is left as it is', async () => {
    const data = convergedUser();
    const created = { timestamp: '2024-03-01T00:00:20.000Z', timestampUNIX: 1709251220 };
    data.metadata.created = created;
    Object.assign(data.consent.legal.grantedAt, created);
    Object.assign(data.consent.marketing.grantedAt, created);

    const project = await projectWith(google, { [USER]: data });
    await project.addUser({ uid: 'uid-1', email: emailOf('uid-1'), password: 'fixture-password', createdAt: '2024-03-01T00:00:20.900Z' });

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
  });

  test('users: a record that says its person has not agreed to the terms still says so, and nobody finishes its sign-up for them', async () => {
    const data = convergedUser();
    const none = { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null };
    data.consent = { legal: { status: 'revoked', grantedAt: none }, marketing: { status: 'revoked', grantedAt: none, revokedAt: none } };
    data.flags.signupProcessed = false;

    const { result, left } = await migrate(data);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([left.consent, left.flags.signupProcessed], [data.consent, false]);
  });

  // ─── A sign-up nobody finished ───────────────────────────────────────────────
  // The backend welcomes an unfinished account at its next visit, and counts it as a new one
  const AN_HOUR_AGO = new Date(Date.now() - (60 * 60 * 1000)).toISOString();

  /** A project of one agreed and unfinished user, made at `createdAt`; a `silent` one's record says nothing about the terms. */
  async function unfinishedUser(createdAt, { silent = false } = {}) {
    const user = convergedUser();
    const created = stamp(createdAt);
    user.flags.signupProcessed = false;
    user.metadata = { created, updated: created };
    Object.assign(user.consent.legal.grantedAt, created);
    Object.assign(user.consent.marketing.grantedAt, created);
    if (silent) delete user.consent;
    const project = await projectWith(google, { [USER]: user });
    await project.addUser({ uid: 'uid-1', email: emailOf('uid-1'), password: 'fixture-password', createdAt });

    return { project, user };
  }

  const runUsers = (project) => runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

  test('users: an old account that has agreed is finished in one write, and a second run writes nothing', async () => {
    const { project, user } = await unfinishedUser(CREATION_TIME);

    await runUsers(project);
    await runUsers(project);

    assert.deepStrictEqual(await project.read(USER), { ...user, flags: { ...user.flags, signupProcessed: true } });
    assert.deepStrictEqual(project.writes(), [USER]);
  });

  test('users: an account of the last day that has agreed is left as it is, for its own visit to finish', async () => {
    const { project, user } = await unfinishedUser(AN_HOUR_AGO);

    await runUsers(project);

    assert.deepStrictEqual(await project.read(USER), user);
    assert.deepStrictEqual(project.writes(), []);
  });

  test('users: a record that says nothing about the terms gets the agreement of an old account, and none for an account of the last day', async () => {
    const answersAfter = async (createdAt) => {
      const { project } = await unfinishedUser(createdAt, { silent: true });
      await runUsers(project);
      const { consent, flags } = await project.read(USER);

      return { agreed: consent.legal.status === 'granted', finished: flags.signupProcessed };
    };

    assert.deepStrictEqual(await answersAfter(CREATION_TIME), { agreed: true, finished: true });
    assert.deepStrictEqual(await answersAfter(AN_HOUR_AGO), { agreed: false, finished: false }, 'its person is asked');
  });

  test('users: an agreement made on the terms page keeps its date, and one made at the sign-up gets its account\'s', async () => {
    const later = stamp('2025-06-01T00:00:00.000Z');
    const agreedFrom = async (source) => {
      const data = convergedUser();
      Object.assign(data.consent.legal.grantedAt, later, { source });

      return (await migrate(data)).left.consent.legal.grantedAt;
    };

    const { text, ip, ...atTerms } = await agreedFrom('agree');
    assert.deepStrictEqual({ atTerms, text, ip }, { atTerms: { ...later, source: 'agree' }, text: 'I agree to the terms.', ip: null });
    assert.strictEqual((await agreedFrom('signup')).timestampUNIX, stamp(CREATION_TIME).timestampUNIX);
  });

  test('users: flat subscription.id/name become subscription.product in one write', async () => {
    const { result, project, left } = await migrate(flatPlanUser());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    const wanted = convergedUser();
    wanted.subscription.product = { id: 'premium', name: 'Premium' };
    assert.deepStrictEqual(left, wanted);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a flat subscription.id with no name names its product from the id', async () => {
    const data = convergedUser();
    delete data.subscription.product;
    data.subscription.id = 'premium';

    const { left } = await migrate(data);

    assert.deepStrictEqual(left.subscription.product, { id: 'premium', name: 'Premium' });
  });

  test('users: sparse doc gets the full @omega.js/account backfill with auth-reconciled metadata and consent', async () => {
    const project = await projectWith(google, { [USER]: {} }, ['uid-1']);
    // Firestore's own stamp, the only update time a bare document has
    const updated = stamp(await project.updateTime(USER));

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.users.docsFixed, 1);
    assert.strictEqual(result.output.users.validDocs, 1);
    assert.deepStrictEqual(project.writes(), [USER], 'one write, its nested paths absorbed into one another');

    const left = await project.read(USER);
    assert.deepStrictEqual(Object.keys(left).sort(), Object.keys(DEFAULT_USER).sort());

    // Firebase Auth is canonical for identity and creation time
    assert.deepStrictEqual(left.auth, { uid: 'uid-1', email: emailOf('uid-1'), temporary: false, disabled: false });
    assert.deepStrictEqual(left.metadata, { created: stamp(CREATION_TIME), updated });

    // Consent backfilled as an implicit signup grant at the reconciled creation time
    assert.strictEqual(left.consent.legal.status, 'granted');
    assert.strictEqual(left.consent.legal.grantedAt.timestampUNIX, stamp(CREATION_TIME).timestampUNIX);
    assert.match(left.consent.legal.grantedAt.text, /Fixture Brand's Terms of Service/);
    assert.strictEqual(left.consent.marketing.status, 'granted');

    // Dynamic values generated per-doc
    assert.match(left.affiliate.code, /^[0-9a-zA-Z]{7}$/);
    assert.match(left.api.clientId, /^[0-9a-f-]{36}$/);
    assert.match(left.api.privateKey, /^[0-9a-f]{64}$/);

    assert.deepStrictEqual(left.subscription, DEFAULT_USER.subscription);
    assert.deepStrictEqual(left.usage, {});

    // Neither the legacy utm blob nor an empty husk comes back with the defaults
    assert.deepStrictEqual(left.attribution.first, { referrer: null, url: null, page: null, timestamp: null });
    assert.deepStrictEqual(left.attribution.last, { referrer: null, url: null, page: null, timestamp: null });
    assert.strictEqual('utm' in left.attribution, false);
  });

  test('users: usage period → monthly migration and zero-total cleanup in one write', async () => {
    const { result, project, left } = await migrate({
      ...convergedUser(),
      usage: {
        requests: { total: 5, period: 3, monthly: 1 },
        old: { total: 0, monthly: 0, daily: 0 },
      },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    assert.deepStrictEqual(left, { ...convergedUser(), usage: { requests: { total: 5, monthly: 4, daily: 0 } } });
  });

  test('users: a count that was set and never added to stays, with no total or a total of 0', async () => {
    const { left } = await migrate({ ...convergedUser(), usage: { projects: { monthly: 3 }, exports: { monthly: 0, daily: 2, total: 0 } } });

    assert.strictEqual(left.usage.projects?.monthly, 3);
    assert.strictEqual(left.usage.exports?.daily, 2);
  });

  for (const [which, overrides] of [['the extra limits of an account stay', { credits: 500 }], ['an empty list of them stays', {}]]) {
    test(`users: ${which}, and nothing is written`, async () => {
      const { result, project, left } = await migrate({ ...convergedUser(), usage: { overrides } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(left.usage, { overrides });
    });
  }

  test('users: a map stored as null is an empty one', async () => {
    const { result, left } = await migrate({ ...convergedUser(), owns: null, connections: null, trackingConsent: null });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([left.owns, left.connections, left.trackingConsent], [{}, {}, {}]);
  });

  test('users: two people whose records have no key and no code get their own each', async () => {
    const uids = ['uid-1', 'uid-2'];
    const { api, affiliate, ...bare } = convergedUser();
    const records = Object.fromEntries(uids.map((uid) => [`users/${uid}`, { ...bare, auth: { ...bare.auth, uid } }]));
    const project = await projectWith(google, records, uids);

    await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    const [one, two] = await Promise.all(uids.map((uid) => project.read(`users/${uid}`)));
    for (const made of [({ api }) => api.privateKey, ({ api }) => api.clientId, ({ affiliate }) => affiliate.code]) {
      assert.ok(made(one));
      assert.notStrictEqual(made(one), made(two));
    }
  });

  test('users: a usage key that is no plain word is migrated like any other', async () => {
    const { result, left } = await migrate({
      ...convergedUser(),
      usage: { 'api-calls': { total: 5, period: 3 }, 'old`call': { total: 0, monthly: 0, daily: 0 } },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.usage, { 'api-calls': { total: 5, monthly: 3, daily: 0 } });
  });

  test('users: affiliate.referrer resolves to the referrer\'s code via DB lookup', async () => {
    const data = convergedUser();
    data.affiliate.referrer = 'uid-referrer';
    const referrer = convergedUser('uid-referrer');
    referrer.affiliate.code = 'REF4567';
    const project = await projectWith(google, { [USER]: data, 'users/uid-referrer': referrer }, ['uid-1', 'uid-referrer']);

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    const wanted = convergedUser();
    wanted.attribution.affiliate.code = 'REF4567';
    assert.deepStrictEqual(await project.read(USER), wanted);
  });

  test('users: a referrer who is gone, or who has no code, leaves no affiliate.referrer behind', async () => {
    const referredBy = (uid, referrer) => {
      const data = convergedUser(uid);
      data.affiliate.referrer = referrer;
      return data;
    };
    const codeless = convergedUser('uid-codeless');
    codeless.affiliate.code = null;
    const project = await projectWith(google, {
      [USER]: referredBy('uid-1', 'uid-gone'), 'users/uid-2': referredBy('uid-2', 'uid-codeless'), 'users/uid-codeless': codeless,
    }, ['uid-1', 'uid-2', 'uid-codeless']);

    await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.deepStrictEqual(await project.read(USER), convergedUser('uid-1'));
    assert.deepStrictEqual(await project.read('users/uid-2'), convergedUser('uid-2'));
  });

  test('users: a referrer who cannot be read stops the migration with Google\'s reason, and affiliate.referrer stays', async () => {
    const data = convergedUser();
    data.affiliate.referrer = 'uid-referrer';
    const project = await projectWith(google, { [USER]: data, 'users/uid-referrer': convergedUser('uid-referrer') }, ['uid-1', 'uid-referrer']);
    project.refuse = ({ call, path }) => call === 'GET' && path === 'users/uid-referrer' && UNAVAILABLE;

    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'error');
    assert.match(result.failed[0].reason, /The service is currently unavailable/);
    assert.ok(!result.goOn, 'and the run stops there');
    assert.deepStrictEqual(await project.read(USER), data);
  });

  // ─── Whose record it is ──────────────────────────────────────────────────────
  test('users: a record with no owner, with null and with somebody else\'s id gets its own person\'s; an audit writes nothing, and a second run finds nothing to do', async () => {
    const { owner, ...without } = convergedUser('without');
    const people = {
      without,
      nobody: { ...convergedUser('nobody'), owner: null },
      stranger: { ...convergedUser('stranger'), owner: 'somebody-else' },
    };
    const uids = Object.keys(people);
    const project = await projectWith(google, Object.fromEntries(uids.map((uid) => [`users/${uid}`, people[uid]])), uids);
    const run = (options) => runService(brandConfig(), { project, options: { migration: 'users', ...options } });
    const readAll = () => Promise.all(uids.map((uid) => project.read(`users/${uid}`)));

    await run({});
    assert.deepStrictEqual(project.writes(), []);

    await run({ execute: true });
    assert.deepStrictEqual(await readAll(), uids.map((uid) => convergedUser(uid)));

    await run({ execute: true });
    assert.strictEqual(project.writes().length, uids.length, 'one write for each, and none by the second run');
  });

  // ─── Whether the account is turned off ───────────────────────────────────────
  test('users: an account that is off at Google and has no mark is named by the audit, which writes nothing, and marked by the run', async (t) => {
    const lines = captureConsole(t);
    const data = convergedUser();
    delete data.auth.disabled;
    const project = await projectWith(google, { [USER]: data });
    await project.addUser({ uid: 'uid-1', email: emailOf('uid-1'), password: 'fixture-password', createdAt: CREATION_TIME, disabled: true });

    await runService(brandConfig(), { project, options: { migration: 'users' } });
    assert.ok((linesByRecord(lines)['uid-1'] || []).some((line) => line.includes('auth.disabled')), lines.join('\n'));
    assert.deepStrictEqual(project.writes(), []);

    await runUsers(project);
    const wanted = convergedUser();
    wanted.auth.disabled = true;
    assert.deepStrictEqual(await project.read(USER), wanted);
  });

  test('users: a mark on an account that is on at Google becomes false, and a second run writes nothing', async () => {
    const data = convergedUser();
    data.auth.disabled = true;
    const project = await projectWith(google, { [USER]: data }, ['uid-1']);

    await runUsers(project);
    await runUsers(project);

    assert.strictEqual((await project.read(USER)).auth.disabled, false);
    assert.deepStrictEqual(project.writes(), [USER]);
  });

  // ─── Attribution ─────────────────────────────────────────────────────────────
  test('users: the legacy utm blob folds into first/last in one write', async () => {
    const { result, project, left } = await migrate({ ...convergedUser(), attribution: legacyAttribution() });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    assert.deepStrictEqual(left, { ...convergedUser(), attribution: foldedAttribution() });
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a blob with no affiliate is absorbed into one attribution set, blob and all', async () => {
    // The defaults backfill also patches `attribution` here, so the runner folds the
    // three dotted paths into that one ancestor: the utm DELETE leaves the mask and
    // the wholesale set is what has to drop the blob.
    const { result, project, left } = await migrate({ ...convergedUser(), attribution: { utm: legacyAttribution().utm } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    assert.deepStrictEqual(left.attribution, {
      affiliate: { code: null, timestamp: null, url: null, page: null },
      first: foldedTouch(),
      last: foldedTouch(),
    });
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a doc already carrying the touch shape keeps it (no re-fold, no mutation)', async () => {
    const { result, project } = await migrate({ ...convergedUser(), attribution: foldedAttribution() });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  // ─── What a person has to settle ─────────────────────────────────────────────
  test('users: a field of the brand\'s own that omega would refuse is named with its person, and stays as it is', async (t) => {
    const lines = captureConsole(t);
    const own = { profile: { bio: 'hi' }, email: 'mine', active: 'yes', agreed: 3 };

    const { result, project, left } = await migrate({ ...convergedUser(), ...own });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(repeatedIds(lines), 'uid-1');
    const told = lines.map(stripVTControlCharacters);
    for (const field of Object.keys(own)) {
      assert.ok(told.some((line) => line.includes(`${field}: A User has a property of this name, so omega refuses the whole account. Rename your own field, in your code and in the records`)), `${field}\n${told.join('\n')}`);
    }
    assert.deepStrictEqual(project.writes(), []);
    assert.deepStrictEqual(left, { ...convergedUser(), ...own });
  });

  test('users: a paid plan the config does not sell is named, and one that was paid for and names no payment service, but never one given by hand, nor an unsold one that is over', async (t) => {
    const lines = captureConsole(t);
    const paidUser = (uid, id, payment = {}) => {
      const data = convergedUser(uid);
      data.subscription.product = { id, name: id };
      Object.assign(data.subscription.payment, payment);
      return data;
    };
    const people = {
      unsold: paidUser('unsold', 'gone-plan'),
      'with-order': paidUser('with-order', 'premium', { orderId: 'order-1' }),
      'with-resource': paidUser('with-resource', 'premium', { resourceId: 'sub_one' }),
      given: paidUser('given', 'premium'),
      over: paidUser('over', 'old-gold', { provider: 'stripe', orderId: 'order-2' }),
    };
    people.over.subscription.status = 'cancelled';
    const project = await projectWith(google, Object.fromEntries(Object.entries(people).map(([uid, data]) => [`users/${uid}`, data])), Object.keys(people));

    const result = await runService(sellingConfig(), { project, options: { migration: 'users', execute: true } });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual([...result.output.users.invalidDocIds].sort(), ['unsold', 'with-order', 'with-resource']);
    const times = (words) => lines.map(stripVTControlCharacters).filter((line) => line.includes(words)).length;
    assert.strictEqual(times('subscription.product.id: The config sells no product "gone-plan", so this person gets the limits of basic'), 1);
    assert.strictEqual(times('subscription.payment.provider: A paid plan names no payment service, so nobody can cancel, change or refund it'), 2);
  });

  // ─── The audit ───────────────────────────────────────────────────────────────
  test('users: the default pass plans the backfill and the orphan delete without mutating', async () => {
    const project = await projectWith(google, { [USER]: {}, 'users/uid-ghost': {} }, ['uid-1']);

    const result = await runService(brandConfig(), { project, options: { migration: 'users' } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.deepStrictEqual([await project.read(USER), await project.read('users/uid-ghost')], [{}, {}]);
    assert.strictEqual(result.output.users.docsFixed, 1);
    assert.strictEqual(result.output.users.docsDeleted, 1);
  });
});
