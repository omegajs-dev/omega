/**
 * How a migrations run is chosen and bounded: the gates, one migration or all of
 * them in order, `--ids`, `--limit`, the pages of a large collection, `--execute`
 * as the one thing that lets a run write, and how far a refused write or a failed
 * read reaches. The emulator cases run on a real Firestore and Auth, and fail
 * without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { stamp } = require('@omega.js/account/stamp');

const { SERVICE_ORDER, OPERATIONS } = require('../../../src/config.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { startProjects, DENIED, UNAVAILABLE } = require('../../lib/emulator-projects.js');
const {
  stageBrand, brandConfig, runService, projectWith, convergedUser, convergedNotification, legacyAttribution, foldedTouch,
} = require('../../lib/migrations-fixtures.js');

/** A notification the migration has work on: its owner still under the old key. */
function legacyNotification() {
  const { owner, ...rest } = convergedNotification();
  return { ...rest, uid: owner };
}

/** An order or an intent its migration has work on: the old attribution blob. */
const legacyPayment = (id) => ({ id, owner: 'uid-1', attribution: legacyAttribution() });

// The `metadata` of a mail that needs no migration
const SENT = { created: stamp('2026-01-20T00:00:00.000Z'), updated: stamp('2026-01-20T00:00:00.000Z') };

// A document that each of these migrations writes. `notifications` and `payment-provider`
// have a refused document in suites of their own
const WORK = {
  users: ['users/uid-1', { ...convergedUser(), plan: { id: 'legacy' } }],
  orders: ['payments-orders/order-1', legacyPayment('order-1')],
  'payments-intents': ['payments-intents/intent-1', legacyPayment('intent-1')],
};

// The collections each migration goes through, in order
const COLLECTIONS = {
  notifications: ['notifications'],
  users: ['users'],
  orders: ['payments-orders'],
  'payments-intents': ['payments-intents'],
  'payment-provider': ['payments-orders', 'payments-intents', 'payments-webhooks', 'payments-disputes'],
  feedback: ['feedback'],
  'payments-disputes': ['payments-disputes'],
  'payment-amounts': ['payments-orders', 'payments-intents', 'payments-disputes'],
  emails: ['emails', 'emails-queue'],
};

/** The collections a run listed, in order. */
const listed = (project) => project.calls.filter(({ call, path }) => call === 'GET' && !path.includes('/')).map(({ path }) => path);

