/**
 * The orders and payments-intents migrations on a real Firestore emulator: the
 * legacy attribution blob folds, and nothing else of a payment document moves.
 * The suite skips without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { onEmulator } = require('@omega.js/devkit/test/firebase-emulator');
const { startProjects } = require('../../lib/emulator-projects.js');
const {
  stageBrand, brandConfig, runService, projectWith, legacyAttribution, foldedTouch, foldedAttribution,
} = require('../../lib/migrations-fixtures.js');

/** A payments-orders or payments-intents document carrying an attribution object. */
const paymentDoc = (id, attribution) => ({ id, owner: 'uid-1', attribution });

describe('migrations-orders', onEmulator(), () => {
  let google;
  before(async () => { google = await startProjects('orders'); });
  after(() => google?.stop());

  // `trackingConsent` is one of the fields the fold must never make up: the whole
  // document is compared, so a field from nowhere fails the case
  for (const [migration, collection] of [['orders', 'payments-orders'], ['payments-intents', 'payments-intents']]) {
    test(`${migration}: the legacy utm blob folds into first/last on ${collection}, affiliate untouched and nothing synthesized`, async () => {
      const docPath = `${collection}/doc-1`;
      const project = await projectWith(google, { [docPath]: paymentDoc('doc-1', legacyAttribution()) });

      const result = await runService(brandConfig(), { project, options: { migration, execute: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.reads(), [collection]);
      assert.deepStrictEqual(project.writes(), [docPath]);
      assert.deepStrictEqual(await project.read(docPath), paymentDoc('doc-1', foldedAttribution()));
      assert.strictEqual(result.output[collection].docsFixed, 1);
    });
  }

  test('orders: a rebuilt order and one with no attribution are zero-mutation no-ops', async () => {
    const project = await projectWith(google, {
      'payments-orders/order-new': paymentDoc('order-new', { affiliate: {}, first: foldedTouch(), last: foldedTouch() }),
      'payments-orders/order-bare': { id: 'order-bare' },
    });

    const result = await runService(brandConfig(), { project, options: { migration: 'orders', execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output['payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payments-orders'].docsFixed, 0);
  });

  test('orders: the default pass is the audit: the fold is counted and snapshotted, nothing is written', async () => {
    const root = stageBrand();
    const project = await projectWith(google, {
      'payments-orders/order-1': paymentDoc('order-1', legacyAttribution()),
      'payments-orders/order-new': paymentDoc('order-new', { first: foldedTouch(), last: foldedTouch() }),
    });

    const result = await runService(brandConfig(), { root, project, options: { migration: 'orders' } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output['payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payments-orders'].docsFixed, 1);

    const summaryPath = jetpack.find(join(root, '.omega', 'migrations', 'payments-orders'), { matching: '_summary.json' })[0];
    const summary = jetpack.read(summaryPath, 'json');
    assert.strictEqual(summary.execute, false);
    assert.strictEqual(summary.stats.docsFixed, 1);
  });
});
