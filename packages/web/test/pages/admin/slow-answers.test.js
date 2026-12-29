/**
 * What a slow answer does on an admin page once the admin has gone on to another record: nothing.
 * A record that filled the dialog or the view of another one would be stored in it by "Save".
 *
 * The real page modules over their layouts' markup, the admin signed in through the real client and
 * the real SDK. The database is a cloud, so its reads are stood in for, and the case lets each go
 * when it wants, as it does the backend's answer to a save.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

/**
 * An admin page with an admin on it, started.
 * @param {string} name - `users`, `verts` or `firebase`.
 * @param {Object<string, object|null>} answers - What the database holds: a document by its path, null for one that cannot
 *   be read, and the documents of a collection by its name.
 * @param {object} [routes] - The backend's answers.
 * @returns {Promise<object>} The page, with `letGo(path)`: the database answers what was asked of it, and the page has heard
 *   it.
 */
async function adminPage(name, answers, routes) {
  const opened = await brandPage({
    url: `https://brand.test/admin/${name}`,
    html: adminMarkup(`${name}/index`),
    routes: {
      ...googleAuth(),
      // The picture of an account that has none of its own
      'https://ui-avatars.com/api/': { abort: true },
      // The counts beside what the case is about
      'POST /v1/projects/brand-test/databases/(default)/documents:runAggregationQuery': { abort: true },
      ...routes,
    },
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      admin: path.join(CORE_DIR, 'js', 'pages', 'admin', name, 'index.js'),
      visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
    },
  });
  const { call } = opened;
  await call(async ({ omega, admin, visit }, config, held) => {
    await visit.boot(config, { account: { roles: { admin: true } } });
    await omega.firestore._ensureInitialized();

    window.asked = {};
    const ask = (at) => new Promise((resolve) => { window.asked[at] = resolve; });
    const snapshotOf = (id, data) => ({ id, exists: () => data !== undefined, data: () => data });
    Object.assign(omega.firestore._firestoreMethods, {
      collection: (db, at) => ({ path: at }),
      query: (ref) => ref,
      async getDoc(ref) {
        await ask(ref.path);
        if (held[ref.path] === null) throw new Error('The database is down');
        return snapshotOf(ref.id, held[ref.path]);
      },
      async getDocs({ path: at }) {
        await ask(at);
        return { empty: false, docs: Object.entries(held[at]).map(([id, data]) => snapshotOf(id, data)) };
      },
    });
    await admin.default();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD }, answers);

  return {
    ...opened,
    letGo: (at) => call((loaded, given) => { window.asked[given](); }, at),
  };
}

