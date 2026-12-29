/**
 * How the admin pages start: who a page lets in, what a page does with nobody signed in, and that
 * what it shows is the site's own, so a change of the admin's account asks for nothing again. What
 * an admin was in the middle of writing is theirs alone.
 *
 * The REAL page modules over the real client. The admin signs in on Firestore and Auth emulators
 * of the suite's own under the framework's real rules. What each page draws is its own suite's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage, adminModule, adminUrl, ADMIN } = require('../../lib/admin-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, readPageConfig, miniData } = require('../../lib/build.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { THEMES_DIR } = require('../../lib/web-target.js');

const PAGES = ['', 'calendar', 'firebase', 'posts', 'posts/editor', 'studio', 'users', 'users/new', 'verts'];

const wait = { timeout: SPAWN_TIMEOUT };

describe('admin-start', () => {
  test('every admin page lets an admin alone in, and has no chat, on a brand that has one', async () => {
    const chatOn = { inbound: { chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1' } } } } };
    const built = await buildWith({ ...miniData, ...chatOn }, {}, 'admin-start');
    const pages = PAGES.map((page) => {
      const { client, inbound } = readPageConfig(built, built.get(new URL(adminUrl(page)).pathname));
      return { page, auth: client.auth.config, isChatOn: inbound.chat.providers.chatsy.enabled };
    });

    assert.deepStrictEqual(pages.filter(({ auth }) => auth.policy !== 'authenticated' || auth.roles?.admin !== true), []);
    assert.deepStrictEqual(pages.filter(({ isChatOn }) => isChatOn).map(({ page }) => page), []);
  });

  for (const page of PAGES) {
    test(`/admin${page && `/${page}`} starts with nobody signed in, and asks for nothing`, async () => {
      const { call, requests } = await brandPage({ url: adminUrl(page), modules: { page: adminModule(page) }, config: PAGE_CONFIG });

      // What the module throws once it has started fails the case by itself
      await call(async ({ page: { default: start } }) => {
        await start();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
      });

      assert.deepStrictEqual(requests().map(({ url }) => url), []);
    });
  }
});

describe('admin-start, with an admin', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-start', prefix: 'omega-web-admin-start-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  const [USERS, CHANGE] = ['GET /omega/admin/users', 'PUT /omega/admin/users'];
  const [NEW_VERT, SAVED_VERT] = ['POST /omega/verts', 'PUT /omega/verts'];

  // The dialog an admin writes in on each page, the button that opens it, and what the page lists.
  // The calendar's button stands in the page's header
  const DIALOGS = {
    calendar: { html: `<button id="btn-create-campaign"></button>${adminMarkup('calendar/index')}`, button: '#btn-create-campaign', dialog: 'campaign-editor-modal' },
    users: {
      html: adminMarkup('users/index'),
      button: '.btn-edit-user',
      dialog: 'user-edit-modal',
      routes: { [USERS]: { json: { users: [{ uid: 'u1', email: 'someone@brand.test', plan: 'basic' }] } } },
    },
    verts: {
      html: adminMarkup('verts/index'),
      button: '.btn-edit-vert',
      dialog: 'vert-editor-modal',
      routes: { 'GET /omega/verts': { json: { verts: [{ id: 'v1', title: 'A vert', link: 'https://brand.test/a' }] } } },
    },
  };

  /**
   * One of those pages with its dialog open.
   * @param {object} t - The case's context.
   * @param {string} page - Its key in DIALOGS.
   * @param {object} [routes] - Answers over the page's own.
   * @returns {Promise<object>} The page.
   */
  async function openDialog(t, page, routes) {
    const { html, button, dialog, routes: own } = DIALOGS[page];
    const opened = await adminPage(firebase, page, { html, routes: { ...own, ...routes }, modules: { theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js') } });
    const { call } = opened;
    // Bootstrap takes nothing back from a dialog that still comes up
    await call(() => { document.addEventListener('shown.bs.modal', ({ target }) => { target.dataset.case = 'stands'; }); });
    await t.waitFor(async () => {
      await call((loaded, selector, id) => {
        if (!window.bootstrap.Modal.getInstance(document.getElementById(id))) document.querySelector(selector)?.click();
      }, button, dialog);
      assert.ok(await opened.page.$(`#${dialog}[data-case="stands"]`), 'the premise: the dialog is open');
    }, wait);

    return opened;
  }

  for (const page of Object.keys(DIALOGS)) {
    test(`/admin/${page} closes the dialog an admin left open when another admin signs in`, async (t) => {
      const { call, nextSignsIn } = await openDialog(t, page);

      await nextSignsIn();

      assert.strictEqual(await call(() => document.querySelectorAll('.modal.show').length), 0);
    });
  }

  test('a "Save" in the dialog of the users page once another admin has signed in changes nobody', async (t) => {
    const member = await firebase.account({ doc: { subscription: { product: { id: 'premium' }, status: 'active' } } });
    const row = { uid: member.uid, email: member.email, plan: 'premium' };
    const { call, page, requests, nextSignsIn } = await openDialog(t, 'users', {
      [USERS]: { json: { users: [row] } },
      [CHANGE]: { json: { success: true, user: row } },
    });
    const isReady = () => page.waitForSelector('#user-edit-form[data-form-state="ready"]', wait);
    await isReady();
    await nextSignsIn();

    await call(() => {
      document.getElementById('edit-plan').value = 'max';
      document.getElementById('user-edit-form').requestSubmit();
    });
    await isReady();

    assert.deepStrictEqual(requests(CHANGE), []);
  });

  test('a "Save" in the dialog of the verts page once another admin has signed in changes no vert there is', async (t) => {
    const { call, requests, nextSignsIn } = await openDialog(t, 'verts', { [NEW_VERT]: { json: {} }, [SAVED_VERT]: { json: {} } });
    const saves = () => [NEW_VERT, SAVED_VERT].flatMap((key) => requests(key)).map(({ method, body }) => ({ method, id: body.id }));
    await nextSignsIn();

    await call(() => {
      document.getElementById('vert-title').value = 'Of the next admin';
      document.getElementById('vert-link').value = 'https://brand.test/next';
      document.getElementById('vert-editor-form').requestSubmit();
    });
    await t.waitFor(() => assert.strictEqual(saves().length, 1), wait);

    assert.deepStrictEqual(saves(), [{ method: 'POST', id: undefined }]);
  });

  for (const [named, page, key, json, html] of [
    ['the dashboard', '', 'GET /feeds/posts.json', { items: [] }, '<span id="stat-mrr"></span><span id="stat-mrr-count"></span>'],
    ['the users page', 'users', USERS, { users: [] }, `<form id="user-search-form"><input type="search" name="search.query"></form>
      <table id="users-table"><tbody id="users-tbody"></tbody></table>`],
  ]) {
    test(`${named} loads its data once for an admin, and a new plan of theirs loads nothing`, async (t) => {
      const { call, requests, admin } = await adminPage(firebase, page, { html, routes: { [key]: { json } } });
      const asked = () => requests(key).length;
      await t.waitFor(() => assert.strictEqual(asked(), 1), wait);

      await firebase.seed(`users/${admin.uid}`, { ...ADMIN, subscription: { product: { id: 'pro' }, status: 'active' } });
      await t.waitFor(async () => assert.strictEqual(await call(({ omega }) => omega.auth.user.plan), 'pro'), wait);

      assert.strictEqual(await happensWithin(t, () => assert.ok(asked() > 1), { timeout: 750, interval: 1 }), false);
    });
  }
});
