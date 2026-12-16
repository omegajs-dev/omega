/**
 * Test: Firestore Security Rules - Payments Cart Documents
 *
 * Rules being tested:
 * - A signed-in user reads their own cart, opens it as a new cart, and restarts it only once a purchase closed it
 * - The reminder state (status, reminderIndex, nextReminderAt, lastActivityAt) is the backend's: an update leaves it alone
 * - `owner` cannot be rewritten on an update
 * - Anonymous cannot create/read/update cart docs
 * - Admin can read/write any cart doc
 *
 * @see templates/firestore.framework.rules (compiled into dist/firestore.rules)
 */

const { describe, test, emulator } = require('@omega.js/backend/test');

/** A `$timestamp` pair for now */
function now() {
  return { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) };
}

/** A cart document for `uid`, a new one unless `fields` say otherwise */
function cart(uid, fields = {}) {
  return {
    id: uid,
    owner: uid,
    status: 'pending',
    productId: 'premium',
    type: 'subscription',
    frequency: 'monthly',
    reminderIndex: 0,
    nextReminderAt: Math.floor(Date.now() / 1000) + 900,
    metadata: { created: now(), updated: now() },
    ...fields,
  };
}

/**
 * Stand the caller's cart up as `fieldsFor(uid)` answers, written past the rules as
 * the backend writes it, or leave the caller with no cart when it is null
 * @returns {Promise<string>} The caller's uid
 */
async function seedCart(fieldsFor) {
  const { accounts, firestore } = await emulator();
  const uid = accounts.basic.uid;

  await firestore.delete(`payments-carts/${uid}`);

  if (fieldsFor) await firestore.set(`payments-carts/${uid}`, fieldsFor(uid));

  return uid;
}