describe('admin-slow-answers', () => {
  const [ADA, BOB] = ['u-ada', 'u-bob'];
  const USERS = [ADA, BOB].map((uid) => ({ uid, email: `${uid}@brand.test`, plan: 'basic' }));
  const TOKEN = 'POST /omega/user/token';
  const CHANGE = 'PUT /omega/admin/users';

  // Each dialog of the users page: the button of a row that opens it
  const DIALOGS = {
    'user-edit-modal': '.btn-edit-user',
    'user-detail-modal': '.btn-view-user',
    'signin-as-modal': '.btn-signin-as',
  };

  /**
   * The users page with both in its list, and one of its dialogs.
   * @param {string} dialog - Its key in DIALOGS.
   * @param {Object<string, null>} [records] - The database's answers over the records of both.
   * @returns {Promise<object>} `open(uid)` and `close()`, which wait until the dialog has, `answer(uid)`, which lets go of
   *   what was asked about a user, `answered()`, which waits until the page has heard every answer, `holds()`, the users
   *   whose record or link stands in the dialog, and `answerChange(answer)`, the backend's to every change of a user,
   *   which waits until then.
   */
  async function dialogOf(dialog, records) {
    const change = Promise.withResolvers();
    const links = Object.fromEntries([ADA, BOB].map((uid) => [uid, Promise.withResolvers()]));
    const opened = await adminPage('users', {
      ...Object.fromEntries([ADA, BOB].map((uid) => [`users/${uid}`, { subscription: { product: { id: `record-of-${uid}` }, status: 'active' } }])),
      ...records,
    }, {
      'GET /omega/admin/users': { json: { users: USERS } },
      [TOKEN]: async ({ body }) => { await links[body.uid].promise; return { json: { token: `record-of-${body.uid}` } }; },
      [CHANGE]: () => change.promise,
    });
    const { call, page, letGo } = opened;
    await page.waitForSelector(DIALOGS[dialog], wait);

    // Bootstrap takes no press while a dialog still moves
    const press = (button, index, event) => call(async (loaded, id, selector, at, moved) => {
      const settled = new Promise((resolve) => { document.getElementById(id).addEventListener(moved, resolve, { once: true }); });
      document.querySelectorAll(selector)[at].click();
      await settled;
    }, dialog, button, index, event);

    return {
      ...opened,
      open: (uid) => press(DIALOGS[dialog], [ADA, BOB].indexOf(uid), 'shown.bs.modal'),
      close: () => press(`#${dialog} [data-bs-dismiss="modal"]`, 0, 'hidden.bs.modal'),
      async answer(uid) {
        links[uid].resolve();
        // The one dialog that asks the backend, where the others read the database
        if (dialog !== 'signin-as-modal') await letGo(`users/${uid}`);
      },
      answered: () => call(({ visit }) => visit.answered()),
      answerChange: change.resolve,
      holds: () => call((loaded, id, uids) => {
        const $dialog = document.getElementById(id);
        const held = [$dialog.textContent, ...[...$dialog.querySelectorAll('input')].map(({ value }) => value)].join('\n');
        return uids.filter((uid) => held.includes(`record-of-${uid}`));
      }, dialog, [ADA, BOB]),
    };
  }

  for (const dialog of Object.keys(DIALOGS)) {
    test(`#${dialog} of the users page holds the user it is open on, however late the answer about the one before comes`, async (t) => {
      const { open, close, answer, answered, holds } = await dialogOf(dialog);
      await open(ADA);
      await close();
      await open(BOB);
      await answer(BOB);
      await t.waitFor(async () => assert.deepStrictEqual(await holds(), [BOB]), wait);

      await answer(ADA);
      await answered();

      assert.deepStrictEqual(await holds(), [BOB]);
    });

    test(`#${dialog} of the users page holds nobody once it is closed before the answer comes`, async () => {
      const { open, close, answer, answered, holds } = await dialogOf(dialog);
      await open(ADA);
      await close();

      await answer(ADA);
      await answered();

      assert.deepStrictEqual(await holds(), []);
    });
  }

  /** Press what `selector` finds, `index` counting them. */
  const press = ({ call }, selector, index = 0) => call((loaded, found, at) => { document.querySelectorAll(found)[at].click(); }, selector, index);

  /** Type a plan over the one in the edit dialog, and press "Save". */
  async function savePlan(opened, plan) {
    await opened.call((loaded, typed) => { document.getElementById('edit-plan').value = typed; }, plan);
    await press(opened, '#user-edit-form button[type="submit"]');
  }

  /** That the page has asked the backend for these changes of a plan and for no other, an earlier one included. */
  const assertAsked = (t, { requests }, ...plans) => t.waitFor(() => assert.deepStrictEqual(requests(CHANGE).map(({ body }) => [body.uid, body.plan]), plans), wait);

  test('"Save" in the edit dialog of the users page sends nothing before the user\'s record is in', async (t) => {
    const opened = await dialogOf('user-edit-modal');
    await opened.open(ADA);

    await savePlan(opened, 'too early');

    await opened.answer(ADA);
    await savePlan(opened, 'premium');
    await assertAsked(t, opened, [ADA, 'premium']);
  });

  test('"Save" in the edit dialog of the users page sends nothing once the user\'s record could not be read, which the page says, and the next user can be saved', async (t) => {
    const opened = await dialogOf('user-edit-modal', { [`users/${ADA}`]: null });
    await opened.open(ADA);
    await opened.answer(ADA);

    await savePlan(opened, 'for nobody');
    assert.deepStrictEqual(await opened.call(({ visit }) => visit.notifications()), [{ message: 'Failed to load user: The database is down', danger: true }]);

    await opened.close();
    await opened.open(BOB);
    await opened.answer(BOB);
    await savePlan(opened, 'premium');
    await assertAsked(t, opened, [BOB, 'premium']);
  });

  test('the edit dialog of the users page stays open on the next user, with what is typed there, once the save of the one before is answered', async (t) => {
    const opened = await dialogOf('user-edit-modal');
    await opened.open(ADA);
    await opened.answer(ADA);
    await savePlan(opened, 'premium');
    await assertAsked(t, opened, [ADA, 'premium']);
    await opened.close();
    await opened.open(BOB);
    await opened.answer(BOB);
    await opened.call(() => { document.getElementById('edit-plan').value = 'typed for the next one'; });

    opened.answerChange({ json: { success: true, user: { uid: ADA, email: `${ADA}@brand.test`, plan: 'premium', roles: {} } } });
    await opened.answered();

    assert.deepStrictEqual(await opened.call(() => ({
      isOpen: document.getElementById('user-edit-modal').classList.contains('show'), plan: document.getElementById('edit-plan').value,
    })), { isOpen: true, plan: 'typed for the next one' });
  });

  test('the users page lists what the newest search has found, however late "Load more" of the one before is answered', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const opened = await adminPage('users', {}, {
      'GET /omega/admin/users': async ({ query }) => {
        if (query.startAfter) await arrived;
        return { json: query.search ? { users: [USERS[1]] } : { users: [USERS[0]], nextCursor: ADA } };
      },
    });
    const { call } = opened;
    const listed = () => call((loaded, uids) => uids.filter((uid) => document.getElementById('users-tbody').textContent.includes(uid)), [ADA, BOB]);
    await t.waitFor(async () => assert.deepStrictEqual(await listed(), [ADA]), wait);
    await press(opened, '#btn-load-more');
    await call(() => {
      document.querySelector('[name="search.query"]').value = 'bob';
      document.getElementById('user-search-form').requestSubmit();
    });
    await t.waitFor(async () => assert.deepStrictEqual(await listed(), [BOB]), wait);

    arrive();
    await call(({ visit }) => visit.answered());

    assert.deepStrictEqual(await listed(), [BOB]);
  });

  test('the verts page lists what its newest load has found, however late the one before is answered', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const [OLD, NEW] = ['the old list', 'the new list'];
    let asks = 0;
    const opened = await adminPage('verts', {}, {
      'GET /omega/verts': async () => {
        asks += 1;
        const title = asks === 1 ? OLD : NEW;
        if (title === OLD) await arrived;
        return { json: { verts: [{ id: 'v1', title, link: 'https://brand.test/v1' }] } };
      },
    });
    const { call } = opened;
    const listed = () => call((loaded, titles) => titles.filter((title) => document.getElementById('verts-tbody').textContent.includes(title)), [OLD, NEW]);
    await t.waitFor(() => assert.strictEqual(asks, 1), wait);
    await press(opened, '#btn-refresh-verts');
    await t.waitFor(async () => assert.deepStrictEqual(await listed(), [NEW]), wait);

    arrive();
    await call(({ visit }) => visit.answered());

    assert.deepStrictEqual(await listed(), [NEW]);
  });

  const COLLECTIONS = {
    users: { 'doc-1': { of: 'users' }, 'doc-2': { of: 'users, too' } },
    notifications: { 'doc-3': { of: 'notifications' } },
  };

  const WRITE = 'POST /omega/admin/firestore';

  // The backend's answer to a save of `users/doc-1`: the date it put on it, which the page keeps
  const DATED = { tag: 'admin/firebase' };
  const WRITTEN = { json: { path: 'users/doc-1', metadata: DATED } };

  test('the explorer lists the collection that is open, however late the one before comes', async () => {
    const opened = await adminPage('firebase', COLLECTIONS);
    const { call, letGo } = opened;
    await press(opened, '[data-collection="users"]');
    await press(opened, '[data-collection="notifications"]');
    await letGo('notifications');

    await letGo('users');

    assert.deepStrictEqual(await call(() => [...document.querySelectorAll('#docs-tbody .btn-view-doc')].map(({ dataset }) => dataset.docId)), ['doc-3']);
  });

  test('the explorer keeps the document that is open as it is, however late the save of the one before is answered', async () => {
    const write = Promise.withResolvers();
    const opened = await adminPage('firebase', COLLECTIONS, { [WRITE]: () => write.promise });
    const { call, letGo } = opened;
    const shown = () => call(() => [document.getElementById('doc-detail-path').textContent, JSON.parse(document.getElementById('doc-json-content').textContent)]);
    await press(opened, '[data-collection="users"]');
    await letGo('users');
    await press(opened, '.btn-view-doc', 0);
    await press(opened, '#btn-edit-doc');
    await call(() => { document.getElementById('doc-json-editor').value = '{ "of": "a save" }'; });
    await press(opened, '#btn-save-doc');
    await press(opened, '#btn-back-to-list');
    await press(opened, '.btn-view-doc', 1);

    write.resolve(WRITTEN);
    await call(({ visit }) => visit.answered());

    assert.deepStrictEqual(await shown(), ['users/doc-2', { of: 'users, too' }]);
    await press(opened, '#btn-back-to-list');
    await press(opened, '.btn-view-doc', 0);
    assert.deepStrictEqual(await shown(), ['users/doc-1', { of: 'a save', metadata: DATED }], 'and the list has what was saved');
  });

  /**
   * The explorer with a save of `users/doc-1` under way, its editor still open.
   * @param {Object<string, object>} [records] - What the database holds beside the collections, a document by its path.
   * @returns {Promise<object>} The page, with `answerSave(answer)`, the backend's to every save, which waits until then; it
   *   answers once the page has heard it.
   */
  async function savingPage(records) {
    const write = Promise.withResolvers();
    const opened = await adminPage('firebase', { ...COLLECTIONS, ...records }, { [WRITE]: () => write.promise });
    await press(opened, '[data-collection="users"]');
    await opened.letGo('users');
    await press(opened, '.btn-view-doc', 0);
    await press(opened, '#btn-edit-doc');
    await press(opened, '#btn-save-doc');

    return {
      ...opened,
      async answerSave(answer) {
        write.resolve(answer);
        await opened.call(({ visit }) => visit.answered());
      },
    };
  }

  const anotherSignsIn = ({ call }) => call(({ visit }) => visit.signIn('bob@brand.test'));

  test('the editor of the explorer opens with a "Save" to press, whatever save was under way as "Cancel" or another admin closed it', async () => {
    const opened = await savingPage();
    const save = () => opened.call(() => {
      const $save = document.getElementById('btn-save-doc');
      return { says: $save.textContent.trim(), isHeld: $save.disabled };
    });
    assert.deepStrictEqual(await save(), { says: 'Saving...', isHeld: true }, 'the premise: it is under way');

    await press(opened, '#btn-cancel-edit');
    await press(opened, '#btn-edit-doc');
    assert.deepStrictEqual(await save(), { says: 'Save', isHeld: false });

    await press(opened, '#btn-save-doc');
    await anotherSignsIn(opened);
    await press(opened, '#btn-edit-doc');
    assert.deepStrictEqual(await save(), { says: 'Save', isHeld: false });
  });

  test('the editor of the explorer, opened again on the same document, stays open with what is typed there once the save of before is answered', async () => {
    const opened = await savingPage();
    await press(opened, '#btn-cancel-edit');
    await press(opened, '#btn-edit-doc');
    await opened.call(() => { document.getElementById('doc-json-editor').value = 'typed since'; });

    await opened.answerSave(WRITTEN);

    assert.deepStrictEqual(await opened.call(() => ({
      isOpen: !document.getElementById('doc-editor-wrapper').classList.contains('d-none'), holds: document.getElementById('doc-json-editor').value,
    })), { isOpen: true, holds: 'typed since' });
  });

  test('the explorer keeps the document that is open as it is, and what is typed there, however late "Load it again" of the one before is answered', async () => {
    const opened = await savingPage({ 'users/doc-1': { of: 'somebody else' } });
    const { answerSave, call, letGo } = opened;
    await answerSave({ status: 409, body: 'The document was changed meanwhile: read it again, then save once more' });
    await press(opened, '#btn-reload-doc');
    await press(opened, '#btn-back-to-list');
    await press(opened, '.btn-view-doc', 1);
    await press(opened, '#btn-edit-doc');
    await call(() => { document.getElementById('doc-json-editor').value = 'typed since'; });

    await letGo('users/doc-1');

    assert.deepStrictEqual(await call(() => ({
      open: document.getElementById('doc-detail-path').textContent,
      viewer: JSON.parse(document.getElementById('doc-json-content').textContent),
      isEditing: !document.getElementById('doc-editor-wrapper').classList.contains('d-none'),
      holds: document.getElementById('doc-json-editor').value,
    })), { open: 'users/doc-2', viewer: { of: 'users, too' }, isEditing: true, holds: 'typed since' });
  });

  for (const [meanwhile, goOn] of [
    ['the admin has opened another document', async (opened) => { await press(opened, '#btn-back-to-list'); await press(opened, '.btn-view-doc', 1); }],
    ['another admin has signed in', anotherSignsIn],
  ]) {
    test(`the explorer names the document of a save that fails once ${meanwhile}, in a notice`, async (t) => {
      const opened = await savingPage();
      const { call, answerSave } = opened;
      await goOn(opened);

      await answerSave({ status: 500, body: 'The database is down' });

      await t.waitFor(async () => assert.deepStrictEqual(await call(({ visit }) => visit.notifications()), [
        { message: 'Failed to save users/doc-1: The database is down', danger: true },
      ]), wait);
    });
  }
});
