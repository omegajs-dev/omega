/**
 * Test: Firestore Security Rules - Verts Documents
 * The verts collection (house vert inventory) is client-inaccessible — all access
 * goes through the /omega/verts/* routes. No explicit rules entry exists for it;
 * it rides the framework's default lock (admin-only catch-all), mirroring the
 * other route-owned built-in collections (e.g. marketing-campaigns).
 *
 * Rules being tested:
 * - Anonymous cannot read/write verts docs
 * - Authenticated non-admin cannot read/write verts docs
 * - Admin can read/write verts docs (default catch-all)
 *
 * @see templates/firestore.framework.rules (compiled into dist/firestore.rules)
 */

const { describe, test, emulator } = require('@omega.js/backend/test');
describe('Firestore security rules for verts documents', () => {
  test('setup-vert-doc', async () => {
    const { rules } = await emulator();
    const adminDb = rules.asAccount('admin');

    await rules.expectSuccess(
      adminDb.doc('verts/rules-test-vert').set({
        id: 'rules-test-vert',
        enabled: true,
        title: 'Rules Test Vert',
        link: 'https://rules-shop.example/item',
        weight: 1,
      })
    );
  });

  test('anonymous-cannot-read-vert', async () => {
    const { rules } = await emulator();
    const db = rules.asAnonymous();

    await rules.expectFailure(db.doc('verts/rules-test-vert').get());
  });

  test('anonymous-cannot-write-vert', async () => {
    const { rules } = await emulator();
    const db = rules.asAnonymous();

    await rules.expectFailure(
      db.doc('verts/rules-anon-vert').set({ title: 'Nope' })
    );
  });

  test('user-cannot-read-vert', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('basic');

    await rules.expectFailure(db.doc('verts/rules-test-vert').get());
  });

  test('user-cannot-write-vert', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('basic');

    await rules.expectFailure(
      db.doc('verts/rules-test-vert').update({ title: 'Hijacked' })
    );
  });

  test('admin-can-read-vert', async () => {
    const { rules } = await emulator();
    const adminDb = rules.asAccount('admin');

    await rules.expectSuccess(adminDb.doc('verts/rules-test-vert').get());
  });
});