describe('migrations', () => {
  test('migrations: registered after account, before bookmark, with every collection handler', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('account') + 1], 'migrations');
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('migrations') + 1], 'bookmark');
    assert.deepStrictEqual(OPERATIONS.migrations.map((o) => o.name).sort(), Object.keys(COLLECTIONS).sort());
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('migrations: no --migration flag skips the service', async () => {
    const result = await runService(brandConfig(), { options: {} });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /--migration flag not set/);
  });

  test('migrations: no backend target skips the service', async () => {
    const config = brandConfig();
    delete config.targets.backend;
    const result = await runService(config);
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no backend target/);
  });

  test('migrations: shared Firebase project skips the service', async () => {
    const result = await runService(brandConfig({ cloud: { shared: true } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /shared Firebase project/);
  });

  test('migrations: unknown --migration name skips with the available list', async () => {
    const result = await runService(brandConfig(), { options: { migration: 'nope' } });
    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'migration "nope" not found');
  });

  test('migrations: missing service account skips with firebase-service guidance', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /\.omega\/secrets\/service-account\.json.*cloud service/);
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('migrations'); });
    after(() => google?.stop());

    test('migrations: --migration=<name> runs only that migration', async () => {
      const project = await projectWith(google, { 'notifications/notif-1': convergedNotification(), 'users/uid-ghost': { auth: { uid: 'uid-ghost' } } });

      const result = await runService(brandConfig(), { project, options: { migration: 'notifications', execute: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(listed(project), ['notifications']);
      assert.deepStrictEqual(project.writes(), []);
      assert.ok(!project.calls.some(({ call }) => call.startsWith('accounts')), 'no account is looked up');
    });

    test('migrations: the default pass audits, counted and snapshotted, never written; --execute is the write gate', async () => {
      const root = stageBrand();
      const legacy = { 'notifications/notif-1': legacyNotification() };

      // No flag: the same work is planned and recorded, and nothing is written
      const audited = await projectWith(google, legacy);
      const result = await runService(brandConfig(), { root, project: audited, options: { migration: 'notifications' } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(audited.writes(), []);
      assert.deepStrictEqual(await audited.read('notifications/notif-1'), legacyNotification());
      assert.strictEqual(result.output.notifications.docsFixed, 1);

      const snapshots = jetpack.find(join(root, '.omega', 'migrations', 'notifications'), { matching: '*.json' });
      const docSnapshot = snapshots.find((p) => p.endsWith('notif-1.json'));
      const summary = snapshots.find((p) => p.endsWith('_summary.json'));
      assert.ok(docSnapshot && summary);
      const { before: was, after: would, fixed } = jetpack.read(docSnapshot, 'json');
      assert.strictEqual(was.uid, 'uid-1');
      assert.strictEqual(would.owner, 'uid-1');
      assert.strictEqual(fixed, true);
      assert.strictEqual(jetpack.read(summary, 'json').execute, false);

      // --execute: the only pass that reaches Firestore
      const executed = await projectWith(google, legacy);
      await runService(brandConfig(), { project: executed, options: { migration: 'notifications', execute: true } });

      assert.deepStrictEqual(executed.writes(), ['notifications/notif-1']);
      assert.deepStrictEqual(await executed.read('notifications/notif-1'), convergedNotification());

      // The manage-wide --dry-run vetoes --execute: both flags together never write
      const vetoed = await projectWith(google, legacy);
      await runService(brandConfig(), { project: vetoed, options: { migration: 'notifications', execute: true, dryRun: true } });

      assert.deepStrictEqual(vetoed.writes(), []);
    });

    test('migrations: bare --migration runs every registered migration in order', async () => {
      const attribution = { first: foldedTouch(), last: foldedTouch() };
      const project = await projectWith(google, {
        'notifications/notif-1': convergedNotification(),
        'users/uid-1': convergedUser(),
        'payments-orders/order-new': { id: 'order-new', owner: 'uid-1', attribution },
        'payments-intents/intent-new': { id: 'intent-new', owner: 'uid-1', attribution },
        'payments-webhooks/evt-new': { id: 'evt-new', provider: 'stripe' },
        'payments-disputes/alert-new': { id: 'alert-new', owner: null, alert: { provider: 'stripe' } },
        'feedback/feedback-new': { owner: 'uid-1' },
        'emails/mail-new': { id: 'mail-new', owner: 'uid-1', metadata: SENT },
        'emails-queue/mail-next': { owner: null, settings: { to: 'nobody@example.com' }, metadata: SENT },
      }, ['uid-1']);

      const result = await runService(brandConfig(), { project, options: { migration: true, execute: true } });

      assert.strictEqual(result.status, 'success');
      const order = OPERATIONS.migrations.map(({ name }) => name);
      assert.deepStrictEqual(listed(project), order.flatMap((name) => COLLECTIONS[name]));
      assert.deepStrictEqual(project.writes(), []);
      // These two sweep collections that have a migration of their own, so their counts carry their name
      const sweeps = ['payment-provider', 'payment-amounts'];
      assert.deepStrictEqual(Object.keys(result.output), order.flatMap((name) => COLLECTIONS[name]
        .map((collection) => (sweeps.includes(name) ? `${name}:${collection}` : collection))));
    });

    test('migrations: --ids fetches exactly those docs and passes over a missing one', async () => {
      const project = await projectWith(google, { 'notifications/notif-1': convergedNotification(), 'notifications/notif-2': convergedNotification() });

      const result = await runService(brandConfig(), { project, options: { migration: 'notifications', ids: 'notif-1,missing' } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.calls.map(({ call, path }) => [call, path]), [['GET', 'notifications/notif-1'], ['GET', 'notifications/missing']], 'no count and no listing');
      assert.strictEqual(result.output.notifications.totalDocs, 1);
    });

    // A value flag arrives from the CLI as text, so the cap has to be read as a
    // number: `'0' || 0` is truthy, which capped the batch at zero documents
    for (const { limit, total, pageSize } of [{ limit: 2, total: 2, pageSize: '2' }, { limit: '2', total: 2, pageSize: '2' }, { limit: '0', total: 3, pageSize: '500' }]) {
      test(`migrations: --limit ${JSON.stringify(limit)} processes ${total} of 3 docs, ${pageSize} to a page`, async () => {
        const project = await projectWith(google, Object.fromEntries(['n1', 'n2', 'n3'].map((id) => [`notifications/${id}`, convergedNotification()])));

        const result = await runService(brandConfig(), { project, options: { migration: 'notifications', limit } });

        assert.strictEqual(result.status, 'success');
        assert.strictEqual(result.output.notifications.totalDocs, total);
        assert.deepStrictEqual(project.calls.filter(({ call }) => call === 'GET').map(({ query }) => query), [{ pageSize }]);
      });
    }

    test('migrations: a collection past one page is followed to its end', async () => {
      // A page asks for 500, and the server may answer with fewer
      const ids = Array.from({ length: 501 }, (_, n) => `order-${n}`);
      const project = await projectWith(google, Object.fromEntries(ids.map((id) => [`payments-orders/${id}`, { id }])));

      const result = await runService(brandConfig(), { project, options: { migration: 'orders' } });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.output['payments-orders'].totalDocs, 501);
      const pages = project.calls.filter(({ call }) => call === 'GET').map(({ query }) => query.pageToken);
      assert.ok(pages.length > 1 && pages[0] === undefined, `more than one page: ${pages.length}`);
      assert.strictEqual(new Set(pages).size, pages.length, 'each page is asked for by its own token');
      assert.strictEqual(result.changes, undefined, 'a page with no work is no change');
    });

    test('migrations: an audit, and --execute with --dry-run, write nothing, and each page with work is one planned entry that counts its documents', async (t) => {
      // A page follows the names: two documents with work lead the first page, and one ends the last
      const idle = Array.from({ length: 500 }, (_, n) => [`payments-orders/order-${n}`, { id: `order-${n}` }]);
      const work = ['a-first', 'a-second', 'z-last'].map((id) => [`payments-orders/${id}`, legacyPayment(id)]);
      const project = await projectWith(google, Object.fromEntries([...idle, ...work]));
      const lines = captureConsole(t);

      for (const options of [{}, { execute: true, dryRun: true }]) {
        lines.splice(0);

        const result = await runService(brandConfig(), { project, options: { migration: 'orders', ...options } });

        assert.strictEqual(result.status, 'success');
        assert.deepStrictEqual(project.writes(), []);
        assert.deepStrictEqual(operationsOf(result.changes), ['orders', 'orders']);
        assert.deepStrictEqual(ended(result), ['planned', 'planned']);
        const [first, last] = result.changes;
        assert.match(first.what, /\b2\b/);
        assert.match(last.what, /\b1\b/);
        assert.deepStrictEqual(unsaid(result, lines), []);
      }
    });

    // ─── What a person has to know ───────────────────────────────────────────────
    for (const [mode, options] of [['an audit', {}], ['a run with --execute', { execute: true }]]) {
      test(`migrations: ${mode} names the people its lines are about once more at its end and in its summary file, and is no warning`, async (t) => {
        const lines = captureConsole(t);
        const root = stageBrand();
        const people = {
          'told-1': { limits: { devices: 7 } },
          'told-2': { limits: { seats: 3 } },
          'quiet-1': { trial: { activated: true } },
          'quiet-2': {},
        };
        const docs = Object.fromEntries(Object.entries(people).map(([uid, subscription]) => {
          const data = convergedUser(uid);
          Object.assign(data.subscription, subscription);
          return [`users/${uid}`, data];
        }));
        const project = await projectWith(google, docs, Object.keys(people));

        const result = await runService(brandConfig(), { root, project, options: { migration: 'users', ...options } });

        assert.strictEqual(result.status, 'success', result.reason);
        const plain = lines.map(stripVTControlCharacters);
        const closing = plain.slice(plain.findIndex((line) => line.includes('_summary.json')));
        const named = closing.filter((line) => line.includes('told-1') || line.includes('told-2'));
        assert.strictEqual(named.length, 1, plain.join('\n'));
        const [summary] = jetpack.find(join(root, '.omega', 'migrations', 'users'), { matching: '_summary.json' }).map((file) => jetpack.read(file));
        for (const text of [named[0], summary]) {
          assert.deepStrictEqual(Object.keys(people).filter((uid) => text.includes(uid)), ['told-1', 'told-2'], text);
        }
      });
    }

    // ─── What Google refuses ─────────────────────────────────────────────────────
    for (const [migration, [docPath, data]] of Object.entries(WORK)) {
      test(`${migration}: a refused document fails its step with Google's reason and stays as it was, and the later migrations run`, async () => {
        const project = await projectWith(google, { [docPath]: data }, ['uid-1']);
        project.refuse = ({ write, path }) => write && path === docPath && DENIED;

        const result = await runService(brandConfig(), { project, options: { migration: true, execute: true } });

        assertRefusedAlone(result, migration, /Missing or insufficient permissions/);
        assert.deepStrictEqual(await project.read(docPath), data);
        assert.ok(project.reads().includes('payments-disputes'), 'the last migration ran');
      });
    }

    test('migrations: a read that fails stops its migration and those after it, with nothing written', async () => {
      const [docPath, data] = WORK.users;
      const project = await projectWith(google, { 'notifications/notif-1': legacyNotification(), [docPath]: data }, ['uid-1']);
      project.refuse = ({ call, path }) => call === 'GET' && path === 'notifications' && UNAVAILABLE;

      const result = await runService(brandConfig(), { project, options: { migration: true, execute: true } });

      assert.strictEqual(result.status, 'error');
      assert.ok(!result.goOn, 'and the run stops there');
      assert.deepStrictEqual(listed(project), ['notifications']);
      assert.deepStrictEqual(project.writes(), []);
    });
  });
});
