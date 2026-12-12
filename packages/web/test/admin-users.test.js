/**
 * The admin users page's on-demand user read (`core/js/pages/admin/users/`,
 * `fetchFullUser`) over the client's REAL Firestore wrapper
 * ([#950](https://github.com/Omega-JS-Stack/omega/issues/950)).
 *
 * The wrapper's snapshot exposes `exists()` as a FUNCTION, so a property read
 * is always truthy and a missing user used to come back as `{ id }` instead of
 * null. The page and the wrapper load through loadModule together (the harness
 * security-session-devices.test.js established); only the Firebase SDK calls
 * under the wrapper are answered in memory.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const path = require('node:path');
const { CORE_DIR } = require('./lib/web-target.js');
const { entryModule } = require('./lib/entry-module.js');
const { FORM_MANAGER_STUB } = require('./lib/client-stubs.js');

const USERS_PAGE = path.join(CORE_DIR, 'js', 'pages', 'admin', 'users', 'index.js');
const FIRESTORE = require.resolve('@omega.js/client/modules/firestore.js');

const ENTRY = entryModule(path.dirname(USERS_PAGE), [
  `export { fetchFullUser } from './index.js';`,
  `export { default as Firestore } from ${JSON.stringify(FIRESTORE)};`,
].join('\n'));

/** The page's fetchFullUser over the real wrapper, whose SDK answers from `docs`. */
async function makeFetch(docs) {
  const omega = {};
  const page = await loadModule(ENTRY, { omega }, { stubs: FORM_MANAGER_STUB });

  const firestore = new page.Firestore({});
  firestore._initialized = true;
  firestore._db = {};
  firestore._firestoreMethods = {
    doc: (_db, docPath) => ({ path: docPath }),
    getDoc: async (ref) => ({
      id: ref.path.split('/').pop(),
      exists: () => ref.path in docs,
      data: () => docs[ref.path],
    }),
  };
  omega.firestore = firestore;

  return page.fetchFullUser;
}

describe('admin-users', () => {
  test('#950: a missing user resolves to null, not a bare { id }', async () => {
    const fetchFullUser = await makeFetch({ 'users/u1': { auth: { email: 'a@x.test' } } });

    assert.strictEqual(await fetchFullUser('ghost'), null);
    assert.deepStrictEqual(await fetchFullUser('u1'), { id: 'u1', auth: { email: 'a@x.test' } }, 'a present user still reads in full');
  });
});
