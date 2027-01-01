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
const { refusal } = require('../../lib/billing-page.js');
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
 * @returns {Promise<{ call: Function, page: object, requests: Function, clock: object, told: string[] }>} As
 *   brandPage() answers them, and `told`, each question and message the page has put to the admin so far.
 */
async function startedPage(routes) {
  const { call, page, requests, clock } = await brandPage({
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
  const told = [];
  page.on('dialog', (dialog) => {
    told.push(dialog.message());
    dialog.accept();
  });
  await call(async ({ omega, users, visit }, config) => {
    await visit.boot(config, { account: { roles: { admin: true } } });
    await omega.firestore._ensureInitialized();
    omega.firestore._firestoreMethods.getDoc = async () => { throw new Error('the database is down'); };
    await users.default();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD });

  return { call, page, requests, clock, told };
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

  test('"Disable user" that the backend refuses tells the admin its words, and the row stays as it was', async (t) => {
    const words = 'Stripe still charges this account for Premium (sub_7). Cancel that plan first: "Cancel plan" on the users page, or at Stripe itself.';
    const member = { uid: 'member-7', email: 'member@brand.test', plan: 'premium', charged: true, auth: { disabled: false, emailVerified: true, providers: [] } };
    const { call, page, told } = await startedPage({
      'GET /omega/admin/users': { json: { users: [member] } },
      [CHANGE]: refusal('plan-running', words),
    });
    const row = () => call(() => document.querySelector('#users-tbody tr').textContent);
    await page.waitForSelector('.btn-toggle-disabled', { timeout: SPAWN_TIMEOUT });
    const before = await row();

    await call(() => { document.querySelector('.btn-toggle-disabled').click(); });

    await t.waitFor(() => assert.ok(told.some((line) => line.includes(words))), { timeout: SPAWN_TIMEOUT });
    await t.waitFor(async () => assert.strictEqual(await row(), before), { timeout: SPAWN_TIMEOUT });
  });
});

describe('admin-users-cancel-plan', () => {
  const CANCEL = 'POST /omega/payments/cancel';
  const wait = { timeout: SPAWN_TIMEOUT };
  const rowOf = (name, charged) => ({ uid: `u-${name}`, email: `${name}@brand.test`, plan: 'premium', subscriptionStatus: 'active', charged });

  /** Wait until the rows, in order, have these words for the action, null for a row without it. */
  const offers = (t, call, words) => t.waitFor(async () => assert.deepStrictEqual(
    await call(() => [...document.querySelectorAll('#users-tbody tr')].map(($row) => $row.querySelector('.btn-cancel-plan')?.textContent.trim() ?? null)),
    words,
  ), wait);
  const press = (call) => call(() => { document.querySelector('.btn-cancel-plan').click(); });

  test('"Cancel plan" is on the row of somebody a payment service charges, ends that plan with one request, and goes', async (t) => {
    let isCharged = true;
    const { call, requests } = await startedPage({
      // Bob's plan was given to him by hand
      'GET /omega/admin/users': () => ({ json: { users: [rowOf('ada', isCharged), rowOf('bob', false)] } }),
      [CANCEL]: () => {
        isCharged = false;
        return { json: { success: true } };
      },
    });

    await offers(t, call, ['Cancel plan', null]);
    await press(call);

    // The page may draw the row before its request is out
    await t.waitFor(() => assert.deepStrictEqual(
      requests(CANCEL).map(({ body }) => body),
      [{ uid: 'u-ada', confirmed: true, skipGuards: true, reason: 'Cancelled by an admin' }],
    ), wait);
    await offers(t, call, [null, null]);
  });

  test('"Cancel plan" that the backend refuses is back on the row, and the admin reads the backend\'s words', async (t) => {
    const words = 'We found no plan of this account that can be cancelled';
    const { call, told } = await startedPage({
      'GET /omega/admin/users': { json: { users: [rowOf('ada', true)] } },
      [CANCEL]: { status: 400, body: words },
    });
    await offers(t, call, ['Cancel plan']);

    await press(call);

    await t.waitFor(async () => assert.ok([...told, await call(() => document.body.innerText)].some((text) => text.includes(words))), wait);
    await offers(t, call, ['Cancel plan']);
  });

  for (const [what, ended, status] of [
    ['ends at once reads as cancelled in its row', true, 'cancelled'],
    ['runs to its last day leaves its row as it was, and the admin reads that it is cancelled', false, 'active'],
  ]) {
    test(`a plan that ${what}`, async (t) => {
      const { call } = await startedPage({
        'GET /omega/admin/users': { json: { users: [rowOf('ada', true)] } },
        [CANCEL]: { json: { success: true, ended } },
      });
      await offers(t, call, ['Cancel plan']);

      await press(call);

      await t.waitFor(async () => assert.match(await call(() => document.body.innerText), /cancelled/i), wait);
      assert.deepStrictEqual(
        await call(() => [...document.querySelectorAll('#users-tbody td:nth-child(2) > *')].map(($part) => $part.textContent)),
        ['Premium', status],
      );
      await offers(t, call, [null]);
    });
  }
});

describe('admin-users-delete', () => {
  test('a delete whose answer takes over a minute, as a slow goodbye mail makes it, is no failure: the row goes', async (t) => {
    const DELETE = 'DELETE /omega/user';
    const wait = { timeout: SPAWN_TIMEOUT };
    let answer;
    const { call, page, requests, clock, told } = await startedPage({
      'GET /omega/admin/users': { json: { users: ['ada', 'bob'].map((name) => ({ uid: `u-${name}`, email: `${name}@brand.test`, plan: 'basic' })) } },
      [DELETE]: () => new Promise((resolve) => { answer = () => resolve({ json: { success: true } }); }),
    });
    await page.waitForSelector('.btn-delete-user', wait);
    await call(() => { document.querySelector('.btn-delete-user').click(); });
    await t.waitFor(() => assert.strictEqual(requests(DELETE).length, 1), wait);

    await clock.pause();
    await clock.advance(65000);
    answer();

    await t.waitFor(async () => assert.deepStrictEqual({
      listed: await call(() => [...document.querySelectorAll('#users-tbody .font-monospace')].map(($uid) => $uid.textContent)),
      failures: told.filter((line) => /failed/i.test(line)),
    }, { listed: ['u-bob'], failures: [] }), wait);
  });

  // The admin of the page is `u1`, the account its stand-in of Google signs in
  test('an admin who deletes their own account keeps the row, and reads that the account waits', async (t) => {
    const wait = { timeout: SPAWN_TIMEOUT };
    const { call, page, told } = await startedPage({
      'GET /omega/admin/users': { json: { users: ['u1', 'u-bob'].map((uid) => ({ uid, email: `${uid}@brand.test`, plan: 'basic' })) } },
      'DELETE /omega/user': { json: { success: true, waiting: true } },
    });
    await page.waitForSelector('.btn-delete-user', wait);
    // The first thing the page puts to the admin is its question, before anything is asked of the backend
    const says = async () => [...told.slice(1), await call(() => document.body.innerText)].filter((text) => /\bwaits\b/.test(text));
    assert.deepStrictEqual(await says(), [], 'the premise');

    await call(() => { document.querySelector('.btn-delete-user').click(); });

    await t.waitFor(async () => assert.notDeepStrictEqual(await says(), []), wait);
    assert.deepStrictEqual(await call(() => [...document.querySelectorAll('#users-tbody .font-monospace')].map(($uid) => $uid.textContent)), ['u1', 'u-bob']);
    assert.deepStrictEqual(told.filter((line) => /failed/i.test(line)), []);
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
