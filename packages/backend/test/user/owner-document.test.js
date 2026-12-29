/**
 * Test: utilities.getDocumentWithOwnerUser(), a document and the person it belongs to,
 * over a project of the case's own on the run's emulator.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');

describe('getDocumentWithOwnerUser()', () => {
  test('answers the document with its owner as their record says, plan and address', async () => {
    const own = await ownFirestore({ docs: {
      'posts/first': { title: 'First', owner: 'ada' },
      'users/ada': { auth: { uid: 'ada', email: 'ada@example.com' }, subscription: { product: { id: 'plus' }, status: 'active' } },
    } });

    const { document, user } = await ownOmega({ admin: own.admin }).utilities.getDocumentWithOwnerUser('posts/first');

    assert.deepStrictEqual(document, { title: 'First', owner: 'ada' });
    assert.deepStrictEqual([user.auth.uid, user.auth.email, user.subscription.product.id], ['ada', 'ada@example.com', 'plus']);
  });

  test('reads the person from owner, whatever other field a caller names', async () => {
    const own = await ownFirestore({ docs: {
      'posts/a': { title: 'First', owner: 'ada', author: 'bob' },
      'users/ada': { auth: { uid: 'ada', email: 'ada@example.com' } },
      'users/bob': { auth: { uid: 'bob', email: 'bob@example.com' } },
    } });

    const { user } = await ownOmega({ admin: own.admin }).utilities.getDocumentWithOwnerUser('posts/a', { owner: 'author' });

    assert.strictEqual(user.auth.uid, 'ada');
  });

  test('refuses a document whose owner has no record', async () => {
    const own = await ownFirestore({ docs: { 'posts/orphan': { owner: 'nobody' } } });

    await assert.rejects(ownOmega({ admin: own.admin }).utilities.getDocumentWithOwnerUser('posts/orphan'), /User \{nobody\} not found/);
  });
});
