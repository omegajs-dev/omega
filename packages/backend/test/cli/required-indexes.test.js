/**
 * Test: required Firestore indexes cover the queries @omega.js/backend runs
 * ([#225](https://github.com/Omega-JS-Stack/omega/issues/225)).
 *
 * `required-indexes.js` is the SSOT `omega setup` materializes into every
 * brand's firestore.indexes.json. A framework query with no entry there works
 * only in brands where someone hand-created the index — the PayPal expiry cron
 * shipped that way and failed on any fresh brand.
 *
 * Run (from packages/backend): npm test -- test/cli/required-indexes.test.js
 */
const requiredIndexes = require('../../dist/cli/commands/setup-tests/helpers/required-indexes.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

/** The entry serving a composite query, matched on collection + field paths in order */
function findIndex(collectionGroup, fieldPaths) {
  return requiredIndexes.find((index) => {
    if (index.collectionGroup !== collectionGroup) {
      return false;
    }

    const paths = index.fields.map((f) => f.fieldPath);

    return paths.length === fieldPaths.length && paths.every((p, i) => p === fieldPaths[i]);
  });
}

describe('Required Firestore indexes SSOT', () => {
  test('covers-the-paypal-expiry-cron-query', async () => {
    // events/cron/daily/expire-paypal-cancellations.js queries users on two
    // equalities: subscription.payment.provider + subscription.cancellation.pending
    const index = findIndex('users', ['subscription.payment.provider', 'subscription.cancellation.pending']);

    assert.ok(index, 'The PayPal expiry cron query needs a composite index entry');
    assert.strictEqual(index.queryScope, 'COLLECTION', 'The cron queries one collection, not a group');
    assert.strictEqual(index.fields[0].order, 'ASCENDING', 'An equality filter indexes ascending');
    assert.strictEqual(index.fields[1].order, 'ASCENDING', 'An equality filter indexes ascending');
  });

  test('every-entry-is-unique', async () => {
    // The setup fix rewrites the required entries to the top of each brand
    // file and dedupes against them: two identical SSOT entries would make
    // its own no-duplicates check unsatisfiable
    const seen = new Set();

    for (const index of requiredIndexes) {
      const key = `${index.collectionGroup}:${index.fields.map((f) => `${f.fieldPath}/${f.order || f.arrayConfig}`).join(',')}`;

      assert.strictEqual(seen.has(key), false, `Duplicate required index: ${key}`);
      seen.add(key);
    }
  });
});
