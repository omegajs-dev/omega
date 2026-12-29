/**
 * The admin users page (`core/js/pages/admin/users/`) over the client's REAL Firestore wrapper.
 *
 * `fetchFullUser`: the wrapper's snapshot exposes `exists()` as a FUNCTION, so a property
 * read is always truthy and turns a missing user into `{ id }` instead of null. Its one
 * read is stood in for, since it goes to a cloud.
 *
 * The edit form's save runs the whole page on Firestore and Auth emulators of the suite's
 * own under the framework's real rules: an admin signs in and edits a seeded user, whose
 * record the page only reads. What a failed action says runs the page too, each failure
 * the case's own.
 */
const assert = require('node:assert/strict');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage } = require('../../lib/admin-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');

const USERS_PAGE = path.join(CORE_DIR, 'js', 'pages', 'admin', 'users', 'index.js');
const PAGE_PARTS = path.join(__dirname, '..', '..', 'lib', 'page');

const CHANGE = 'PUT /omega/admin/users';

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
 * @returns {Promise<{ call: Function, page: object, requests: Function }>} As brandPage() answers them.
 */
async function startedPage(routes) {
  const { call, page, requests } = await brandPage({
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

  return { call, page, requests };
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
        [CHANGE]: REFUSED,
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

describe('admin-users-disable', () => {
  test('"Disable user" asks the backend for that alone, and the row says what it answered', async (t) => {
    const member = { uid: 'member-7', email: 'member@brand.test', plan: 'basic', auth: { disabled: false, emailVerified: true, providers: [] } };
    const { call, page, requests } = await startedPage({
      'GET /omega/admin/users': { json: { users: [member] } },
      [CHANGE]: { json: { success: true, user: { ...member, auth: { ...member.auth, disabled: true } } } },
    });

    await page.waitForSelector('.btn-toggle-disabled', { timeout: SPAWN_TIMEOUT });
    await call(() => { document.querySelector('.btn-toggle-disabled').click(); });

    await t.waitFor(async () => assert.strictEqual(
      await call(() => document.querySelector('.btn-toggle-disabled').textContent.trim()),
      'Enable user',
    ), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(requests(CHANGE).map(({ body }) => body), [{ uid: 'member-7', disabled: true }]);
  });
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
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-users-edit', prefix: 'omega-web-admin-users-edit-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  const wait = { timeout: SPAWN_TIMEOUT };

  // Whoever is edited: on Premium until noon of a day, an hour the form does not show
  const RECORD = {
    roles: { admin: false },
    subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: { timestamp: '2026-06-30T12:00:00.000Z', timestampUNIX: 1782820800 } },
  };
  // The same person once their Premium was cancelled: it stands in the record, and counts as Basic
  const CANCELLED = { ...RECORD, subscription: { ...RECORD.subscription, status: 'cancelled' } };

  /**
   * The page of an admin with somebody's editor open, their record in it.
   * @param {object} t - The case's context.
   * @param {(member: object) => object} answer - The backend's to a change, told who it is about.
   * @param {object} [options] - What `casePage` takes, and `record`, theirs instead of RECORD.
   * @returns {Promise<object>} `member`, their account; `save(typed)`, a value typed into each field named by its id, then
   *   "Save"; `seen()`, the dialog and the member's row; `asked()`, each change the backend was asked for; and `stored()`,
   *   what the database holds of them.
   */
  async function openEditor(t, answer, { record = RECORD, ...options } = {}) {
    const member = await firebase.account({ doc: record });
    const row = { uid: member.uid, email: member.email, plan: 'premium', subscriptionStatus: record.subscription.status, roles: record.roles };
    const { call, page, requests } = await adminPage(firebase, 'users', {
      html: adminMarkup('users/index'),
      modules: { theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js') },
      routes: { 'GET /omega/admin/users': { json: { users: [row] } }, [CHANGE]: () => answer(row) },
      ...options,
    });

    await page.waitForSelector('.btn-edit-user', wait);
    // Bootstrap closes no dialog while it still opens
    await call(async () => {
      const opened = new Promise((resolve) => { document.getElementById('user-edit-modal').addEventListener('shown.bs.modal', resolve, { once: true }); });
      document.querySelector('.btn-edit-user').click();
      await opened;
    });
    await page.waitForSelector('#user-edit-form[data-form-state="ready"]', wait);

    return {
      member,
      save: (typed) => call((loaded, fields) => {
        for (const [id, value] of Object.entries(fields)) {
          document.getElementById(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value;
        }
        document.getElementById('user-edit-form').requestSubmit();
      }, typed),
      seen: () => call(() => ({
        isOpen: document.getElementById('user-edit-modal').classList.contains('show'),
        plan: document.getElementById('edit-plan').value,
        row: document.querySelector('#users-tbody tr td:nth-child(2) .omega-chip').textContent,
        page: document.body.innerText,
      })),
      asked: () => requests(CHANGE).map(({ body }) => body),
      stored: () => firebase.read(`users/${member.uid}`),
    };
  }

  test('a new plan and a new date go to the backend and nothing else does, the date as the end of its UTC day wherever the admin is', async (t) => {
    // Still Dec 31 in Los Angeles when it is already Jan 1 in UTC
    const { member, save, seen, asked, stored } = await openEditor(t, (row) => ({ json: { success: true, user: { ...row, plan: 'max' } } }), { timeZone: 'America/Los_Angeles' });

    await save({ 'edit-plan': 'max', 'edit-expires': '2026-12-31' });

    await t.waitFor(async () => assert.strictEqual((await seen()).row, 'Max'), wait);
    const [{ expires, ...change }, ...more] = asked();
    assert.deepStrictEqual([change, more], [{ uid: member.uid, plan: 'max' }, []]);
    assert.strictEqual(new Date(expires).toISOString(), '2026-12-31T23:59:59.000Z');
    assert.deepStrictEqual(await stored(), RECORD, 'the page itself writes nothing');
  });

  test('a new role goes to the backend alone, so a plan that was cancelled is not given again', async (t) => {
    const { member, save, seen, asked } = await openEditor(t, (row) => ({ json: { success: true, user: { ...row, roles: { admin: true } } } }), { record: CANCELLED });

    await save({ 'edit-role-admin': true });

    await t.waitFor(async () => assert.strictEqual((await seen()).isOpen, false), wait);
    assert.deepStrictEqual(asked(), [{ uid: member.uid, roles: { admin: true } }]);
  });

  test('a plan that was cancelled reads as the one that counts, so typing it is a change and gives it again', async (t) => {
    const { member, save, seen, asked } = await openEditor(t, (row) => ({ json: { success: true, user: { ...row, subscriptionStatus: 'active' } } }), { record: CANCELLED });
    const shown = (await seen()).plan;

    await save({ 'edit-plan': 'premium' });

    await t.waitFor(async () => assert.strictEqual((await seen()).isOpen, false), wait);
    assert.strictEqual(shown, 'basic');
    assert.deepStrictEqual(asked(), [{ uid: member.uid, plan: 'premium' }]);
  });

  test('a change the backend refuses leaves the dialog open with what is typed, says its words, and the row stays', async (t) => {
    const words = 'Unknown plan "premum". The plans are basic, premium';
    const { save, seen } = await openEditor(t, () => ({ status: 400, body: words }));

    await save({ 'edit-plan': 'premum' });

    await t.waitFor(async () => assert.ok((await seen()).page.includes(words)), wait);
    const { isOpen, plan, row } = await seen();
    assert.deepStrictEqual({ isOpen, plan, row }, { isOpen: true, plan: 'premum', row: 'Premium' });
  });

  test('"Save" with nothing changed closes the dialog, and asks for nothing', async (t) => {
    const { save, seen, asked, stored } = await openEditor(t, () => ({ status: 500, body: 'Nothing was to be asked' }));

    await save({});

    await t.waitFor(async () => assert.strictEqual((await seen()).isOpen, false), wait);
    assert.deepStrictEqual(asked(), []);
    assert.deepStrictEqual(await stored(), RECORD);
  });
});