describe('Firestore security rules for payments-carts documents', () => {
  // Test 1: Authenticated user can create their own cart
  test('user-can-create-own-cart', async () => {
    const { rules } = await emulator();
    const uid = await seedCart(null);
    const db = rules.asAccount('basic');

    await rules.expectSuccess(
      db.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) + 900,
        metadata: {
          created: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
          updated: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
        },
      })
    );
  });

  // Test 2: A revisit with a different product refreshes what the cart names, and nothing else
  test('user-can-update-own-cart', async () => {
    const { rules } = await emulator();
    const uid = await seedCart((owner) => cart(owner, { reminderIndex: 2, nextReminderAt: Math.floor(Date.now() / 1000) + 3 * 3600 }));
    const db = rules.asAccount('basic');

    await rules.expectSuccess(
      db.doc(`payments-carts/${uid}`).update({
        productId: 'pro',
        type: 'subscription',
        frequency: 'annually',
        'metadata.updated': now(),
      })
    );
  });

  test('user-cannot-create-a-cart-past-its-first-reminder', async () => {
    const { rules } = await emulator();
    const uid = await seedCart(null);

    await rules.expectFailure(rules.asAccount('basic').doc(`payments-carts/${uid}`).set(cart(uid, { reminderIndex: 2 })));
  });

  test('user-cannot-rewind-a-pending-cart-to-its-first-reminder', async () => {
    const { rules } = await emulator();
    const uid = await seedCart((owner) => cart(owner, { reminderIndex: 2 }));

    await rules.expectFailure(rules.asAccount('basic').doc(`payments-carts/${uid}`).update({ reminderIndex: 0 }));
  });

  test('user-cannot-move-a-pending-cart-reminder-earlier-or-later', async () => {
    const { rules } = await emulator();
    const nextReminderAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    const uid = await seedCart((owner) => cart(owner, { reminderIndex: 1, nextReminderAt }));
    const db = rules.asAccount('basic');

    await rules.expectFailure(db.doc(`payments-carts/${uid}`).update({ nextReminderAt: nextReminderAt - 3 * 3600 }));
    await rules.expectFailure(db.doc(`payments-carts/${uid}`).update({ nextReminderAt: nextReminderAt + 24 * 3600 }));
  });

  test('user-cannot-stamp-checkout-activity-on-a-pending-cart', async () => {
    const { rules } = await emulator();
    const uid = await seedCart((owner) => cart(owner));

    await rules.expectFailure(rules.asAccount('basic').doc(`payments-carts/${uid}`).update({ lastActivityAt: Math.floor(Date.now() / 1000) }));
  });

  test('user-cannot-restart-an-exhausted-cart', async () => {
    const { rules } = await emulator();
    const uid = await seedCart((owner) => cart(owner, { status: 'exhausted', reminderIndex: 5 }));

    await rules.expectFailure(rules.asAccount('basic').doc(`payments-carts/${uid}`).set(cart(uid)));
  });

  test('user-can-restart-a-cart-a-purchase-closed', async () => {
    const { rules } = await emulator();
    const uid = await seedCart((owner) => cart(owner, { status: 'completed', reminderIndex: 3, lastActivityAt: Math.floor(Date.now() / 1000) - 3600 }));

    await rules.expectSuccess(rules.asAccount('basic').doc(`payments-carts/${uid}`).set(cart(uid)));
  });

  test('user-can-restart-the-ownerless-cart-the-webhook-pipeline-closed', async () => {
    // The pipeline closes a cart with a merge, so a buyer who never had one is left
    // a completed cart naming nobody
    const { rules } = await emulator();
    const uid = await seedCart(() => ({ status: 'completed', metadata: { updated: now() } }));

    await rules.expectSuccess(rules.asAccount('basic').doc(`payments-carts/${uid}`).set(cart(uid)));
  });

  // Test 3: User cannot create cart for another user
  test('user-cannot-create-other-users-cart', async () => {
    const { accounts, rules } = await emulator();
    const otherUid = accounts.admin.uid;
    const db = rules.asAccount('basic');

    await rules.expectFailure(
      db.doc(`payments-carts/${otherUid}`).set({
        id: otherUid,
        owner: otherUid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) + 900,
        metadata: {
          created: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
          updated: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
        },
      })
    );
  });

  // Test 4: User cannot set owner to a different UID
  test('user-cannot-set-wrong-owner', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    await rules.expectFailure(
      db.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: 'someone-else',
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) + 900,
        metadata: {
          created: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
          updated: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
        },
      })
    );
  });

  // Test 5: User cannot set status to 'completed'
  test('user-cannot-set-status-completed', async () => {
    const { rules } = await emulator();
    const uid = await seedCart(null);
    const db = rules.asAccount('basic');

    await rules.expectFailure(
      db.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'completed',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) + 900,
        metadata: {
          created: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
          updated: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
        },
      })
    );
  });

  // Test 6: User can read their own cart
  test('user-can-read-own-cart', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');
    const adminDb = rules.asAccount('admin');

    // Create cart as admin
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // User can read their own
    await rules.expectSuccess(
      db.doc(`payments-carts/${uid}`).get()
    );
  });

  // Test 7: User cannot read another user's cart
  test('user-cannot-read-other-users-cart', async () => {
    const { accounts, rules } = await emulator();
    const otherUid = accounts.admin.uid;
    const db = rules.asAccount('basic');
    const adminDb = rules.asAccount('admin');

    // Create cart for admin user
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${otherUid}`).set({
        id: otherUid,
        owner: otherUid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // Basic user cannot read admin's cart
    await rules.expectFailure(
      db.doc(`payments-carts/${otherUid}`).get()
    );
  });

  // Test 8: Anonymous cannot create a cart
  test('anonymous-cannot-create-cart', async () => {
    const { rules } = await emulator();
    const db = rules.asAnonymous();

    await rules.expectFailure(
      db.doc(`payments-carts/anonymous-user`).set({
        id: 'anonymous-user',
        owner: 'anonymous-user',
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );
  });

  // Test 9: Anonymous cannot read a cart
  test('anonymous-cannot-read-cart', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const adminDb = rules.asAccount('admin');
    const db = rules.asAnonymous();

    // Create cart as admin
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // Anonymous cannot read
    await rules.expectFailure(
      db.doc(`payments-carts/${uid}`).get()
    );
  });

  // Test 10: User cannot delete their own cart
  test('user-cannot-delete-cart', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');
    const adminDb = rules.asAccount('admin');

    // Create cart as admin
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // User cannot delete (no delete rule)
    await rules.expectFailure(
      db.doc(`payments-carts/${uid}`).delete()
    );
  });

  // Test 11: Admin can read any cart
  test('admin-can-read-any-cart', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const adminDb = rules.asAccount('admin');

    // Create cart for basic user
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // Admin can read it
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).get()
    );
  });

  // Test 12: Admin can set status to completed (server-side completion)
  test('admin-can-set-status-completed', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const adminDb = rules.asAccount('admin');

    // Create cart
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // Admin can update to completed
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).update({
        status: 'completed',
      })
    );
  });

  // Test 13: An owner cannot hand their own cart to somebody else.
  // This pins the rationale written above the rule: the clause is
  // deliberately NOT `isOwner()`, which asks whether the STORED owner names
  // the caller and would let this rewrite through on the update path.
  test('user-cannot-rewrite-owner-on-update', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const otherUid = accounts.admin.uid;
    const db = rules.asAccount('basic');
    const adminDb = rules.asAccount('admin');

    // Seed a cart the caller genuinely owns
    await rules.expectSuccess(
      adminDb.doc(`payments-carts/${uid}`).set({
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
      })
    );

    // The owner rewrites `owner` to a third party: denied
    await rules.expectFailure(
      db.doc(`payments-carts/${uid}`).set({ owner: otherUid }, { merge: true })
    );
  });
});
