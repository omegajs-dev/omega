/**
 * The admin users page (`core/js/pages/admin/users/`) over the client's REAL Firestore wrapper.
 *
 * `fetchFullUser`: the wrapper's snapshot exposes `exists()` as a FUNCTION, so a property
 * read is always truthy and turns a missing user into `{ id }` instead of null. Its one
 * read is stood in for, since it goes to a cloud.
 *
 * The edit form's save runs the whole page on Firestore and Auth emulators of the case's
 * own under the framework's real rules: an admin signs in and edits a seeded user. What the
 * console says of a failed action runs the page too, each failure the case's own.
 */
const assert = require('node:assert/strict');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, needs, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');

const USERS_PAGE = path.join(CORE_DIR, 'js', 'pages', 'admin', 'users', 'index.js');
const PAGE_PARTS = path.join(__dirname, '..', '..', 'lib', 'page');

// The search form, the directory table and the edit modal's form, as the page's layout names them
const MARKUP = `<form id="user-search-form"><input type="search" name="search.query"></form>
<table id="users-table"><tbody id="users-tbody"></tbody></table>
<div class="modal" id="user-edit-modal"><div class="modal-dialog"><div class="modal-content"><div class="modal-body"><form id="user-edit-form">
  <input type="checkbox" id="edit-role-admin" name="roles.admin">
  <input type="text" id="edit-plan" name="subscription.product.id">
  <input type="date" id="edit-expires" name="subscription.expires.date">
  <button type="submit">Save changes</button>
</form></div></div></div></div>`;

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

/**
 * The whole page with an admin on it, who says yes to whatever it asks. Its database is down.
 * @param {object} routes - The backend's answers.
 * @returns {Promise<{ call: Function, page: object }>} As brandPage() answers them.
 */
async function startedPage(routes) {
  const { call, page } = await brandPage({
    url: 'https://brand.test/admin/users',
    html: adminMarkup('users/index'),
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      users: USERS_PAGE,
      visit: path.join(PAGE_PARTS, 'auth.js'),
      recorders: path.join(PAGE_PARTS, 'recorders.js'),
    },
    routes: {
      ...googleAuth(),
      // The counts above the table, as Firestore answers one
      'POST /v1/projects/brand-test/databases/(default)/documents:runAggregationQuery': {
        json: [{ result: { aggregateFields: { aggregate_0: { integerValue: '1' } } }, readTime: '2026-01-01T00:00:00Z' }],
      },
      ...routes,
    },
  });
  // The page asks before it changes or deletes somebody, and tells what failed
  page.on('dialog', (dialog) => { dialog.accept(); });
  await call(async ({ omega, users, visit }, config) => {
    await visit.boot(config, { account: { roles: { admin: true } } });
    await omega.firestore._ensureInitialized();
    omega.firestore._firestoreMethods.getDoc = async () => { throw new Error('the database is down'); };
    await users.default();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD });

  return { call, page };
}

