/**
 * The users migration on real Firestore and Auth emulators: each case stores one
 * user document as an older release wrote it and reads what the server holds
 * after. Connections are users-connections.test.js's. The suite fails without
 * the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { stamp } = require('@omega.js/account/stamp');

const { DEFAULT_USER } = require('../../../src/services/migrations/lib/user-schema.js');
const { startProjects } = require('../../lib/emulator-projects.js');
const {
  CREATION_TIME, emailOf, stageBrand, brandConfig, runService, projectWith,
  convergedUser, legacyAttribution, foldedTouch, foldedAttribution,
} = require('../../lib/migrations-fixtures.js');

const USER = 'users/uid-1';

describe('migrations-users', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('users'); });
  after(() => google?.stop());

  /** Migrate the one user document `data`, whose account exists: the run, its project, the document left. */
  async function migrate(data, options = { execute: true }) {
    const project = await projectWith(google, { [USER]: data }, ['uid-1']);
    const result = await runService(brandConfig(), { project, options: { migration: 'users', ...options } });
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

  test('users: converged doc is a zero-mutation no-op that validates', async () => {
    const { result, project } = await migrate(convergedUser());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(project.calls.filter(({ call }) => call === 'accounts:lookup').length, 1, 'one account lookup per user');
    assert.deepStrictEqual(result.output.users, {
      totalDocs: 1,
      validDocs: 1,
      invalidDocs: 0,
      docsFixed: 0,
      docsDeleted: undefined,
      errors: undefined,
      errorDocIds: undefined,
      invalidDocIds: undefined,
    });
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

  test('users: legacy plan field is deleted in one write (subscription wins)', async () => {
    const { result, project, left } = await migrate({ ...convergedUser(), plan: { id: 'legacy' } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    assert.deepStrictEqual(left, convergedUser());
  });

  test('users: flat subscription.id/name become subscription.product in one write', async () => {
    const data = convergedUser();
    delete data.subscription.product;
    data.subscription.id = 'premium';
    data.subscription.name = 'Premium';

    const { result, project, left } = await migrate(data);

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
    assert.deepStrictEqual(left.auth, { uid: 'uid-1', email: emailOf('uid-1'), temporary: false });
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
