/**
 * The admin users page's on-demand user read (`core/js/pages/admin/users/`,
 * `fetchFullUser`) over the client's REAL Firestore wrapper.
 *
 * The wrapper's snapshot exposes `exists()` as a FUNCTION, so a property read
 * is always truthy and turns a missing user into `{ id }` instead of null. The
 * page module, the wrapper and the booted SDK run in a page; the SDK's one read is
 * stood in for, since it goes to a cloud and the emulator's helper ships in no
 * package a web suite may require (suite-portability).
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const { CLOUD } = require('../../lib/google-auth.js');

const USERS_PAGE = path.join(CORE_DIR, 'js', 'pages', 'admin', 'users', 'index.js');

describe('admin-users', () => {
  test('a missing user resolves to null, not a bare { id }', async () => {
    const { call } = await brandPage({
      url: 'https://brand.test/admin/users', modules: { users: USERS_PAGE }, config: { ...PAGE_CONFIG, cloud: CLOUD },
    });

    const read = await call(async ({ omega, users }, docs) => {
      await omega.firestore._ensureInitialized();
      // The SDK's own reference in, a snapshot of its shape out
      omega.firestore._firestoreMethods.getDoc = async (ref) => ({
        id: ref.id,
        exists: () => ref.path in docs,
        data: () => docs[ref.path],
      });

      return { ghost: await users.fetchFullUser('ghost'), present: await users.fetchFullUser('u1') };
    }, { 'users/u1': { auth: { email: 'a@x.test' } } });

    assert.strictEqual(read.ghost, null);
    assert.deepStrictEqual(read.present, { id: 'u1', auth: { email: 'a@x.test' } }, 'a present user still reads in full');
  });
});
