/**
 * The payment-provider migration on a real Firestore emulator: the stored
 * `processor` becomes `provider` at each payment collection's own paths, and every
 * field beside it survives. An account's own is users-subscription.test.js's. The
 * suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { createProviderRenameFix } = require('../../../src/services/migrations/lib/provider-rename.js');
const { assertRefusedAlone } = require('../../lib/changes.js');
const { startProjects, DENIED } = require('../../lib/emulator-projects.js');
const { stageBrand, brandConfig, runService, projectWith } = require('../../lib/migrations-fixtures.js');

const COLLECTIONS = ['payments-orders', 'payments-intents', 'payments-webhooks', 'payments-disputes'];

// One document per collection the migration sweeps, in the legacy `processor`
// shape the live projects hold, plus a dispute whose own `provider` (the alert source)
// must survive untouched beside the payment provider it carries.
const LEGACY = {
  'payments-orders/order-legacy': { id: 'order-legacy', owner: 'uid-legacy', processor: 'paypal' },
  'payments-intents/intent-legacy': { id: 'intent-legacy', owner: 'uid-legacy', processor: 'chargebee' },
  'payments-webhooks/evt-legacy': { id: 'evt-legacy', processor: 'stripe', eventType: 'invoice.paid' },
  'payments-disputes/alert-legacy': { id: 'alert-legacy', provider: 'chargeblast', alert: { processor: 'stripe', subprovider: 'Ethoca' } },
};

const MOVED = {
  'payments-orders/order-legacy': { id: 'order-legacy', owner: 'uid-legacy', provider: 'paypal' },
  'payments-intents/intent-legacy': { id: 'intent-legacy', owner: 'uid-legacy', provider: 'chargebee' },
  'payments-webhooks/evt-legacy': { id: 'evt-legacy', provider: 'stripe', eventType: 'invoice.paid' },
  'payments-disputes/alert-legacy': { id: 'alert-legacy', provider: 'chargeblast', alert: { provider: 'stripe', subprovider: 'Ethoca' } },
};

// Written by the post-cutover code: nothing to do on any pass.
const CONVERGED = {
  'payments-orders/order-current': { id: 'order-current', owner: 'uid-current', provider: 'stripe', unified: { payment: { provider: 'stripe' } } },
  'payments-intents/intent-current': { id: 'intent-current', owner: 'uid-current', provider: 'stripe' },
};

describe('createProviderRenameFix', () => {
  test('only a field the document itself holds is moved, never a name every object inherits', () => {
    const fix = createProviderRenameFix('constructor', 'provider');

    assert.strictEqual(fix({ id: 'order-1' }), null);
    assert.strictEqual(fix({ id: 'order-2', constructor: 'stripe' }).provider, 'stripe');
  });
});

describe('migrations-payment-provider', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('payment-provider'); });
  after(() => google?.stop());

  const migrate = (project, options = { execute: true }, root = stageBrand()) => runService(brandConfig(), { root, project, options: { migration: 'payment-provider', ...options } });

  /** What the project holds of `docs` now. */
  const readAll = async (project, docs) => Object.fromEntries(await Promise.all(Object.keys(docs).map(async (docPath) => [docPath, await project.read(docPath)])));

  test('payment-provider: the audit writes nothing, --execute lands every collection at its own path, a rerun is a no-op', async () => {
    const project = await projectWith(google, { ...LEGACY, ...CONVERGED });
    const settled = await Promise.all(Object.keys(LEGACY).map((docPath) => project.updateTime(docPath)));

    // ── Pass 1: the AUDIT. Counts the work, touches nothing ───────────────────
    const audit = await migrate(project, {});

    assert.strictEqual(audit.status, 'success');
    assert.deepStrictEqual(project.writes(), [], 'the audit performed no write');
    assert.deepStrictEqual(await readAll(project, LEGACY), LEGACY, 'the pre-cutover shape is still there');
    assert.deepStrictEqual(await Promise.all(Object.keys(LEGACY).map((docPath) => project.updateTime(docPath))), settled, 'by the server\'s own clock too');
    assert.deepStrictEqual(Object.keys(audit.output), COLLECTIONS.map((name) => `payment-provider:${name}`), 'the accounts are the users migration\'s');
    assert.deepStrictEqual(COLLECTIONS.map((name) => audit.output[`payment-provider:${name}`].docsFixed), [1, 1, 1, 1]);
    assert.strictEqual(audit.output['payment-provider:payments-orders'].totalDocs, 2);

    // ── Pass 2: --execute. The rename lands on the server ─────────────────────
    const executed = await migrate(project);

    assert.strictEqual(executed.status, 'success');
    assert.deepStrictEqual(project.writes(), Object.keys(LEGACY), 'exactly one write per legacy document, and none for the converged pair');
    assert.deepStrictEqual(await readAll(project, MOVED), MOVED);
    assert.deepStrictEqual(await readAll(project, CONVERGED), CONVERGED);
    assert.deepStrictEqual(COLLECTIONS.map((name) => executed.output[`payment-provider:${name}`].docsFixed), [1, 1, 1, 1]);

    // ── Pass 3: idempotent. A converged brand writes nothing ──────────────────
    const rerun = await migrate(project);

    assert.strictEqual(rerun.status, 'success');
    assert.strictEqual(project.writes().length, 4, 'a second --execute is a strict no-op');
    assert.deepStrictEqual(COLLECTIONS.map((name) => rerun.output[`payment-provider:${name}`].docsFixed), [0, 0, 0, 0]);
    assert.strictEqual(rerun.output['payment-provider:payments-orders'].totalDocs, 2);
  });

  test('payment-provider: an order names its payment service twice, and each is moved, the one inside `unified` alone too; a rerun writes nothing', async () => {
    const orderWith = (name, unified) => ({ id: 'order-1', ...name, unified: { status: 'active', payment: { ...unified, resourceId: 'sub_1' } } });
    const project = await projectWith(google, {
      'payments-orders/both-old': orderWith({ processor: 'stripe' }, { processor: 'stripe' }),
      'payments-orders/inner-old': orderWith({ provider: 'stripe' }, { processor: 'stripe' }),
    });

    await migrate(project);
    await migrate(project);

    const moved = orderWith({ provider: 'stripe' }, { provider: 'stripe' });
    assert.deepStrictEqual(await project.read('payments-orders/both-old'), moved);
    assert.deepStrictEqual(await project.read('payments-orders/inner-old'), moved);
    assert.strictEqual(project.writes().length, 2, 'one write for each order');
  });

  test('payment-provider: a document refused in the first collection fails the step and is named, and every other collection is still written', async () => {
    const refused = 'payments-orders/order-legacy';
    const project = await projectWith(google, LEGACY);
    project.refuse = ({ write, path }) => write && path === refused && DENIED;

    const result = await migrate(project);

    assert.deepStrictEqual(await readAll(project, LEGACY), { ...MOVED, [refused]: LEGACY[refused] });
    assertRefusedAlone(result, 'payment-provider', /Missing or insufficient permissions/);
    assert.match(result.failed[0].reason, /order-legacy/);
  });

  test('payment-provider: a null value still moves, and the retired key never survives', async () => {
    const project = await projectWith(google, { 'payments-webhooks/evt-null': { id: 'evt-null', processor: null } });

    await migrate(project);

    assert.deepStrictEqual(await project.read('payments-webhooks/evt-null'), { id: 'evt-null', provider: null });
  });

  test('payment-provider: a doc carrying BOTH keeps `provider` and drops only the leftover', async () => {
    const project = await projectWith(google, { 'payments-orders/order-both': { id: 'order-both', provider: 'stripe', processor: 'paypal' } });

    await migrate(project);

    assert.deepStrictEqual(await project.read('payments-orders/order-both'), { id: 'order-both', provider: 'stripe' });
  });

  test('payment-provider: a doc with no payment field at all is untouched', async () => {
    const project = await projectWith(google, { 'payments-orders/order-bare': { id: 'order-bare', unified: {} } });

    const result = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output['payment-provider:payments-orders'].docsFixed, 0);
  });

  test('payment-provider: the audit snapshots what it would change', async () => {
    const root = stageBrand();
    const project = await projectWith(google, {
      'payments-orders/order-1': { id: 'order-1', processor: 'stripe' },
      'payments-orders/order-new': { id: 'order-new', provider: 'stripe' },
    });

    const result = await migrate(project, {}, root);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output['payment-provider:payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payment-provider:payments-orders'].docsFixed, 1, 'it counts what it WOULD change');

    const summaryPath = jetpack.find(join(root, '.omega', 'migrations', 'payments-orders'), { matching: '_summary.json' })[0];
    const summary = jetpack.read(summaryPath, 'json');
    assert.strictEqual(summary.execute, false);
    assert.strictEqual(summary.stats.docsFixed, 1);
  });
});