describe('admin-users-failures', () => {
  const MEMBER = { uid: 'member-7', email: 'member@brand.test', plan: 'premium' };
  const REFUSED = { status: 500, body: 'it failed' };

  // The button of a row that starts each
  const ACTIONS = {
    'a change': '.btn-toggle-disabled',
    'a delete': '.btn-delete-user',
    'a sign-in link': '.btn-signin-as',
    'a load of the user': '.btn-edit-user',
  };

  for (const [what, button] of Object.entries(ACTIONS)) {
    test(`${what} that fails leaves an error line with the id of the person it was about`, async (t) => {
      const { call, page } = await startedPage({
        'GET /omega/admin/users': { json: { users: [MEMBER] } },
        'POST /omega/admin/users/disable': REFUSED,
        'DELETE /omega/user': REFUSED,
        'POST /omega/user/token': REFUSED,
      });

      await page.waitForSelector(button, { timeout: SPAWN_TIMEOUT });
      await call(({ recorders }, selector) => {
        window.errors = [];
        recorders.hearConsole(window.errors, ['error']);
        document.querySelector(selector).click();
      }, button);

      const errors = await t.waitFor(async () => {
        const heard = await call(() => window.errors);
        assert.ok(heard.length > 0, 'the failure is told');
        return heard;
      }, { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(errors.filter((line) => !line.includes(MEMBER.uid)), []);
    });
  }
});

describe('admin-users-load-more', () => {
  const UIDS = ['u-ada', 'u-bob', 'u-carl', 'u-dora', 'u-emil'];

  test('"Load more" goes on after the last row left, once the last account listed is deleted', async (t) => {
    let held = UIDS.map((uid) => ({ uid, email: `${uid}@brand.test`, plan: 'basic' }));
    const { call } = await startedPage({
      // Two to a page, and a cursor of an account that is gone is refused, as the route does
      'GET /omega/admin/users': ({ query: { startAfter } }) => {
        const after = held.findIndex(({ uid }) => uid === startAfter);
        if (startAfter && after < 0) return { status: 400, body: `startAfter names no record: ${startAfter}` };

        const users = held.slice(after + 1, after + 3);

        return { json: { success: true, users, count: users.length, nextCursor: users.length === 2 ? users[1].uid : null } };
      },
      'DELETE /omega/user': ({ body }) => {
        held = held.filter(({ uid }) => uid !== body.uid);

        return { json: { success: true } };
      },
    });
    const press = (selector, index = 0) => call((loaded, found, at) => { document.querySelectorAll(found)[at].click(); }, selector, index);
    const lists = (...uids) => t.waitFor(async () => assert.deepStrictEqual(
      await call((loaded, known) => [...document.querySelectorAll('#users-tbody tr')].map((row) => known.find((uid) => row.textContent.includes(uid))), UIDS),
      uids,
    ), { timeout: SPAWN_TIMEOUT });

    await lists('u-ada', 'u-bob');
    await press('.btn-delete-user', 1);
    await lists('u-ada');

    await press('#btn-load-more');
    await lists('u-ada', 'u-carl', 'u-dora');
  });
});

describe('admin-users-edit', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  test('the edit form saves the expiry as the end of its UTC day, wherever the admin is', async (t) => {
    const firebase = await startFirebase({ projectId: 'demo-omega-web-admin-users-edit', prefix: 'omega-web-admin-users-edit-', rules: frameworkRules() });
    t.after(() => firebase.stop());
    const admin = await firebase.account({ doc: settledDoc({ roles: { admin: true } }) });
    const member = await firebase.account({ doc: { subscription: { product: { id: 'premium' } } } });

    // Still Dec 31 in Los Angeles when it is already Jan 1 in UTC
    const { load, call } = await casePage({
      url: 'https://brand.test/admin/users',
      html: MARKUP,
      timeZone: 'America/Los_Angeles',
      routes: { ...firebase.routes, 'GET /omega/admin/users': { json: { users: [{ uid: member.uid, email: member.email, plan: 'premium' }] } } },
    });

    await load({ theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'), users: USERS_PAGE });
    await call(async ({ omega, users }, config, signIn) => {
      await omega.initialize(config);
      await omega.auth.signInWithEmailAndPassword(signIn.email, signIn.password);
      await new Promise((resolve) => omega.auth.listen((state) => state.user.authenticated && resolve()));
      await users.default();
    }, { ...PAGE_CONFIG, ...firebase.config }, { email: admin.email, password: admin.password });

    // Open the member's editor, and change the expiry once their document has filled it
    await t.waitFor(() => call(() => document.querySelector('.btn-edit-user').click()), { timeout: SPAWN_TIMEOUT });
    await t.waitFor(async () => assert.deepStrictEqual(await call(() => [document.getElementById('edit-plan').value, document.getElementById('user-edit-form').dataset.formState]), ['premium', 'ready']), { timeout: SPAWN_TIMEOUT });
    await call(() => {
      document.getElementById('edit-expires').value = '2026-12-31';
      document.getElementById('user-edit-form').requestSubmit();
    });

    const expires = await t.waitFor(async () => {
      const doc = await firebase.read(`users/${member.uid}`);
      assert.ok(doc?.subscription?.expires, 'the edit is saved');
      return doc.subscription.expires;
    }, { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(expires, { timestamp: '2026-12-31T23:59:59.000Z', timestampUNIX: Date.UTC(2026, 11, 31, 23, 59, 59) / 1000 });
  });
});
