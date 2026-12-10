/**
 * Test: Firestore Security Rules - the server-written payment collections
 *
 * `payments-intents`, `payments-orders`, `payments-webhooks` and
 * `payments-disputes` are written by the routes and the webhook pipeline
 * through the Admin SDK alone, and no rule opens them, so the framework's
 * lock-by-default is all that guards them. A signed-in client is denied a read
 * and a write of each, whether the doc's `owner` names it or another account.
 *
 * @see templates/firestore.framework.rules (compiled into dist/firestore.rules)
 */
const crypto = require('node:crypto');
const { describe, test, emulator } = require('@omega.js/backend/test');

const COLLECTIONS = ['payments-intents', 'payments-orders', 'payments-webhooks', 'payments-disputes'];

/**
 * A doc of the case's own in `collection`, owned by `owner`, written as admin.
 * It is `completed`, so neither payment trigger acts on it.
 * @param {object} firestore - The run's Firestore helper
 * @param {string} collection - The collection
 * @param {string} owner - The uid its `owner` names
 * @returns {Promise<string>} The doc's path
 */
async function seedOwned(firestore, collection, owner) {
  const path = `${collection}/_test-rules-${crypto.randomBytes(4).toString('hex')}`;
  await firestore.set(path, { owner, status: 'completed' });
  return path;
}

describe('Firestore security rules for the server-written payment collections', () => {
  for (const collection of COLLECTIONS) {
    test(`${collection}-owner-is-denied-read-and-write`, async () => {
      const { accounts, firestore, rules } = await emulator();
      const uid = accounts.basic.uid;
      const path = await seedOwned(firestore, collection, uid);
      const db = rules.asAccount('basic');

      await rules.expectFailure(db.doc(path).get());
      await rules.expectFailure(db.collection(collection).where('owner', '==', uid).get());
      await rules.expectFailure(db.doc(path).set({ status: 'pending' }, { merge: true }));
      await rules.expectFailure(db.collection(collection).doc().set({ owner: uid, status: 'pending' }));
    });

    test(`${collection}-stranger-is-denied-read-and-write`, async () => {
      const { accounts, firestore, rules } = await emulator();
      const path = await seedOwned(firestore, collection, accounts.basic.uid);
      const db = rules.asAccount('premium-active');

      await rules.expectFailure(db.doc(path).get());
      await rules.expectFailure(db.doc(path).set({ status: 'pending' }, { merge: true }));
      await rules.expectFailure(db.doc(path).delete());
    });
  }
});
